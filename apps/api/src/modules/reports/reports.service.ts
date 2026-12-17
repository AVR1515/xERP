import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { datasetById } from './datasets';
import { toCsv, toPdf, toXlsx, type ReportData } from './exporters';
import { compile, type Definition, PRESETS, publicDatasets, ReportError } from './report-rules';

export type ExportFormat = 'csv' | 'xlsx' | 'pdf';
export interface RunResult { dataset: string; columns: { key: string; label: string; type: string }[]; rows: Record<string, unknown>[]; totals: Record<string, unknown> | null; rowCount: number; truncated: boolean; limit: number; generatedAt: string }
const COLS = 'id, name, description, dataset, definition, shared, created_by, version, created_at, updated_at';

/** Runs declarative report definitions safely (whitelisted fields, bound values, read-only transaction, timeout, row cap) and exports the result. */
@Injectable()
export class ReportsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }

  datasets(user: AuthUser) { return publicDatasets().filter((d) => user.permissions.has(d.permission)); }
  presets(user: AuthUser) { return PRESETS.filter((p) => user.permissions.has(datasetById(p.definition.dataset)!.permission)); }

  private assertDataset(user: AuthUser, def: Definition) {
    const ds = datasetById(def.dataset);
    if (!ds) throw new BadRequestException(`Unknown dataset "${def.dataset}"`);
    if (!user.permissions.has(ds.permission)) throw new ForbiddenException(`Running this report needs the ${ds.permission} permission`);
    try { compile(def); } catch (e) { if (e instanceof ReportError) throw new BadRequestException(e.message); throw e; }
  }

  async run(companyId: string, user: AuthUser, def: Definition, now = new Date()): Promise<RunResult> {
    this.assertDataset(user, def);
    let c; try { c = compile(def, now); } catch (e) { if (e instanceof ReportError) throw new BadRequestException(e.message); throw e; }
    const params = [...c.params]; params[0] = companyId;
    const db = await this.pool.connect();
    let rows: Record<string, unknown>[]; let tot: Record<string, unknown> | undefined;
    try {
      await db.query('BEGIN READ ONLY');
      await db.query(`SET LOCAL statement_timeout = '15s'`);
      rows = (await db.query(c.sql, params)).rows;
      if (c.totalsSql) tot = (await db.query(c.totalsSql, params)).rows[0];
      await db.query('COMMIT');
    } catch (e) {
      await db.query('ROLLBACK').catch(() => undefined);
      if ((e as { code?: string }).code === '57014') throw new BadRequestException('The report took too long: add filters or group the data');
      throw e;
    } finally { db.release(); }
    const truncated = rows.length > c.limit; if (truncated) rows = rows.slice(0, c.limit);
    const keyOf = new Map(c.aliases.map((a, i) => [a, c.columns[i]!.key]));
    const out = rows.map((r) => Object.fromEntries(c.aliases.map((a) => [keyOf.get(a)!, r[a] ?? null])));
    const totals = tot ? Object.fromEntries(Object.entries(tot).filter(([a]) => keyOf.has(a)).map(([a, v]) => [keyOf.get(a)!, v ?? null])) : null;
    return { dataset: def.dataset, columns: c.columns, rows: out, totals, rowCount: out.length, truncated, limit: c.limit, generatedAt: now.toISOString().slice(0, 19).replace('T', ' ') + ' UTC' };
  }

  async export(companyId: string, user: AuthUser, def: Definition, format: ExportFormat, title: string) {
    const r = await this.run(companyId, user, def);
    const data: ReportData = { title, columns: r.columns as ReportData['columns'], rows: r.rows, totals: r.totals, generatedAt: r.generatedAt };
    await this.audit.record({ entity: 'report', entityId: companyId, action: 'export', after: { dataset: def.dataset, format, rows: r.rowCount, title }, companyId, actor: this.who(user) });
    const base = title.replace(/[^\w.-]+/g, '_').slice(0, 60) || 'report';
    if (format === 'csv') return { body: Buffer.from(toCsv(data), 'utf8'), type: 'text/csv; charset=utf-8', filename: `${base}.csv`, truncated: r.truncated, rowCount: r.rowCount };
    if (format === 'xlsx') return { body: Buffer.from(toXlsx(data)), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: `${base}.xlsx`, truncated: r.truncated, rowCount: r.rowCount };
    return { body: Buffer.from(toPdf(data)), type: 'application/pdf', filename: `${base}.pdf`, truncated: r.truncated, rowCount: r.rowCount };
  }

  // ---- saved reports ----------------------------------------------------------------------------
  async list(companyId: string, user: AuthUser) {
    const rows = await this.q(`SELECT ${COLS}, (SELECT email FROM iam_users u WHERE u.id = created_by) AS owner_email FROM rpt_reports WHERE company_id = $1 AND deleted_at IS NULL AND (shared OR created_by = $2) ORDER BY lower(name)`, [companyId, user.id]);
    return rows.filter((r) => { const ds = datasetById(r.dataset); return ds && user.permissions.has(ds.permission); });
  }
  async get(companyId: string, user: AuthUser, id: string) {
    const r = (await this.q(`SELECT ${COLS} FROM rpt_reports WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND (shared OR created_by = $3)`, [id, companyId, user.id]))[0];
    if (!r) throw new NotFoundException('Report not found');
    return r;
  }
  async create(companyId: string, user: AuthUser, i: { name: string; description?: string | null; shared?: boolean; definition: Definition }) {
    this.assertDataset(user, i.definition);
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO rpt_reports (id, company_id, name, description, dataset, definition, shared, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, i.name, i.description ?? null, i.definition.dataset, JSON.stringify(i.definition), i.shared ?? true, user.id]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A report with that name already exists'); throw e; }
    await this.audit.record({ entity: 'report', entityId: id, action: 'create', after: { name: i.name, dataset: i.definition.dataset }, companyId, actor: this.who(user) });
    return this.get(companyId, user, id);
  }
  async update(companyId: string, user: AuthUser, id: string, i: { name?: string; description?: string | null; shared?: boolean; definition?: Definition; version: number }) {
    const cur = await this.get(companyId, user, id);
    if (cur.created_by !== user.id && !user.permissions.has('rpt.reports.admin')) throw new ForbiddenException('Only the owner can change this report');
    if (cur.version !== i.version) throw new ConflictException('The report was changed by someone else');
    if (i.definition) this.assertDataset(user, i.definition);
    try {
      await this.pool.query('UPDATE rpt_reports SET name = COALESCE($2, name), description = CASE WHEN $3::boolean THEN $4 ELSE description END, shared = COALESCE($5, shared), dataset = COALESCE($6, dataset), definition = COALESCE($7::jsonb, definition), version = version + 1, updated_at = now() WHERE id = $1',
        [id, i.name ?? null, i.description !== undefined, i.description ?? null, i.shared ?? null, i.definition?.dataset ?? null, i.definition ? JSON.stringify(i.definition) : null]);
    } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A report with that name already exists'); throw e; }
    await this.audit.record({ entity: 'report', entityId: id, action: 'update', after: { name: i.name ?? cur.name }, companyId, actor: this.who(user) });
    return this.get(companyId, user, id);
  }
  async remove(companyId: string, user: AuthUser, id: string) {
    const cur = await this.get(companyId, user, id);
    if (cur.created_by !== user.id && !user.permissions.has('rpt.reports.admin')) throw new ForbiddenException('Only the owner can delete this report');
    await this.pool.query('UPDATE rpt_reports SET deleted_at = now() WHERE id = $1', [id]);
    await this.audit.record({ entity: 'report', entityId: id, action: 'delete', after: { name: cur.name }, companyId, actor: this.who(user) });
    return { ok: true };
  }
}
