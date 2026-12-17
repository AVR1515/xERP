import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { datasetById } from './datasets';
import { DASHBOARD_PRESETS, deltaPct, type Kpi, kpiDefinition, kpiKey, periodRange, trend, type Widget, widgetsSchema } from './dashboard-rules';
import { compile, ReportError } from './report-rules';
import { ReportsService } from './reports.service';

const COLS = 'd.id, d.name, d.description, d.widgets, d.shared, d.position, d.created_by, d.version, d.created_at, d.updated_at';

/** Role-based dashboards made of KPI, chart and table widgets. Each widget is a report definition, so it runs through the same safe engine and respects the user's dataset permissions. */
@Injectable()
export class DashboardsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly reports: ReportsService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }

  presets() { return DASHBOARD_PRESETS.map((p) => ({ id: p.id, name: p.name, description: p.description, widgets: p.widgets.length })); }

  private async myRoles(companyId: string, userId: string): Promise<string[]> {
    return (await this.q('SELECT DISTINCT role_id FROM iam_user_roles WHERE user_id = $1 AND (company_id IS NULL OR company_id = $2)', [userId, companyId])).map((r) => r.role_id);
  }
  /** Dashboards for everyone, for one of my roles, or my own. */
  async list(companyId: string, user: AuthUser) {
    const roles = await this.myRoles(companyId, user.id);
    return this.q(`SELECT ${COLS}, (SELECT email FROM iam_users u WHERE u.id = d.created_by) AS owner_email,
        COALESCE((SELECT array_agg(role_id) FROM rpt_dashboard_roles r WHERE r.dashboard_id = d.id), '{}') AS role_ids
      FROM rpt_dashboards d WHERE d.company_id = $1 AND d.deleted_at IS NULL AND (d.created_by = $2 OR (d.shared AND (NOT EXISTS (SELECT 1 FROM rpt_dashboard_roles r WHERE r.dashboard_id = d.id) OR EXISTS (SELECT 1 FROM rpt_dashboard_roles r WHERE r.dashboard_id = d.id AND r.role_id = ANY($3::uuid[])))))
      ORDER BY d.position, lower(d.name)`, [companyId, user.id, roles]);
  }
  async get(companyId: string, user: AuthUser, id: string) {
    const d = (await this.list(companyId, user)).find((x) => x.id === id);
    if (!d) throw new NotFoundException('Dashboard not found');
    return d;
  }
  private async setRoles(companyId: string, id: string, roleIds: string[]) {
    if (roleIds.length && (await this.q('SELECT id FROM iam_roles WHERE id = ANY($1::uuid[])', [roleIds])).length !== new Set(roleIds).size) throw new BadRequestException('Unknown role');
    await this.pool.query('DELETE FROM rpt_dashboard_roles WHERE dashboard_id = $1', [id]);
    for (const r of new Set(roleIds)) await this.pool.query('INSERT INTO rpt_dashboard_roles (dashboard_id, role_id) VALUES ($1,$2)', [id, r]);
  }
  private checkWidgets(widgets: unknown): Widget[] {
    const r = widgetsSchema.safeParse(widgets);
    if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ').slice(0, 400));
    for (const w of r.data) {
      try {
        if (w.type === 'kpi') compile(kpiDefinition(w.kpi, w.kpi.period ? periodRange(w.kpi.period.unit, new Date()) : undefined));
        else {
          compile(w.definition);
          if (w.type === 'chart' && !(w.definition.groupBy?.length && w.definition.measures?.length)) throw new ReportError('A chart needs a grouping and a measure');
        }
      } catch (e) { if (e instanceof ReportError) throw new BadRequestException(`${w.title}: ${e.message}`); throw e; }
    }
    return r.data;
  }
  async create(companyId: string, user: AuthUser, i: { name: string; description?: string | null; widgets: unknown; shared?: boolean; roleIds?: string[]; position?: number }) {
    const widgets = this.checkWidgets(i.widgets);
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO rpt_dashboards (id, company_id, name, description, widgets, shared, position, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, i.name, i.description ?? null, JSON.stringify(widgets), i.shared ?? true, i.position ?? 0, user.id]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A dashboard with that name already exists'); throw e; }
    await this.setRoles(companyId, id, i.roleIds ?? []);
    await this.audit.record({ entity: 'dashboard', entityId: id, action: 'create', after: { name: i.name, widgets: widgets.length }, companyId, actor: this.who(user) });
    return this.get(companyId, user, id);
  }
  async install(companyId: string, user: AuthUser, presetId: string, roleIds: string[] = []) {
    const p = DASHBOARD_PRESETS.find((x) => x.id === presetId);
    if (!p) throw new NotFoundException('Preset not found');
    return this.create(companyId, user, { name: p.name, description: p.description, widgets: p.widgets, roleIds, position: DASHBOARD_PRESETS.indexOf(p) });
  }
  async update(companyId: string, user: AuthUser, id: string, i: { name?: string; description?: string | null; widgets?: unknown; shared?: boolean; roleIds?: string[]; position?: number; version: number }) {
    const cur = await this.get(companyId, user, id);
    if (cur.created_by !== user.id && !user.permissions.has('rpt.dashboards.admin')) throw new ForbiddenException('Only the owner can change this dashboard');
    if (cur.version !== i.version) throw new ConflictException('The dashboard was changed by someone else');
    const widgets = i.widgets === undefined ? null : this.checkWidgets(i.widgets);
    try {
      await this.pool.query('UPDATE rpt_dashboards SET name = COALESCE($2, name), description = CASE WHEN $3::boolean THEN $4 ELSE description END, widgets = COALESCE($5::jsonb, widgets), shared = COALESCE($6, shared), position = COALESCE($7, position), version = version + 1, updated_at = now() WHERE id = $1',
        [id, i.name ?? null, i.description !== undefined, i.description ?? null, widgets ? JSON.stringify(widgets) : null, i.shared ?? null, i.position ?? null]);
    } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A dashboard with that name already exists'); throw e; }
    if (i.roleIds) await this.setRoles(companyId, id, i.roleIds);
    await this.audit.record({ entity: 'dashboard', entityId: id, action: 'update', after: { name: i.name ?? cur.name }, companyId, actor: this.who(user) });
    return this.get(companyId, user, id);
  }
  async remove(companyId: string, user: AuthUser, id: string) {
    const cur = await this.get(companyId, user, id);
    if (cur.created_by !== user.id && !user.permissions.has('rpt.dashboards.admin')) throw new ForbiddenException('Only the owner can delete this dashboard');
    await this.pool.query('UPDATE rpt_dashboards SET deleted_at = now() WHERE id = $1', [id]);
    await this.audit.record({ entity: 'dashboard', entityId: id, action: 'delete', after: { name: cur.name }, companyId, actor: this.who(user) });
    return { ok: true };
  }

  // ---- evaluation ---------------------------------------------------------------------------
  async kpi(companyId: string, user: AuthUser, k: Kpi, now = new Date()) {
    const key = kpiKey(k);
    const value = async (back: number) => {
      const r = await this.reports.run(companyId, user, kpiDefinition(k, k.period ? periodRange(k.period.unit, now, back) : undefined), now);
      return (r.rows[0]?.[key] as string | null | undefined) ?? null;
    };
    const cur = await value(0);
    const prev = k.period?.compare ? await value(1) : null;
    const delta = deltaPct(cur ?? '0', prev);
    return { value: cur ?? '0', previous: prev, deltaPct: delta, trend: trend(delta, k.goodWhen), format: k.format ?? (datasetById(k.dataset)?.fields.find((f) => f.name === k.field)?.type === 'money' ? 'money' : 'number'),
      period: k.period ? { unit: k.period.unit, ...periodRange(k.period.unit, now, 0) } : null };
  }
  /** Evaluates every widget; one that fails or is not permitted only affects itself. */
  async data(companyId: string, user: AuthUser, id: string, now = new Date()) {
    const d = await this.get(companyId, user, id);
    const widgets = d.widgets as Widget[];
    const out = [];
    for (const w of widgets) {
      const dataset = w.type === 'kpi' ? w.kpi.dataset : w.definition.dataset;
      const ds = datasetById(dataset);
      if (!ds || !user.permissions.has(ds.permission)) { out.push({ id: w.id, type: w.type, title: w.title, span: w.span ?? 1, forbidden: true }); continue; }
      try {
        if (w.type === 'kpi') out.push({ id: w.id, type: w.type, title: w.title, span: w.span ?? 1, kpi: await this.kpi(companyId, user, w.kpi, now) });
        else { const r = await this.reports.run(companyId, user, w.definition, now); out.push({ id: w.id, type: w.type, title: w.title, span: w.span ?? 1, chart: w.type === 'chart' ? w.chart : undefined, columns: r.columns, rows: r.rows, totals: w.type === 'chart' ? undefined : r.totals, truncated: r.truncated }); }
      } catch (e) { out.push({ id: w.id, type: w.type, title: w.title, span: w.span ?? 1, error: e instanceof Error ? e.message.slice(0, 200) : 'Failed' }); }
    }
    return { id: d.id, name: d.name, generatedAt: now.toISOString().slice(0, 19).replace('T', ' ') + ' UTC', widgets: out };
  }
}
