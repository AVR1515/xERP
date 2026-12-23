import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { judge, outcome, quality, type Char } from './qa-rules';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const FMT: Record<string, string> = { QA_INSPECTION: 'QI-{N:4}', QA_NCR: 'NCR-{N:4}', QA_CAPA: 'CAPA-{N:4}' };

@Injectable()
export class QaService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }
  private async number(companyId: string, docType: string, c: PoolClient) {
    const date = new Date().toISOString().slice(0, 10);
    try { return await this.numbering.allocate(companyId, docType, date, c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType, format: FMT[docType]!, reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, docType, date, c);
    }
  }
  private async product(companyId: string, id: string) {
    if (!(await this.q('SELECT 1 FROM md_products WHERE id = $1 AND company_id = $2', [id, companyId]))[0]) throw new BadRequestException('Unknown product');
  }

  // ---- plans -----------------------------------------------------------------------------------------------
  plans(companyId: string) {
    return this.q(`SELECT p.id, p.code, p.name, p.product_id, s.sku, s.name AS product_name, p.blocking, p.status, p.version, (SELECT count(*)::int FROM qa_plan_chars c WHERE c.plan_id = p.id) AS characteristics FROM qa_plans p JOIN md_products s ON s.id = p.product_id WHERE p.company_id = $1 ORDER BY p.code`, [companyId]);
  }
  async plan(companyId: string, id: string): Promise<Row & { chars: Row[] }> {
    const p = (await this.q(`SELECT p.id, p.code, p.name, p.product_id, s.sku, p.blocking, p.status, p.version FROM qa_plans p JOIN md_products s ON s.id = p.product_id WHERE p.id = $1 AND p.company_id = $2`, [id, companyId]))[0];
    if (!p) throw new NotFoundException('Inspection plan not found');
    const chars = await this.q('SELECT id, seq, name, kind, unit, min_value::text AS min_value, max_value::text AS max_value, critical FROM qa_plan_chars WHERE plan_id = $1 ORDER BY seq', [id]);
    return { ...p, chars };
  }
  async createPlan(companyId: string, user: AuthUser, i: { code: string; name: string; productId: string; blocking?: boolean; chars: { name: string; kind: string; unit?: string | null; minValue?: string | null; maxValue?: string | null; critical?: boolean }[] }) {
    await this.product(companyId, i.productId);
    const id = uuidv7();
    await this.tx(async (c) => {
      try { await this.q('INSERT INTO qa_plans (id, company_id, code, name, product_id, blocking) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, i.code, i.name, i.productId, i.blocking ?? false], c); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A plan with this code already exists'); throw e; }
      let seq = 0;
      for (const ch of i.chars) await this.q('INSERT INTO qa_plan_chars (id, plan_id, company_id, seq, name, kind, unit, min_value, max_value, critical) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [uuidv7(), id, companyId, (seq += 10), ch.name, ch.kind, ch.unit ?? null, ch.kind === 'measure' ? ch.minValue ?? null : null, ch.kind === 'measure' ? ch.maxValue ?? null : null, ch.critical ?? false], c);
      await this.audit.record({ entity: 'qa_plan', entityId: id, action: 'create', after: { code: i.code, chars: i.chars.length }, companyId, actor: who(user) }, c);
    });
    return this.plan(companyId, id);
  }
  async updatePlan(companyId: string, user: AuthUser, id: string, i: { status?: 'active' | 'inactive'; blocking?: boolean; version: number }) {
    const r = await this.q('UPDATE qa_plans SET status = COALESCE($3, status), blocking = COALESCE($4, blocking), version = version + 1 WHERE id = $1 AND company_id = $2 AND version = $5 RETURNING id', [id, companyId, i.status ?? null, i.blocking ?? null, i.version]);
    if (!r[0]) { await this.plan(companyId, id); throw new ConflictException('The plan was changed by someone else'); }
    await this.audit.record({ entity: 'qa_plan', entityId: id, action: 'update', after: { status: i.status, blocking: i.blocking }, companyId, actor: who(user) });
    return this.plan(companyId, id);
  }

  // ---- inspections ---------------------------------------------------------------------------------------
  inspections(companyId: string, status?: string) {
    return this.q(`SELECT i.id, i.number, i.plan_id, pl.code AS plan_code, i.product_id, p.sku, i.order_id, o.number AS order_number, i.lot_ref, i.qty_inspected::text AS qty_inspected, i.qty_rejected::text AS qty_rejected, i.status, i.created_at FROM qa_inspections i JOIN qa_plans pl ON pl.id = i.plan_id JOIN md_products p ON p.id = i.product_id LEFT JOIN mfg_orders o ON o.id = i.order_id WHERE i.company_id = $1 AND ($2::text IS NULL OR i.status = $2) ORDER BY i.created_at DESC LIMIT 300`, [companyId, status ?? null]);
  }
  async inspection(companyId: string, id: string): Promise<Row & { results: Row[] }> {
    const i = (await this.q(`SELECT i.id, i.number, i.plan_id, pl.code AS plan_code, i.product_id, p.sku, i.order_id, i.lot_ref, i.qty_inspected::text AS qty_inspected, i.qty_rejected::text AS qty_rejected, i.status, i.notes, i.closed_at FROM qa_inspections i JOIN qa_plans pl ON pl.id = i.plan_id JOIN md_products p ON p.id = i.product_id WHERE i.id = $1 AND i.company_id = $2`, [id, companyId]))[0];
    if (!i) throw new NotFoundException('Inspection not found');
    const results = await this.q('SELECT r.char_id, c.name, c.kind, c.unit, c.min_value::text AS min_value, c.max_value::text AS max_value, r.value::text AS value, r.passed, r.note FROM qa_results r JOIN qa_plan_chars c ON c.id = r.char_id WHERE r.inspection_id = $1 ORDER BY c.seq', [id]);
    const ncr = (await this.q('SELECT id, number FROM qa_ncrs WHERE inspection_id = $1', [id]))[0] ?? null;
    return { ...i, results, ncr };
  }
  async createInspection(companyId: string, user: AuthUser, i: { planId: string; orderId?: string | null; lotRef?: string | null; quantity: string }) {
    const pl = (await this.q(`SELECT product_id, status FROM qa_plans WHERE id = $1 AND company_id = $2`, [i.planId, companyId]))[0];
    if (!pl) throw new NotFoundException('Inspection plan not found');
    if (pl.status !== 'active') throw new ConflictException('The plan is inactive');
    if (i.orderId) {
      const o = (await this.q('SELECT product_id FROM mfg_orders WHERE id = $1 AND company_id = $2', [i.orderId, companyId]))[0];
      if (!o) throw new BadRequestException('Unknown production order');
      if (o.product_id !== pl.product_id) throw new BadRequestException('The plan belongs to a different product than the order');
    }
    const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, 'QA_INSPECTION', c);
      await this.q('INSERT INTO qa_inspections (id, company_id, number, plan_id, product_id, order_id, lot_ref, qty_inspected, inspected_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, no, i.planId, pl.product_id, i.orderId ?? null, i.lotRef ?? null, i.quantity, user.id], c);
      await this.audit.record({ entity: 'qa_inspection', entityId: id, action: 'create', after: { number: no, planId: i.planId }, companyId, actor: who(user) }, c);
    });
    return this.inspection(companyId, id);
  }
  /** Records every reading, decides pass/fail and, on failure, opens the nonconformance report. */
  async record(companyId: string, user: AuthUser, id: string, i: { results: { charId: string; value?: string | null; passed?: boolean; note?: string | null }[]; rejectedQuantity?: string; notes?: string | null }) {
    await this.tx(async (c) => {
      const ins = (await this.q('SELECT id, plan_id, product_id, order_id, status, qty_inspected::text AS qty, number FROM qa_inspections WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId], c))[0];
      if (!ins) throw new NotFoundException('Inspection not found');
      if (ins.status !== 'open') throw new ConflictException('The inspection is already closed');
      const chars: Char[] = (await this.q('SELECT id, name, kind, min_value::text AS min, max_value::text AS max, critical FROM qa_plan_chars WHERE plan_id = $1', [ins.plan_id], c)).map((x) => ({ id: x.id as string, name: x.name as string, kind: x.kind as 'measure' | 'pass_fail', minValue: x.min as string | null, maxValue: x.max as string | null, critical: x.critical as boolean }));
      const byId = new Map(chars.map((x) => [x.id, x])); const seen = new Set<string>();
      const verdicts = i.results.map((r) => {
        const ch = byId.get(r.charId); if (!ch) throw new BadRequestException('A result refers to a characteristic outside the plan');
        if (seen.has(r.charId)) throw new BadRequestException(`"${ch.name}" was entered twice`); seen.add(r.charId);
        try { return { v: judge(ch, r.value, r.passed), r, ch }; } catch (e) { throw new BadRequestException((e as Error).message); }
      });
      const missing = chars.filter((x) => !seen.has(x.id)); if (missing.length) throw new BadRequestException(`Missing results for: ${missing.map((m) => m.name).join(', ')}`);
      const out = outcome(verdicts.map((x) => x.v));
      let rejected = D(i.rejectedQuantity ?? '0');
      if (out.status === 'failed' && rejected.isZero()) rejected = D(ins.qty as string);
      if (out.status === 'passed' && rejected.gt(0)) throw new BadRequestException('A passing inspection cannot reject units');
      if (rejected.gt(ins.qty as string)) throw new BadRequestException('Rejected quantity exceeds the inspected quantity');
      for (const x of verdicts) await this.q('INSERT INTO qa_results (id, inspection_id, company_id, char_id, value, passed, note) VALUES ($1,$2,$3,$4,$5,$6,$7)', [uuidv7(), id, companyId, x.r.charId, x.ch.kind === 'measure' ? x.r.value ?? null : null, x.v.passed, x.r.note ?? (x.v.reason ?? null)], c);
      await this.q(`UPDATE qa_inspections SET status = $2, qty_rejected = $3, notes = $4, closed_at = now() WHERE id = $1`, [id, out.status, rejected.toFixed(), i.notes ?? null], c);
      if (out.status === 'failed') {
        const bad = verdicts.filter((x) => !x.v.passed).map((x) => `${x.ch.name}${x.v.reason ? ` (${x.v.reason})` : ''}`).join('; ');
        const no = await this.number(companyId, 'QA_NCR', c); const ncrId = uuidv7();
        await this.q('INSERT INTO qa_ncrs (id, company_id, number, product_id, inspection_id, order_id, description, severity, quantity, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [ncrId, companyId, no, ins.product_id, id, ins.order_id, `Inspection ${ins.number as string} failed: ${bad}`.slice(0, 500), out.severity, rejected.toFixed(), user.id], c);
        await this.audit.record({ entity: 'qa_ncr', entityId: ncrId, action: 'create', after: { number: no, from: ins.number }, companyId, actor: who(user) }, c);
      }
      await this.audit.record({ entity: 'qa_inspection', entityId: id, action: 'record', after: { status: out.status, failures: out.failures }, companyId, actor: who(user) }, c);
    });
    return this.inspection(companyId, id);
  }

  // ---- nonconformances ---------------------------------------------------------------------------------
  ncrs(companyId: string, status?: string) {
    return this.q(`SELECT n.id, n.number, n.product_id, p.sku, n.description, n.severity, n.quantity::text AS quantity, n.disposition, n.status, n.inspection_id, n.created_at, (SELECT count(*)::int FROM qa_capas c WHERE c.ncr_id = n.id) AS capas FROM qa_ncrs n JOIN md_products p ON p.id = n.product_id WHERE n.company_id = $1 AND ($2::text IS NULL OR n.status = $2) ORDER BY n.created_at DESC LIMIT 300`, [companyId, status ?? null]);
  }
  async ncr(companyId: string, id: string): Promise<Row & { capas: Row[] }> {
    const n = (await this.q(`SELECT n.id, n.number, n.product_id, p.sku, n.description, n.severity, n.quantity::text AS quantity, n.disposition, n.cause, n.status, n.inspection_id, n.order_id, n.version FROM qa_ncrs n JOIN md_products p ON p.id = n.product_id WHERE n.id = $1 AND n.company_id = $2`, [id, companyId]))[0];
    if (!n) throw new NotFoundException('Nonconformance not found');
    return { ...n, capas: await this.q('SELECT id, number, kind, title, status FROM qa_capas WHERE ncr_id = $1 ORDER BY number', [id]) };
  }
  async createNcr(companyId: string, user: AuthUser, i: { productId: string; description: string; severity: string; quantity?: string; orderId?: string | null; inspectionId?: string | null }) {
    await this.product(companyId, i.productId);
    if (i.orderId && !(await this.q('SELECT 1 FROM mfg_orders WHERE id = $1 AND company_id = $2', [i.orderId, companyId]))[0]) throw new BadRequestException('Unknown production order');
    if (i.inspectionId && !(await this.q('SELECT 1 FROM qa_inspections WHERE id = $1 AND company_id = $2', [i.inspectionId, companyId]))[0]) throw new BadRequestException('Unknown inspection');
    const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, 'QA_NCR', c);
      await this.q('INSERT INTO qa_ncrs (id, company_id, number, product_id, inspection_id, order_id, description, severity, quantity, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, companyId, no, i.productId, i.inspectionId ?? null, i.orderId ?? null, i.description, i.severity, i.quantity ?? '0', user.id], c);
      await this.audit.record({ entity: 'qa_ncr', entityId: id, action: 'create', after: { number: no, severity: i.severity }, companyId, actor: who(user) }, c);
    });
    return this.ncr(companyId, id);
  }
  async disposition(companyId: string, user: AuthUser, id: string, i: { disposition: string; cause?: string | null }) {
    const n = await this.ncr(companyId, id);
    if (n.status !== 'open') throw new ConflictException('Only open nonconformances can be dispositioned');
    await this.q(`UPDATE qa_ncrs SET disposition = $2, cause = $3, status = 'dispositioned', version = version + 1 WHERE id = $1`, [id, i.disposition, i.cause ?? null]);
    await this.audit.record({ entity: 'qa_ncr', entityId: id, action: 'disposition', after: i, companyId, actor: who(user) });
    return this.ncr(companyId, id);
  }
  async closeNcr(companyId: string, user: AuthUser, id: string) {
    const n = await this.ncr(companyId, id);
    if (n.status !== 'dispositioned') throw new ConflictException('Set a disposition before closing');
    if (n.severity === 'critical' && !(n.capas as Row[]).length) throw new ConflictException('A critical nonconformance needs a corrective action (CAPA) before it can be closed');
    if ((n.capas as Row[]).some((c) => c.status !== 'closed')) throw new ConflictException('Close its CAPAs first');
    await this.q(`UPDATE qa_ncrs SET status = 'closed', closed_at = now(), version = version + 1 WHERE id = $1`, [id]);
    await this.audit.record({ entity: 'qa_ncr', entityId: id, action: 'close', after: {}, companyId, actor: who(user) });
    return this.ncr(companyId, id);
  }

  // ---- CAPA ------------------------------------------------------------------------------------------------
  capas(companyId: string) {
    return this.q(`SELECT c.id, c.number, c.kind, c.title, c.status, c.due_date::text AS due_date, n.number AS ncr_number, (SELECT count(*)::int FROM qa_capa_actions a WHERE a.capa_id = c.id) AS actions, (SELECT count(*)::int FROM qa_capa_actions a WHERE a.capa_id = c.id AND a.done_at IS NOT NULL) AS done FROM qa_capas c LEFT JOIN qa_ncrs n ON n.id = c.ncr_id WHERE c.company_id = $1 ORDER BY c.created_at DESC LIMIT 300`, [companyId]);
  }
  async capa(companyId: string, id: string): Promise<Row & { actions: Row[] }> {
    const c = (await this.q(`SELECT c.id, c.number, c.ncr_id, c.kind, c.title, c.root_cause, c.status, c.due_date::text AS due_date, c.effectiveness, c.version FROM qa_capas c WHERE c.id = $1 AND c.company_id = $2`, [id, companyId]))[0];
    if (!c) throw new NotFoundException('CAPA not found');
    return { ...c, actions: await this.q('SELECT id, description, assignee, due_date::text AS due_date, done_at FROM qa_capa_actions WHERE capa_id = $1 ORDER BY id', [id]) };
  }
  async createCapa(companyId: string, user: AuthUser, i: { ncrId?: string | null; kind: string; title: string; rootCause?: string | null; dueDate?: string | null; actions?: { description: string; assignee?: string | null; dueDate?: string | null }[] }) {
    if (i.ncrId) {
      const n = (await this.q('SELECT status FROM qa_ncrs WHERE id = $1 AND company_id = $2', [i.ncrId, companyId]))[0];
      if (!n) throw new BadRequestException('Unknown nonconformance'); if (n.status === 'closed') throw new ConflictException('The nonconformance is already closed');
    }
    const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, 'QA_CAPA', c);
      await this.q('INSERT INTO qa_capas (id, company_id, number, ncr_id, kind, title, root_cause, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, no, i.ncrId ?? null, i.kind, i.title, i.rootCause ?? null, i.dueDate ?? null, user.id], c);
      for (const a of i.actions ?? []) await this.q('INSERT INTO qa_capa_actions (id, capa_id, company_id, description, assignee, due_date) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), id, companyId, a.description, a.assignee ?? null, a.dueDate ?? null], c);
      await this.audit.record({ entity: 'qa_capa', entityId: id, action: 'create', after: { number: no, ncrId: i.ncrId }, companyId, actor: who(user) }, c);
    });
    return this.capa(companyId, id);
  }
  async addAction(companyId: string, user: AuthUser, id: string, a: { description: string; assignee?: string | null; dueDate?: string | null }) {
    const c = await this.capa(companyId, id); if (c.status === 'closed' || c.status === 'verified') throw new ConflictException('The CAPA no longer accepts actions');
    await this.q('INSERT INTO qa_capa_actions (id, capa_id, company_id, description, assignee, due_date) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), id, companyId, a.description, a.assignee ?? null, a.dueDate ?? null]);
    await this.audit.record({ entity: 'qa_capa', entityId: id, action: 'add_action', after: { description: a.description }, companyId, actor: who(user) });
    return this.capa(companyId, id);
  }
  async completeAction(companyId: string, user: AuthUser, id: string, actionId: string) {
    const c = await this.capa(companyId, id); if (c.status === 'closed' || c.status === 'verified') throw new ConflictException('The CAPA is already verified');
    const r = await this.q('UPDATE qa_capa_actions SET done_at = now() WHERE id = $1 AND capa_id = $2 AND done_at IS NULL RETURNING id', [actionId, id]);
    if (!r[0]) throw new ConflictException('The action does not exist or is already done');
    await this.q(`UPDATE qa_capas SET status = 'in_progress', version = version + 1 WHERE id = $1 AND status = 'open'`, [id]);
    await this.audit.record({ entity: 'qa_capa', entityId: id, action: 'complete_action', after: { actionId }, companyId, actor: who(user) });
    return this.capa(companyId, id);
  }
  /** Verification: every action done and a written conclusion on whether the fix worked. */
  async verify(companyId: string, user: AuthUser, id: string, effectiveness: string) {
    const c = await this.capa(companyId, id); const acts = c.actions as Row[];
    if (c.status === 'verified' || c.status === 'closed') throw new ConflictException('Already verified');
    if (!acts.length) throw new ConflictException('Add at least one action first');
    if (acts.some((a) => !a.done_at)) throw new ConflictException('Complete every action before verifying effectiveness');
    await this.q(`UPDATE qa_capas SET status = 'verified', effectiveness = $2, version = version + 1 WHERE id = $1`, [id, effectiveness]);
    await this.audit.record({ entity: 'qa_capa', entityId: id, action: 'verify', after: { effectiveness }, companyId, actor: who(user) });
    return this.capa(companyId, id);
  }
  async closeCapa(companyId: string, user: AuthUser, id: string) {
    const c = await this.capa(companyId, id); if (c.status !== 'verified') throw new ConflictException('Verify effectiveness before closing');
    await this.q(`UPDATE qa_capas SET status = 'closed', closed_at = now(), version = version + 1 WHERE id = $1`, [id]);
    await this.audit.record({ entity: 'qa_capa', entityId: id, action: 'close', after: {}, companyId, actor: who(user) });
    return this.capa(companyId, id);
  }

  async summary(companyId: string) {
    const rows = (await this.q(`SELECT status, qty_inspected::text AS inspected, qty_rejected::text AS rejected FROM qa_inspections WHERE company_id = $1`, [companyId])) as { status: string; inspected: string; rejected: string }[];
    const open = (await this.q(`SELECT (SELECT count(*)::int FROM qa_ncrs WHERE company_id = $1 AND status <> 'closed') AS ncrs, (SELECT count(*)::int FROM qa_capas WHERE company_id = $1 AND status <> 'closed') AS capas, (SELECT count(*)::int FROM qa_capas WHERE company_id = $1 AND status <> 'closed' AND due_date < CURRENT_DATE) AS overdue, (SELECT count(*)::int FROM qa_inspections WHERE company_id = $1 AND status = 'open') AS pending`, [companyId]))[0]!;
    const bySeverity = await this.q(`SELECT severity, count(*)::int AS n FROM qa_ncrs WHERE company_id = $1 AND status <> 'closed' GROUP BY severity ORDER BY severity`, [companyId]);
    return { ...quality(rows), openNcrs: open.ncrs, openCapas: open.capas, overdueCapas: open.overdue, pendingInspections: open.pending, bySeverity };
  }
}
