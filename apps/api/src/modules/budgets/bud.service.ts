import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { COMMITTED_PO, control, encRemaining, netActual, outlook, poOpenAmount, spread, variance } from './bud-rules';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const NIL = '00000000-0000-0000-0000-000000000000';
const today = () => new Date().toISOString().slice(0, 10);
const BCOLS = `b.id, b.name, b.year, b.kind, b.status, b.control_mode, b.notes, b.approved_at, b.version, (SELECT count(*) FROM bud_lines l WHERE l.budget_id = b.id)::int AS line_count, (SELECT COALESCE(sum(amount), 0) FROM bud_lines l WHERE l.budget_id = b.id)::text AS total`;
interface LineIn { accountId: string; costCenterId?: string | null; month: number; amount: string }

@Injectable()
export class BudService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }

  // ---- budgets -------------------------------------------------------------------------------------------------------------------
  list(companyId: string, year?: number) { return this.q(`SELECT ${BCOLS} FROM bud_budgets b WHERE b.company_id = $1 AND ($2::int IS NULL OR b.year = $2) ORDER BY b.year DESC, b.kind, b.name`, [companyId, year ?? null]); }
  private async one(companyId: string, id: string, c?: PoolClient) { const b = (await this.q(`SELECT ${BCOLS} FROM bud_budgets b WHERE b.id = $1 AND b.company_id = $2`, [id, companyId], c))[0]; if (!b) throw new NotFoundException('Budget not found'); return b; }
  async get(companyId: string, id: string): Promise<Row> {
    const b = await this.one(companyId, id);
    const lines = await this.q(`SELECT l.account_id, a.code, a.name, l.cost_center_id, l.month, l.amount::text AS amount FROM bud_lines l JOIN gl_accounts a ON a.id = l.account_id WHERE l.budget_id = $1 ORDER BY a.code, l.cost_center_id NULLS FIRST, l.month`, [id]);
    return { ...b, lines } as Row;
  }
  async create(companyId: string, user: AuthUser, i: { name: string; year: number; kind?: string; controlMode?: string; notes?: string | null }) {
    const id = uuidv7();
    try { await this.q('INSERT INTO bud_budgets (id, company_id, name, year, kind, control_mode, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, i.name, i.year, i.kind ?? 'budget', i.controlMode ?? 'none', i.notes ?? null, user.id]); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A budget with that name already exists for the year'); throw e; }
    await this.audit.record({ entity: 'bud_budget', entityId: id, action: 'create', after: i, companyId, actor: who(user) });
    return this.one(companyId, id);
  }
  async update(companyId: string, user: AuthUser, id: string, i: { name?: string; controlMode?: string; notes?: string | null }) {
    const b = await this.one(companyId, id); if (b.status === 'archived') throw new ConflictException('An archived budget cannot be changed');
    if (i.name && b.status !== 'draft') throw new ConflictException('Only a draft can be renamed');
    await this.q('UPDATE bud_budgets SET name = COALESCE($2, name), control_mode = COALESCE($3, control_mode), notes = CASE WHEN $4 THEN $5 ELSE notes END, version = version + 1 WHERE id = $1', [id, i.name ?? null, i.controlMode ?? null, i.notes !== undefined, i.notes ?? null]);
    await this.audit.record({ entity: 'bud_budget', entityId: id, action: 'update', after: i, companyId, actor: who(user) });
    return this.one(companyId, id);
  }
  private async checkLines(companyId: string, lines: LineIn[]) {
    const accts = [...new Set(lines.map((l) => l.accountId))]; const ok = await this.q(`SELECT id FROM gl_accounts WHERE company_id = $1 AND id = ANY($2) AND is_postable AND type IN ('expense', 'revenue')`, [companyId, accts]);
    if (ok.length !== accts.length) throw new BadRequestException('Budget lines need postable revenue or expense accounts');
    const ccs = [...new Set(lines.map((l) => l.costCenterId).filter((x): x is string => !!x))];
    if (ccs.length && (await this.q('SELECT id FROM gl_cost_centers WHERE company_id = $1 AND id = ANY($2)', [companyId, ccs])).length !== ccs.length) throw new BadRequestException('Unknown cost center');
  }
  private draftOnly(b: Row) { if (b.status !== 'draft') throw new ConflictException('Only a draft budget can be edited; copy it into a new version'); }
  async setLines(companyId: string, user: AuthUser, id: string, lines: LineIn[]) {
    this.draftOnly(await this.one(companyId, id)); await this.checkLines(companyId, lines);
    const seen = new Set<string>(); for (const l of lines) { const k = `${l.accountId}|${l.costCenterId ?? NIL}|${l.month}`; if (seen.has(k)) throw new BadRequestException('Duplicate budget line'); seen.add(k); }
    await this.tx(async (c) => {
      await this.q('DELETE FROM bud_lines WHERE budget_id = $1', [id], c);
      for (const l of lines) await this.q('INSERT INTO bud_lines (id, budget_id, account_id, cost_center_id, month, amount) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), id, l.accountId, l.costCenterId ?? null, l.month, l.amount], c);
      await this.q('UPDATE bud_budgets SET version = version + 1 WHERE id = $1', [id], c);
      await this.audit.record({ entity: 'bud_budget', entityId: id, action: 'set_lines', after: { count: lines.length }, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }
  async spreadAnnual(companyId: string, user: AuthUser, id: string, i: { accountId: string; costCenterId?: string | null; annual: string; weights?: number[] }) {
    this.draftOnly(await this.one(companyId, id)); const parts = spread(i.annual, i.weights); const lines = parts.map((amount, n) => ({ accountId: i.accountId, costCenterId: i.costCenterId ?? null, month: n + 1, amount })); await this.checkLines(companyId, lines);
    await this.tx(async (c) => {
      await this.q('DELETE FROM bud_lines WHERE budget_id = $1 AND account_id = $2 AND cost_center_id IS NOT DISTINCT FROM $3', [id, i.accountId, i.costCenterId ?? null], c);
      for (const l of lines) await this.q('INSERT INTO bud_lines (id, budget_id, account_id, cost_center_id, month, amount) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), id, l.accountId, l.costCenterId, l.month, l.amount], c);
      await this.audit.record({ entity: 'bud_budget', entityId: id, action: 'spread', after: { accountId: i.accountId, annual: i.annual }, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }
  async copy(companyId: string, user: AuthUser, id: string, i: { name: string; year?: number; kind?: string; factorPct?: string }) {
    const src = await this.get(companyId, id); const nid = uuidv7(); const f = D(i.factorPct ?? '100').div(100);
    try {
      await this.tx(async (c) => {
        await this.q('INSERT INTO bud_budgets (id, company_id, name, year, kind, control_mode, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [nid, companyId, i.name, i.year ?? src.year, i.kind ?? src.kind, src.control_mode, `Copied from ${src.name as string}`, user.id], c);
        for (const l of src.lines as Row[]) await this.q('INSERT INTO bud_lines (id, budget_id, account_id, cost_center_id, month, amount) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), nid, l.account_id, l.cost_center_id, l.month, D(l.amount as string).times(f).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2)], c);
        await this.audit.record({ entity: 'bud_budget', entityId: nid, action: 'copy', after: { from: id, factorPct: i.factorPct ?? '100' }, companyId, actor: who(user) }, c);
      });
    } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A budget with that name already exists for the year'); throw e; }
    return this.get(companyId, nid);
  }
  /** Approving locks the lines and archives the previously approved budget of the same year and kind. */
  async approve(companyId: string, user: AuthUser, id: string) {
    const b = await this.one(companyId, id); this.draftOnly(b); if (!(b.line_count as number)) throw new BadRequestException('The budget has no lines');
    await this.tx(async (c) => {
      await this.q(`UPDATE bud_budgets SET status = 'archived', version = version + 1 WHERE company_id = $1 AND year = $2 AND kind = $3 AND status = 'approved'`, [companyId, b.year, b.kind], c);
      await this.q(`UPDATE bud_budgets SET status = 'approved', approved_by = $2, approved_at = now(), version = version + 1 WHERE id = $1`, [id, user.id], c);
      await this.audit.record({ entity: 'bud_budget', entityId: id, action: 'approve', after: { year: b.year, kind: b.kind }, companyId, actor: who(user) }, c);
    });
    return this.one(companyId, id);
  }

  // ---- actuals, variance, forecast -----------------------------------------------------------------------------------------------
  private async actuals(companyId: string, year: number, accountId?: string, costCenterId?: string) {
    return this.q(`SELECT l.account_id, l.cost_center_id, EXTRACT(MONTH FROM j.entry_date)::int AS month, a.type, sum(l.debit_base)::text AS debit, sum(l.credit_base)::text AS credit
      FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id JOIN gl_accounts a ON a.id = l.account_id
      WHERE j.company_id = $1 AND j.status = 'posted' AND j.deleted_at IS NULL AND j.kind <> 'closing' AND j.entry_date >= $2::date AND j.entry_date < ($2::date + interval '1 year') AND a.type IN ('expense', 'revenue')
        AND ($3::uuid IS NULL OR l.account_id = $3) AND ($4::uuid IS NULL OR l.cost_center_id = $4) GROUP BY 1, 2, 3, 4`, [companyId, `${year}-01-01`, accountId ?? null, costCenterId ?? null]);
  }
  private async resolve(companyId: string, q: { budgetId?: string; year?: number }) {
    if (q.budgetId) return this.one(companyId, q.budgetId);
    const year = q.year ?? new Date().getUTCFullYear(); const b = (await this.q(`SELECT ${BCOLS} FROM bud_budgets b WHERE b.company_id = $1 AND b.year = $2 AND b.kind = 'budget' AND b.status = 'approved'`, [companyId, year]))[0];
    if (!b) throw new NotFoundException(`There is no approved budget for ${year}`); return b;
  }
  private async buildRows(companyId: string, b: Row, groupBy: 'account' | 'account_cc') {
    const year = b.year as number; const key = (a: unknown, cc: unknown) => (groupBy === 'account_cc' ? `${a as string}|${(cc as string) ?? ''}` : (a as string));
    const lines = await this.q('SELECT l.account_id, l.cost_center_id, l.month, l.amount::text AS amount FROM bud_lines l WHERE l.budget_id = $1', [b.id]);
    const act = await this.actuals(companyId, year);
    const enc = await this.q(`SELECT account_id, cost_center_id, (amount - liquidated)::text AS remaining FROM bud_encumbrances WHERE company_id = $1 AND status = 'open' AND enc_date >= $2::date AND enc_date < ($2::date + interval '1 year')`, [companyId, `${year}-01-01`]);
    const rows = new Map<string, { accountId: string; costCenterId: string | null; type: string; budget: Decimal[]; actual: Decimal[]; encumbered: Decimal }>();
    const types = new Map((await this.q('SELECT id, code, name, type FROM gl_accounts WHERE company_id = $1', [companyId])).map((a) => [a.id as string, a]));
    const get = (a: string, cc: string | null) => { const k = key(a, cc); let r = rows.get(k); if (!r) { r = { accountId: a, costCenterId: groupBy === 'account_cc' ? cc : null, type: types.get(a)!.type as string, budget: Array.from({ length: 12 }, () => D(0)), actual: Array.from({ length: 12 }, () => D(0)), encumbered: D(0) }; rows.set(k, r); } return r; };
    for (const l of lines) { const r = get(l.account_id as string, l.cost_center_id as string | null); r.budget[(l.month as number) - 1] = r.budget[(l.month as number) - 1]!.plus(l.amount as string); }
    for (const a of act) { const r = get(a.account_id as string, a.cost_center_id as string | null); r.actual[(a.month as number) - 1] = r.actual[(a.month as number) - 1]!.plus(netActual(a.type as string, a.debit as string, a.credit as string)); }
    for (const e of enc) { const r = get(e.account_id as string, e.cost_center_id as string | null); r.encumbered = r.encumbered.plus(e.remaining as string); }
    return { rows: [...rows.values()].map((r) => ({ ...r, code: types.get(r.accountId)!.code as string, name: types.get(r.accountId)!.name as string })).sort((a, b2) => a.code.localeCompare(b2.code) || (a.costCenterId ?? '').localeCompare(b2.costCenterId ?? '')) };
  }
  private through(year: number, m?: number) { return m ?? (year === new Date().getUTCFullYear() ? new Date().getUTCMonth() + 1 : 12); }
  /** Budget vs actual vs encumbered, year-to-date through a month. */
  async variance(companyId: string, q: { budgetId?: string; year?: number; throughMonth?: number; groupBy?: 'account' | 'account_cc' }) {
    const b = await this.resolve(companyId, q); const through = this.through(b.year as number, q.throughMonth); const { rows } = await this.buildRows(companyId, b, q.groupBy ?? 'account');
    const sum = (a: Decimal[], n: number) => a.slice(0, n).reduce((x, y) => x.plus(y), D(0));
    const out = rows.map((r) => { const bud = sum(r.budget, through); const act = sum(r.actual, through); const v = variance(r.type, bud.toFixed(2), act.toFixed(2), r.encumbered.toFixed(2));
      return { accountId: r.accountId, code: r.code, name: r.name, type: r.type, costCenterId: r.costCenterId, budget: bud.toFixed(2), actual: act.toFixed(2), encumbered: r.encumbered.toFixed(2), annualBudget: sum(r.budget, 12).toFixed(2), ...v }; });
    const tot = (type: string) => out.filter((r) => r.type === type).reduce((a, r) => ({ budget: a.budget.plus(r.budget), actual: a.actual.plus(r.actual) }), { budget: D(0), actual: D(0) });
    const rev = tot('revenue'); const exp = tot('expense');
    return { budget: { id: b.id, name: b.name, year: b.year, kind: b.kind, status: b.status }, throughMonth: through, rows: out, totals: { revenueBudget: rev.budget.toFixed(2), revenueActual: rev.actual.toFixed(2), expenseBudget: exp.budget.toFixed(2), expenseActual: exp.actual.toFixed(2), netBudget: rev.budget.minus(exp.budget).toFixed(2), netActual: rev.actual.minus(exp.actual).toFixed(2) } };
  }
  /** Full-year outlook per account: actuals so far plus the budget (or run rate) for the remaining months. */
  async forecast(companyId: string, q: { budgetId?: string; year?: number; throughMonth?: number; method?: 'budget' | 'runrate' }) {
    const b = await this.resolve(companyId, q); const through = this.through(b.year as number, q.throughMonth); const { rows } = await this.buildRows(companyId, b, 'account');
    const out = rows.map((r) => ({ accountId: r.accountId, code: r.code, name: r.name, type: r.type, ...outlook(r.budget.map((x) => x.toFixed(2)), r.actual.map((x) => x.toFixed(2)), through, q.method ?? 'budget') }));
    const t = (type: string) => out.filter((r) => r.type === type).reduce((a, r) => a.plus(r.projected), D(0));
    return { budget: { id: b.id, name: b.name, year: b.year }, throughMonth: through, method: q.method ?? 'budget', rows: out, projectedRevenue: t('revenue').toFixed(2), projectedExpense: t('expense').toFixed(2), projectedNet: t('revenue').minus(t('expense')).toFixed(2) };
  }

  // ---- control and encumbrances --------------------------------------------------------------------------------------------------------
  /** What is left of the approved budget of the date's year for an expense account (and cost center): budget − actual − open commitments. */
  async check(companyId: string, i: { accountId: string; costCenterId?: string; date: string; amount?: string }, excludeEnc?: string) {
    const year = Number(i.date.slice(0, 4)); const b = (await this.q(`SELECT id, name, control_mode FROM bud_budgets WHERE company_id = $1 AND year = $2 AND kind = 'budget' AND status = 'approved'`, [companyId, year]))[0];
    const acct = (await this.q('SELECT type FROM gl_accounts WHERE id = $1 AND company_id = $2', [i.accountId, companyId]))[0]; if (!acct) throw new BadRequestException('Unknown account');
    if (!b || acct.type !== 'expense') return { controlled: false, mode: 'none', available: null, over: false, blocked: false, warning: false };
    const bud = (await this.q('SELECT COALESCE(sum(amount), 0)::text AS s, count(*)::int AS n FROM bud_lines WHERE budget_id = $1 AND account_id = $2 AND ($3::uuid IS NULL OR cost_center_id = $3)', [b.id, i.accountId, i.costCenterId ?? null]))[0]!;
    if (!(bud.n as number)) return { controlled: false, mode: b.control_mode, available: null, over: false, blocked: false, warning: false, reason: 'No budget line for this account' };
    const act = (await this.actuals(companyId, year, i.accountId, i.costCenterId)).reduce((a, r) => a.plus(netActual(r.type as string, r.debit as string, r.credit as string)), D(0));
    const enc = (await this.q(`SELECT COALESCE(sum(amount - liquidated), 0)::text AS s FROM bud_encumbrances WHERE company_id = $1 AND account_id = $2 AND status = 'open' AND ($3::uuid IS NULL OR cost_center_id = $3) AND enc_date >= $4::date AND enc_date < ($4::date + interval '1 year') AND ($5::uuid IS NULL OR id <> $5)`, [companyId, i.accountId, i.costCenterId ?? null, `${year}-01-01`, excludeEnc ?? null]))[0]!;
    const available = D(bud.s as string).minus(act).minus(enc.s as string); const c = control(b.control_mode as string, available.toFixed(2), i.amount ?? '0');
    return { controlled: b.control_mode !== 'none', mode: b.control_mode, budget: D(bud.s as string).toFixed(2), actual: act.toFixed(2), encumbered: D(enc.s as string).toFixed(2), available: available.toFixed(2), over: c.over, blocked: c.blocked, warning: c.warning };
  }
  encumbrances(companyId: string, status?: string) {
    return this.q(`SELECT e.id, e.source_type, e.source_ref, e.description, e.account_id, a.code AS account, e.cost_center_id, e.enc_date::text AS enc_date, e.amount::text AS amount, e.liquidated::text AS liquidated, (e.amount - e.liquidated)::text AS remaining, e.status
      FROM bud_encumbrances e JOIN gl_accounts a ON a.id = e.account_id WHERE e.company_id = $1 AND ($2::text IS NULL OR e.status = $2) ORDER BY e.created_at DESC LIMIT 1000`, [companyId, status ?? null]);
  }
  private async encOne(companyId: string, id: string) { const e = (await this.encumbrances(companyId)).find((x) => x.id === id); if (!e) throw new NotFoundException('Encumbrance not found'); return e; }
  async encumber(companyId: string, user: AuthUser, i: { description: string; accountId: string; costCenterId?: string | null; date: string; amount: string; sourceRef?: string }) {
    if (i.costCenterId && !(await this.q('SELECT 1 FROM gl_cost_centers WHERE id = $1 AND company_id = $2', [i.costCenterId, companyId]))[0]) throw new BadRequestException('Unknown cost center');
    const chk = await this.check(companyId, { accountId: i.accountId, costCenterId: i.costCenterId ?? undefined, date: i.date, amount: i.amount });
    if (chk.blocked) throw new ConflictException(`The commitment exceeds the available budget (${chk.available as string})`);
    const id = uuidv7();
    try { await this.q(`INSERT INTO bud_encumbrances (id, company_id, source_type, source_ref, description, account_id, cost_center_id, enc_date, amount, created_by) VALUES ($1,$2,'manual',$3,$4,$5,$6,$7,$8,$9)`, [id, companyId, i.sourceRef ?? id, i.description, i.accountId, i.costCenterId ?? null, i.date, i.amount, user.id]); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('That source reference is already committed'); throw e; }
    await this.audit.record({ entity: 'bud_encumbrance', entityId: id, action: 'create', after: { accountId: i.accountId, amount: i.amount }, companyId, actor: who(user) });
    return { ...(await this.encOne(companyId, id)), warning: chk.warning, available: chk.available };
  }
  async liquidate(companyId: string, user: AuthUser, id: string, amount: string) {
    const e = await this.encOne(companyId, id); if (e.status !== 'open') throw new ConflictException(`A ${e.status as string} commitment cannot be liquidated`);
    if (D(amount).gt(e.remaining as string)) throw new ConflictException(`Only ${e.remaining as string} remains committed`);
    const left = encRemaining(e.amount as string, D(e.liquidated as string).plus(amount).toFixed(2));
    await this.q(`UPDATE bud_encumbrances SET liquidated = liquidated + $2, status = CASE WHEN $3::numeric = 0 THEN 'closed' ELSE status END, version = version + 1 WHERE id = $1`, [id, amount, left]);
    await this.audit.record({ entity: 'bud_encumbrance', entityId: id, action: 'liquidate', after: { amount }, companyId, actor: who(user) });
    return this.encOne(companyId, id);
  }
  async cancelEnc(companyId: string, user: AuthUser, id: string) {
    const e = await this.encOne(companyId, id); if (e.status !== 'open') throw new ConflictException(`A ${e.status as string} commitment cannot be cancelled`);
    await this.q(`UPDATE bud_encumbrances SET status = 'cancelled', version = version + 1 WHERE id = $1`, [id]);
    await this.audit.record({ entity: 'bud_encumbrance', entityId: id, action: 'cancel', after: {}, companyId, actor: who(user) });
    return this.encOne(companyId, id);
  }
  /** Mirrors a purchase order into commitments: one per line with an expense account; invoiced quantity liquidates, a closed/cancelled order releases. */
  async syncPo(companyId: string, user: AuthUser, poId: string) {
    const po = (await this.q('SELECT id, number, status, order_date::text AS order_date FROM proc_purchase_orders WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [poId, companyId]))[0]; if (!po) throw new NotFoundException('Purchase order not found');
    const lines = await this.q('SELECT line_no, description, qty::text AS qty, invoiced_qty::text AS inv, amount::text AS amount, account_id FROM proc_po_lines WHERE po_id = $1 AND account_id IS NOT NULL ORDER BY line_no', [poId]);
    const res = { created: 0, updated: 0, cancelled: 0 };
    if (!COMMITTED_PO.includes(po.status as string)) {
      const r = await this.q(`UPDATE bud_encumbrances SET status = 'cancelled', version = version + 1 WHERE company_id = $1 AND source_type = 'po' AND source_ref LIKE $2 AND status = 'open' RETURNING id`, [companyId, `${poId}:%`]); res.cancelled = r.length; return res;
    }
    for (const l of lines) {
      const ref = `${poId}:${l.line_no as number}`; const open = poOpenAmount(l.amount as string, l.qty as string, l.inv as string); const liq = D(l.amount as string).minus(open).toFixed(2);
      const ex = (await this.q(`SELECT id, status FROM bud_encumbrances WHERE company_id = $1 AND source_type = 'po' AND source_ref = $2`, [companyId, ref]))[0];
      if (ex) { if (ex.status === 'cancelled') continue; await this.q(`UPDATE bud_encumbrances SET amount = $2, liquidated = $3, status = CASE WHEN $4::numeric = 0 THEN 'closed' ELSE 'open' END, version = version + 1 WHERE id = $1`, [ex.id, l.amount, liq, open]); res.updated++; continue; }
      if (D(open).lte(0)) continue;
      const chk = await this.check(companyId, { accountId: l.account_id as string, date: po.order_date as string, amount: open }); if (chk.blocked) throw new ConflictException(`PO ${po.number as string} line ${l.line_no as number} exceeds the available budget (${chk.available as string})`);
      await this.q(`INSERT INTO bud_encumbrances (id, company_id, source_type, source_ref, description, account_id, enc_date, amount, liquidated, created_by) VALUES ($1,$2,'po',$3,$4,$5,$6,$7,$8,$9)`, [uuidv7(), companyId, ref, `PO ${po.number as string}: ${l.description as string}`.slice(0, 200), l.account_id, po.order_date, l.amount, liq, user.id]); res.created++;
    }
    await this.audit.record({ entity: 'bud_encumbrance', entityId: poId, action: 'sync_po', after: res, companyId, actor: who(user) });
    return res;
  }
  async syncAllPos(companyId: string, user: AuthUser) {
    const pos = await this.q(`SELECT id FROM proc_purchase_orders WHERE company_id = $1 AND deleted_at IS NULL AND (status = ANY($2) OR id::text IN (SELECT split_part(source_ref, ':', 1) FROM bud_encumbrances WHERE company_id = $1 AND source_type = 'po' AND status = 'open'))`, [companyId, COMMITTED_PO]);
    const tot = { orders: pos.length, created: 0, updated: 0, cancelled: 0, errors: [] as string[] };
    for (const p of pos) { try { const r = await this.syncPo(companyId, user, p.id as string); tot.created += r.created; tot.updated += r.updated; tot.cancelled += r.cancelled; } catch (e) { tot.errors.push((e as Error).message); } }
    return tot;
  }
  async today() { return today(); }
}
