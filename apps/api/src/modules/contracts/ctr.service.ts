import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { ArService } from '../ar/ar.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { arr, canMove, daysToEnd, escalate, mrr, periodAmount, periodRange, renewalOpen, renewedEnd, type Period } from './ctr-rules';

type Row = Record<string, unknown>;
interface LineIn { description: string; quantity: string; unitPrice: string }
interface ContractIn { name: string; customerId: string; startDate: string; endDate: string; billingPeriod: Period; autoRenew?: boolean; renewalMonths?: number; noticeDays?: number; escalatorPct?: string; revenueAccountId?: string | null; taxState?: string | null; lines: LineIn[] }
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);
const COLS = `c.id, c.number, c.name, c.status, c.customer_id, p.legal_name AS customer, c.start_date::text AS start_date, c.end_date::text AS end_date, c.billing_period, c.periods_billed, c.auto_renew, c.renewal_months, c.notice_days, c.escalator_pct::text AS escalator_pct, c.renewals, c.revenue_account_id, c.tax_state, c.cancel_reason, c.version`;
const MAX_CATCHUP = 12;

@Injectable()
export class CtrService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly ar: ArService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }
  private async number(companyId: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'CTR_CONTRACT', today(), c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'CTR_CONTRACT', format: 'CT-{N:4}', reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'CTR_CONTRACT', today(), c);
    }
  }
  private event(c: PoolClient, companyId: string, contractId: string, type: string, detail: object, user?: AuthUser) {
    return this.q('INSERT INTO ctr_events (company_id, contract_id, type, detail, actor_id) VALUES ($1,$2,$3,$4,$5)', [companyId, contractId, type, JSON.stringify(detail), user?.id ?? null], c);
  }
  private async lines(contractId: string, c?: PoolClient) { return (await this.q('SELECT line_no, description, quantity::text AS quantity, unit_price::text AS unit_price FROM ctr_lines WHERE contract_id = $1 ORDER BY line_no', [contractId], c)).map((l) => ({ lineNo: l.line_no as number, description: l.description as string, quantity: l.quantity as string, unitPrice: l.unit_price as string })); }
  private withMetrics(c: Row, lines: { quantity: string; unitPrice: string }[]): Row { return { ...c, mrr: mrr(lines, c.billing_period as Period), arr: arr(lines, c.billing_period as Period) }; }

  async list(companyId: string, status?: string): Promise<Row[]> {
    const rows = await this.q(`SELECT ${COLS} FROM ctr_contracts c JOIN md_parties p ON p.id = c.customer_id WHERE c.company_id = $1 AND ($2::text IS NULL OR c.status = $2) ORDER BY c.number DESC LIMIT 500`, [companyId, status ?? null]);
    const all = await this.q('SELECT l.contract_id, l.quantity::text AS quantity, l.unit_price::text AS unit_price FROM ctr_lines l JOIN ctr_contracts c ON c.id = l.contract_id WHERE c.company_id = $1', [companyId]);
    return rows.map((c): Row => this.withMetrics(c, all.filter((l) => l.contract_id === c.id).map((l) => ({ quantity: l.quantity as string, unitPrice: l.unit_price as string }))));
  }
  async get(companyId: string, id: string): Promise<Row> {
    const c = (await this.q(`SELECT ${COLS} FROM ctr_contracts c JOIN md_parties p ON p.id = c.customer_id WHERE c.id = $1 AND c.company_id = $2`, [id, companyId]))[0]; if (!c) throw new NotFoundException('Contract not found');
    const lines = await this.lines(id);
    const invoices = await this.q('SELECT ar_document_id, period_start::text AS period_start, period_end::text AS period_end, amount::text AS amount, prorated FROM ctr_invoices WHERE contract_id = $1 ORDER BY period_start', [id]);
    const events = await this.q('SELECT seq::text AS seq, type, detail, created_at FROM ctr_events WHERE contract_id = $1 ORDER BY seq', [id]);
    const next = c.status === 'active' ? periodRange(c.start_date as string, c.billing_period as Period, c.periods_billed as number, c.end_date as string) : null;
    return { ...this.withMetrics(c, lines), lines, invoices, events, nextBillDate: next && next.start <= (c.end_date as string) ? next.start : null };
  }
  private async check(companyId: string, i: Partial<ContractIn>) {
    if (i.customerId && !(await this.q('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND is_customer', [i.customerId, companyId]))[0]) throw new BadRequestException('Unknown customer');
    if (i.revenueAccountId && !(await this.q('SELECT 1 FROM gl_accounts WHERE id = $1 AND company_id = $2', [i.revenueAccountId, companyId]))[0]) throw new BadRequestException('Unknown revenue account');
    if (i.startDate && i.endDate && i.endDate < i.startDate) throw new BadRequestException('endDate is before startDate');
  }
  private async writeLines(c: PoolClient, id: string, lines: LineIn[]) {
    await this.q('DELETE FROM ctr_lines WHERE contract_id = $1', [id], c);
    for (const [n, l] of lines.entries()) await this.q('INSERT INTO ctr_lines (id, contract_id, line_no, description, quantity, unit_price) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), id, n + 1, l.description, l.quantity, l.unitPrice], c);
  }
  async create(companyId: string, user: AuthUser, i: ContractIn) {
    await this.check(companyId, i); const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, c);
      await this.q('INSERT INTO ctr_contracts (id, company_id, number, name, customer_id, start_date, end_date, billing_period, auto_renew, renewal_months, notice_days, escalator_pct, revenue_account_id, tax_state, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)',
        [id, companyId, no, i.name, i.customerId, i.startDate, i.endDate, i.billingPeriod, i.autoRenew ?? false, i.renewalMonths ?? 12, i.noticeDays ?? 30, i.escalatorPct ?? '0', i.revenueAccountId ?? null, i.taxState ?? null, user.id], c);
      await this.writeLines(c, id, i.lines);
      await this.event(c, companyId, id, 'created', { number: no }, user);
      await this.audit.record({ entity: 'ctr_contract', entityId: id, action: 'create', after: { number: no }, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }
  async update(companyId: string, user: AuthUser, id: string, i: Partial<ContractIn> & { version: number }) {
    const cur = await this.get(companyId, id); if (cur.status !== 'draft') throw new ConflictException('Only a draft contract can be edited; renew it to change prices');
    if (cur.version !== i.version) throw new ConflictException('The contract was changed by someone else');
    await this.check(companyId, i);
    const col: Record<string, string> = { name: 'name', customerId: 'customer_id', startDate: 'start_date', endDate: 'end_date', billingPeriod: 'billing_period', autoRenew: 'auto_renew', renewalMonths: 'renewal_months', noticeDays: 'notice_days', escalatorPct: 'escalator_pct', revenueAccountId: 'revenue_account_id', taxState: 'tax_state' };
    const sets = ['version = version + 1']; const vals: unknown[] = [id];
    for (const [k, v] of Object.entries(i)) if (col[k] && v !== undefined) { vals.push(v); sets.push(`${col[k]} = $${vals.length}`); }
    await this.tx(async (c) => {
      await this.q(`UPDATE ctr_contracts SET ${sets.join(', ')} WHERE id = $1`, vals, c);
      if (i.lines) await this.writeLines(c, id, i.lines);
      await this.audit.record({ entity: 'ctr_contract', entityId: id, action: 'update', after: { fields: Object.keys(i) }, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }
  private async move(companyId: string, user: AuthUser, id: string, to: string, extra: { reason?: string; type: string }, guard?: (c: Row) => void) {
    const cur = await this.get(companyId, id); if (!canMove(cur.status as string, to)) throw new ConflictException(`A ${cur.status as string} contract cannot become ${to}`);
    guard?.(cur);
    await this.tx(async (c) => {
      await this.q('UPDATE ctr_contracts SET status = $2, cancel_reason = COALESCE($3, cancel_reason), version = version + 1 WHERE id = $1', [id, to, extra.reason ?? null], c);
      await this.event(c, companyId, id, extra.type, extra.reason ? { reason: extra.reason } : {}, user);
      await this.audit.record({ entity: 'ctr_contract', entityId: id, action: extra.type, after: { status: to }, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }
  activate(companyId: string, user: AuthUser, id: string) { return this.move(companyId, user, id, 'active', { type: 'activated' }, (c) => { if (!c.revenue_account_id) throw new BadRequestException('Set the revenue account before activating'); }); }
  suspend(companyId: string, user: AuthUser, id: string, reason: string) { return this.move(companyId, user, id, 'suspended', { type: 'suspended', reason }); }
  resume(companyId: string, user: AuthUser, id: string) { return this.move(companyId, user, id, 'active', { type: 'resumed' }); }
  cancel(companyId: string, user: AuthUser, id: string, reason: string) { return this.move(companyId, user, id, 'cancelled', { type: 'cancelled', reason }); }

  /** Renewal: extend the end date, optionally escalate prices, keep history in the event log. */
  async renew(companyId: string, user: AuthUser, id: string, i: { months?: number; escalatorPct?: string }, on = today(), auto = false) {
    const cur = await this.get(companyId, id); if (cur.status !== 'active') throw new ConflictException('Only an active contract can be renewed');
    if (!auto && !renewalOpen(cur.end_date as string, cur.notice_days as number, on)) throw new ConflictException(`The renewal window opens ${cur.notice_days as number} days before the end date`);
    const months = i.months ?? (cur.renewal_months as number); const pct = i.escalatorPct ?? (cur.escalator_pct as string); const end = renewedEnd(cur.end_date as string, months);
    await this.tx(async (c) => {
      await this.q('UPDATE ctr_contracts SET end_date = $2, renewals = renewals + 1, version = version + 1 WHERE id = $1', [id, end], c);
      if (new Decimal(pct).gt(0)) for (const l of cur.lines as { lineNo: number; unitPrice: string }[]) await this.q('UPDATE ctr_lines SET unit_price = $3 WHERE contract_id = $1 AND line_no = $2', [id, l.lineNo, escalate(l.unitPrice, pct)], c);
      await this.event(c, companyId, id, auto ? 'auto_renewed' : 'renewed', { from: cur.end_date, to: end, months, escalatorPct: pct }, user);
      await this.audit.record({ entity: 'ctr_contract', entityId: id, action: 'renew', after: { endDate: end, escalatorPct: pct }, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }

  /** Bill the next due period(s) of one contract (catch-up capped); idempotent per contract and period start. */
  async bill(companyId: string, user: AuthUser, id: string, asOf: string) {
    const cur = await this.get(companyId, id); if (cur.status !== 'active') throw new ConflictException('Only an active contract is billed');
    const out: { arDocumentId: string; periodStart: string; periodEnd: string; amount: string }[] = [];
    for (let n = 0; n < MAX_CATCHUP; n++) {
      const row = (await this.q('SELECT periods_billed, version FROM ctr_contracts WHERE id = $1', [id]))[0]!; const k = row.periods_billed as number;
      const r = periodRange(cur.start_date as string, cur.billing_period as Period, k, (await this.q('SELECT end_date::text AS e FROM ctr_contracts WHERE id = $1', [id]))[0]!.e as string);
      const endDate = (await this.q('SELECT end_date::text AS e FROM ctr_contracts WHERE id = $1', [id]))[0]!.e as string;
      if (r.start > endDate || r.start > asOf) break;
      const lines = await this.lines(id); const amount = periodAmount(lines, r);
      if (new Decimal(amount).lte(0)) break;
      await this.tx(async (c) => {
        const doc = (await this.ar.create(companyId, user.id, { customerId: cur.customer_id as string, kind: 'invoice', docDate: asOf, memo: `${cur.number as string} ${cur.name as string} ${r.start}..${r.end}`, taxMode: cur.tax_state ? 'auto' : 'none', ...(cur.tax_state ? { shipTo: { state: cur.tax_state as string } } : {}),
          lines: lines.map((l) => ({ description: `${l.description} (${r.start} – ${r.end})${r.partial ? ' prorated' : ''}`, quantity: l.quantity, unitPrice: r.partial ? new Decimal(l.unitPrice).times(amount).div(periodAmount(lines, { ...r, partial: false })).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toFixed(4) : l.unitPrice, accountId: cur.revenue_account_id as string })) })) as unknown as { id: string };
        await this.q('INSERT INTO ctr_invoices (id, company_id, contract_id, ar_document_id, period_start, period_end, amount, prorated) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [uuidv7(), companyId, id, doc.id, r.start, r.end, amount, r.partial], c);
        await this.q('UPDATE ctr_contracts SET periods_billed = periods_billed + 1, version = version + 1 WHERE id = $1', [id], c);
        await this.event(c, companyId, id, 'billed', { arDocumentId: doc.id, periodStart: r.start, periodEnd: r.end, amount }, user);
        await this.audit.record({ entity: 'ctr_contract', entityId: id, action: 'bill', after: { periodStart: r.start, amount }, companyId, actor: who(user) }, c);
        out.push({ arDocumentId: doc.id, periodStart: r.start, periodEnd: r.end, amount });
      });
    }
    return out;
  }
  /** Daily job: auto-renew, bill what is due, expire finished contracts. */
  async run(companyId: string, user: AuthUser, asOf: string) {
    const res = { renewed: [] as string[], billed: [] as { contract: string; invoices: number; total: string }[], expired: [] as string[], errors: [] as { contract: string; error: string }[] };
    const active = await this.q(`SELECT id, number, end_date::text AS end_date, auto_renew, status FROM ctr_contracts WHERE company_id = $1 AND status = 'active' ORDER BY number`, [companyId]);
    for (const c of active) {
      const no = c.number as string; const id = c.id as string;
      try {
        let inv = await this.bill(companyId, user, id, asOf); // old periods keep the old prices
        if (c.auto_renew && (await this.q('SELECT end_date::text AS e FROM ctr_contracts WHERE id = $1', [id]))[0]!.e as string < asOf) { await this.renew(companyId, user, id, {}, asOf, true); res.renewed.push(no); inv = [...inv, ...(await this.bill(companyId, user, id, asOf))]; }
        if (inv.length) res.billed.push({ contract: no, invoices: inv.length, total: inv.reduce((a, x) => a.plus(x.amount), new Decimal(0)).toFixed(2) });
        const after = (await this.q('SELECT end_date::text AS e, periods_billed, start_date::text AS s, billing_period, auto_renew FROM ctr_contracts WHERE id = $1', [id]))[0]!;
        const nxt = periodRange(after.s as string, after.billing_period as Period, after.periods_billed as number, after.e as string);
        if (!after.auto_renew && (after.e as string) < asOf && nxt.start > (after.e as string)) {
          await this.tx(async (t) => { await this.q(`UPDATE ctr_contracts SET status = 'expired', version = version + 1 WHERE id = $1`, [id], t); await this.event(t, companyId, id, 'expired', {}, user); });
          res.expired.push(no);
        }
      } catch (e) { res.errors.push({ contract: no, error: (e as Error).message }); }
    }
    return res;
  }
  async summary(companyId: string, on = today()) {
    const rows = await this.list(companyId, 'active');
    const sum = (k: string) => rows.reduce((a, r) => a.plus(r[k] as string), new Decimal(0)).toFixed(2);
    const exp = rows.filter((r) => daysToEnd(r.end_date as string, on) <= 60).map((r) => ({ id: r.id, number: r.number, customer: r.customer, endDate: r.end_date, daysLeft: daysToEnd(r.end_date as string, on), autoRenew: r.auto_renew })).sort((a, b) => a.daysLeft - b.daysLeft);
    const by = (await this.q('SELECT status, count(*)::int AS n FROM ctr_contracts WHERE company_id = $1 GROUP BY status', [companyId])).reduce<Record<string, number>>((a, r) => ({ ...a, [r.status as string]: r.n as number }), {});
    return { active: rows.length, mrr: sum('mrr'), arr: sum('arr'), expiring: exp, byStatus: by };
  }
}
