import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { addDays } from '../contracts/ctr-rules';
import type { LineIn } from '../gl/journal-rules';
import { PostingService } from '../gl/posting.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { cashForecast, exposure, hedgeMtm, loanSchedule, simpleInterest, type CashItem } from './tr-rules';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class TrService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly posting: PostingService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }
  private async number(companyId: string, docType: string, format: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, docType, today(), c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType, format, reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, docType, today(), c);
    }
  }
  private async post(companyId: string, eventType: string, ref: string, date: string, description: string, lines: LineIn[]) {
    const ev = await this.posting.emit(companyId, { eventType, sourceModule: 'tr', sourceRef: ref, date, payload: { _journal: { description, lines } } });
    if (ev.status !== 'posted' || !ev.journal_id) throw new ConflictException(`The journal could not be posted: ${ev.error ?? ev.status}`);
    return ev.journal_id as string;
  }
  private async accounts(companyId: string, ids: string[]) { const r = await this.q('SELECT id FROM gl_accounts WHERE company_id = $1 AND id = ANY($2) AND is_postable', [companyId, ids]); if (r.length !== new Set(ids).size) throw new BadRequestException('Unknown or non-postable GL account'); }
  private async bank(companyId: string, id: string) { const b = (await this.q('SELECT id, gl_account_id FROM bank_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND active', [id, companyId]))[0]; if (!b) throw new BadRequestException('Unknown bank account'); return b; }

  // ---- loans -----------------------------------------------------------------------------------------------------------------------
  private async loanRow(companyId: string, id: string) { const l = (await this.q(`SELECT id, number, lender, status, principal::text AS principal, annual_rate::text AS annual_rate, term_months, amortization, start_date::text AS start_date, loan_account_id, interest_account_id, bank_account_id, version FROM tr_loans WHERE id = $1 AND company_id = $2`, [id, companyId]))[0]; if (!l) throw new NotFoundException('Loan not found'); return l; }
  async loans(companyId: string): Promise<Row[]> {
    const rows = await this.q(`SELECT l.id, l.number, l.lender, l.status, l.principal::text AS principal, l.annual_rate::text AS annual_rate, l.term_months, l.amortization, l.start_date::text AS start_date,
      COALESCE((SELECT sum(p.principal) FROM tr_loan_payments p WHERE p.loan_id = l.id AND p.paid_on IS NULL), 0)::text AS outstanding, (SELECT min(p.due_date)::text FROM tr_loan_payments p WHERE p.loan_id = l.id AND p.paid_on IS NULL) AS next_due
      FROM tr_loans l WHERE l.company_id = $1 ORDER BY l.number DESC`, [companyId]);
    return rows.map((r): Row => ({ ...r, outstanding: r.status === 'draft' ? r.principal : D(r.outstanding as string).toFixed(2) }));
  }
  async loan(companyId: string, id: string): Promise<Row> {
    const l = await this.loanRow(companyId, id);
    const sched = l.status === 'draft' ? loanSchedule({ principal: l.principal as string, annualRate: l.annual_rate as string, termMonths: l.term_months as number, startDate: l.start_date as string, type: l.amortization as 'annuity' }).map((s) => ({ ...s, paidOn: null as string | null })) :
      (await this.q('SELECT no, due_date::text AS "dueDate", principal::text, interest::text, payment::text, balance::text, paid_on::text AS "paidOn" FROM tr_loan_payments WHERE loan_id = $1 ORDER BY no', [id]));
    const totalInterest = sched.reduce((a, s) => a.plus(s.interest as string), D(0)).toFixed(2);
    return { ...l, schedule: sched, totalInterest, outstanding: sched.filter((s) => !s.paidOn).reduce((a, s) => a.plus(s.principal as string), D(0)).toFixed(2) };
  }
  async createLoan(companyId: string, user: AuthUser, i: { lender: string; principal: string; annualRate: string; termMonths: number; amortization?: string; startDate: string; loanAccountId: string; interestAccountId: string; bankAccountId: string }) {
    await this.accounts(companyId, [i.loanAccountId, i.interestAccountId]); await this.bank(companyId, i.bankAccountId); const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, 'TR_LOAN', 'LN-{N:4}', c);
      await this.q('INSERT INTO tr_loans (id, company_id, number, lender, principal, annual_rate, term_months, amortization, start_date, loan_account_id, interest_account_id, bank_account_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)', [id, companyId, no, i.lender, i.principal, i.annualRate, i.termMonths, i.amortization ?? 'annuity', i.startDate, i.loanAccountId, i.interestAccountId, i.bankAccountId, user.id], c);
      await this.audit.record({ entity: 'tr_loan', entityId: id, action: 'create', after: { number: no, principal: i.principal }, companyId, actor: who(user) }, c);
    });
    return this.loan(companyId, id);
  }
  /** Disbursement: the bank receives the principal, the liability is recognised and the schedule is frozen. */
  async activateLoan(companyId: string, user: AuthUser, id: string) {
    const l = await this.loanRow(companyId, id); if (l.status !== 'draft') throw new ConflictException('The loan is already active');
    const bank = await this.bank(companyId, l.bank_account_id as string);
    const jid = await this.post(companyId, 'tr.loan.disbursed', id, l.start_date as string, `Loan ${l.number as string} disbursement`, [{ accountId: bank.gl_account_id as string, debit: l.principal as string, description: `Loan ${l.number as string}` }, { accountId: l.loan_account_id as string, credit: l.principal as string, description: l.lender as string }]);
    const sched = loanSchedule({ principal: l.principal as string, annualRate: l.annual_rate as string, termMonths: l.term_months as number, startDate: l.start_date as string, type: l.amortization as 'annuity' });
    await this.tx(async (c) => {
      for (const s of sched) await this.q('INSERT INTO tr_loan_payments (loan_id, no, due_date, principal, interest, payment, balance) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, s.no, s.dueDate, s.principal, s.interest, s.payment, s.balance], c);
      await this.q(`UPDATE tr_loans SET status = 'active', disbursement_journal_id = $2, version = version + 1 WHERE id = $1`, [id, jid], c);
      await this.audit.record({ entity: 'tr_loan', entityId: id, action: 'activate', after: { journalId: jid }, companyId, actor: who(user) }, c);
    });
    return this.loan(companyId, id);
  }
  async payInstallment(companyId: string, user: AuthUser, id: string, no: number, date: string) {
    const l = await this.loanRow(companyId, id); if (l.status !== 'active') throw new ConflictException('Only an active loan can be paid');
    const p = (await this.q('SELECT no, principal::text AS principal, interest::text AS interest, payment::text AS payment, paid_on FROM tr_loan_payments WHERE loan_id = $1 AND no = $2', [id, no]))[0]; if (!p) throw new NotFoundException('Installment not found');
    if (p.paid_on) throw new ConflictException('The installment is already paid');
    if ((await this.q('SELECT 1 FROM tr_loan_payments WHERE loan_id = $1 AND no < $2 AND paid_on IS NULL LIMIT 1', [id, no]))[0]) throw new ConflictException('Pay the earlier installments first');
    const bank = await this.bank(companyId, l.bank_account_id as string); const label = `Loan ${l.number as string} installment ${no}`;
    const lines: LineIn[] = []; if (D(p.principal as string).gt(0)) lines.push({ accountId: l.loan_account_id as string, debit: p.principal as string, description: 'Principal' }); if (D(p.interest as string).gt(0)) lines.push({ accountId: l.interest_account_id as string, debit: p.interest as string, description: 'Interest' });
    lines.push({ accountId: bank.gl_account_id as string, credit: p.payment as string, description: label });
    const jid = await this.post(companyId, 'tr.loan.payment', `${id}:${no}`, date, label, lines);
    await this.tx(async (c) => {
      await this.q('UPDATE tr_loan_payments SET paid_on = $3, journal_id = $4 WHERE loan_id = $1 AND no = $2', [id, no, date, jid], c);
      if (!(await this.q('SELECT 1 FROM tr_loan_payments WHERE loan_id = $1 AND paid_on IS NULL LIMIT 1', [id], c))[0]) await this.q(`UPDATE tr_loans SET status = 'closed', version = version + 1 WHERE id = $1`, [id], c);
      await this.audit.record({ entity: 'tr_loan', entityId: id, action: 'pay', after: { no, payment: p.payment, journalId: jid }, companyId, actor: who(user) }, c);
    });
    return this.loan(companyId, id);
  }

  // ---- investments -----------------------------------------------------------------------------------------------------------------
  private async invRow(companyId: string, id: string) { const v = (await this.q(`SELECT id, number, name, kind, status, principal::text AS principal, annual_rate::text AS annual_rate, start_date::text AS start_date, maturity_date::text AS maturity_date, investment_account_id, income_account_id, bank_account_id, interest_received::text AS interest_received FROM tr_investments WHERE id = $1 AND company_id = $2`, [id, companyId]))[0]; if (!v) throw new NotFoundException('Investment not found'); return v; }
  private withInterest(v: Row, asOf: string): Row {
    const days = (d: string) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${v.start_date as string}T00:00:00Z`)) / 86400000);
    const term = days(v.maturity_date as string); const elapsed = Math.min(Math.max(days(asOf), 0), term);
    return { ...v, accruedInterest: v.status === 'active' ? simpleInterest(v.principal as string, v.annual_rate as string, elapsed) : v.interest_received ?? '0.00', maturityValue: D(v.principal as string).plus(simpleInterest(v.principal as string, v.annual_rate as string, term)).toFixed(2), termDays: term };
  }
  async investments(companyId: string, asOf = today()): Promise<Row[]> { return (await this.q(`SELECT id, number, name, kind, status, principal::text AS principal, annual_rate::text AS annual_rate, start_date::text AS start_date, maturity_date::text AS maturity_date, interest_received::text AS interest_received FROM tr_investments WHERE company_id = $1 ORDER BY maturity_date`, [companyId])).map((v) => this.withInterest(v, asOf)); }
  async createInvestment(companyId: string, user: AuthUser, i: { name: string; kind: string; principal: string; annualRate: string; startDate: string; maturityDate: string; investmentAccountId: string; incomeAccountId: string; bankAccountId: string }) {
    if (i.maturityDate <= i.startDate) throw new BadRequestException('The maturity date must be after the start date');
    await this.accounts(companyId, [i.investmentAccountId, i.incomeAccountId]); await this.bank(companyId, i.bankAccountId); const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, 'TR_INVESTMENT', 'IV-{N:4}', c);
      await this.q('INSERT INTO tr_investments (id, company_id, number, name, kind, principal, annual_rate, start_date, maturity_date, investment_account_id, income_account_id, bank_account_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)', [id, companyId, no, i.name, i.kind, i.principal, i.annualRate, i.startDate, i.maturityDate, i.investmentAccountId, i.incomeAccountId, i.bankAccountId, user.id], c);
      await this.audit.record({ entity: 'tr_investment', entityId: id, action: 'create', after: { number: no }, companyId, actor: who(user) }, c);
    });
    return this.withInterest(await this.invRow(companyId, id), today());
  }
  async buyInvestment(companyId: string, user: AuthUser, id: string) {
    const v = await this.invRow(companyId, id); if (v.status !== 'draft') throw new ConflictException('The investment was already purchased');
    const bank = await this.bank(companyId, v.bank_account_id as string);
    const jid = await this.post(companyId, 'tr.investment.purchased', id, v.start_date as string, `Investment ${v.number as string} purchase`, [{ accountId: v.investment_account_id as string, debit: v.principal as string, description: v.name as string }, { accountId: bank.gl_account_id as string, credit: v.principal as string, description: `Investment ${v.number as string}` }]);
    await this.q(`UPDATE tr_investments SET status = 'active', purchase_journal_id = $2, version = version + 1 WHERE id = $1`, [id, jid]);
    await this.audit.record({ entity: 'tr_investment', entityId: id, action: 'buy', after: { journalId: jid }, companyId, actor: who(user) });
    return this.withInterest(await this.invRow(companyId, id), today());
  }
  async matureInvestment(companyId: string, user: AuthUser, id: string, i: { date: string; interestReceived?: string }) {
    const v = await this.invRow(companyId, id); if (v.status !== 'active') throw new ConflictException('Only an active investment can mature');
    if (i.date < (v.maturity_date as string)) throw new ConflictException(`The investment matures on ${v.maturity_date as string}`);
    const calc = this.withInterest(v, v.maturity_date as string); const interest = i.interestReceived ?? (calc.accruedInterest as string); const bank = await this.bank(companyId, v.bank_account_id as string);
    const lines: LineIn[] = [{ accountId: bank.gl_account_id as string, debit: D(v.principal as string).plus(interest).toFixed(2), description: `Investment ${v.number as string} maturity` }, { accountId: v.investment_account_id as string, credit: v.principal as string, description: 'Principal' }];
    if (D(interest).gt(0)) lines.push({ accountId: v.income_account_id as string, credit: D(interest).toFixed(2), description: 'Interest income' });
    const jid = await this.post(companyId, 'tr.investment.matured', id, i.date, `Investment ${v.number as string} maturity`, lines);
    await this.q(`UPDATE tr_investments SET status = 'matured', maturity_journal_id = $2, interest_received = $3, version = version + 1 WHERE id = $1`, [id, jid, interest]);
    await this.audit.record({ entity: 'tr_investment', entityId: id, action: 'mature', after: { interest, journalId: jid }, companyId, actor: who(user) });
    return this.withInterest(await this.invRow(companyId, id), today());
  }

  // ---- FX forwards -----------------------------------------------------------------------------------------------------------------
  private async spot(companyId: string, currency: string, base: string): Promise<string | null> { const r = (await this.q('SELECT rate::text AS rate FROM loc_exchange_rates WHERE company_id = $1 AND from_currency = $2 AND to_currency = $3 ORDER BY rate_date DESC LIMIT 1', [companyId, currency, base]))[0]; return (r?.rate as string) ?? null; }
  private async base(companyId: string) { return (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0]!.base_currency as string; }
  async hedges(companyId: string): Promise<Row[]> {
    const base = await this.base(companyId); const rows = await this.q(`SELECT id, number, currency, direction, notional::text AS notional, contract_rate::text AS contract_rate, trade_date::text AS trade_date, settlement_date::text AS settlement_date, status, settle_rate::text AS settle_rate, realized::text AS realized, counterparty FROM tr_hedges WHERE company_id = $1 ORDER BY settlement_date`, [companyId]);
    const spots = new Map<string, string | null>(); for (const c of new Set(rows.map((r) => r.currency as string))) spots.set(c, await this.spot(companyId, c, base));
    return rows.map((r): Row => { const s = spots.get(r.currency as string) ?? null; return { ...r, spot: s, unrealized: r.status === 'open' && s ? hedgeMtm(r.direction as 'buy', r.notional as string, r.contract_rate as string, s) : null }; });
  }
  async createHedge(companyId: string, user: AuthUser, i: { currency: string; direction: string; notional: string; contractRate: string; tradeDate: string; settlementDate: string; counterparty?: string | null }) {
    if (i.settlementDate < i.tradeDate) throw new BadRequestException('The settlement date precedes the trade date');
    const base = await this.base(companyId); if (i.currency === base) throw new BadRequestException('A forward needs a foreign currency'); if (!(await this.q('SELECT 1 FROM loc_currencies WHERE code = $1', [i.currency]))[0]) throw new BadRequestException('Unknown currency');
    const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, 'TR_HEDGE', 'HG-{N:4}', c);
      await this.q('INSERT INTO tr_hedges (id, company_id, number, currency, direction, notional, contract_rate, trade_date, settlement_date, counterparty, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, companyId, no, i.currency, i.direction, i.notional, i.contractRate, i.tradeDate, i.settlementDate, i.counterparty ?? null, user.id], c);
      await this.audit.record({ entity: 'tr_hedge', entityId: id, action: 'create', after: { number: no, ...i }, companyId, actor: who(user) }, c);
    });
    return (await this.hedges(companyId)).find((h) => h.id === id)!;
  }
  /** Net settlement: only the gain or loss against the contract rate is booked. */
  async settleHedge(companyId: string, user: AuthUser, id: string, i: { date: string; settleRate: string; bankAccountId: string; gainLossAccountId: string }) {
    const h = (await this.hedges(companyId)).find((x) => x.id === id); if (!h) throw new NotFoundException('Forward not found'); if (h.status !== 'open') throw new ConflictException(`A ${h.status as string} forward cannot be settled`);
    if (i.date < (h.trade_date as string)) throw new BadRequestException('The settlement date precedes the trade date');
    await this.accounts(companyId, [i.gainLossAccountId]); const bank = await this.bank(companyId, i.bankAccountId);
    const pl = hedgeMtm(h.direction as 'buy', h.notional as string, h.contract_rate as string, i.settleRate); let jid: string | null = null;
    if (!D(pl).isZero()) { const amt = D(pl).abs().toFixed(2); const gain = D(pl).gt(0);
      jid = await this.post(companyId, 'tr.hedge.settled', id, i.date, `Forward ${h.number as string} settlement`, [{ accountId: gain ? bank.gl_account_id as string : i.gainLossAccountId, debit: amt, description: `Forward ${h.number as string}` }, { accountId: gain ? i.gainLossAccountId : bank.gl_account_id as string, credit: amt, description: gain ? 'FX gain' : 'FX loss' }]); }
    await this.q(`UPDATE tr_hedges SET status = 'settled', settle_rate = $2, realized = $3, settled_on = $4, journal_id = $5, version = version + 1 WHERE id = $1`, [id, i.settleRate, pl, i.date, jid]);
    await this.audit.record({ entity: 'tr_hedge', entityId: id, action: 'settle', after: { realized: pl, journalId: jid }, companyId, actor: who(user) });
    return (await this.hedges(companyId)).find((x) => x.id === id)!;
  }
  async cancelHedge(companyId: string, user: AuthUser, id: string) {
    const r = await this.q(`UPDATE tr_hedges SET status = 'cancelled', version = version + 1 WHERE id = $1 AND company_id = $2 AND status = 'open' RETURNING id`, [id, companyId]); if (!r[0]) throw new ConflictException('Only an open forward can be cancelled');
    await this.audit.record({ entity: 'tr_hedge', entityId: id, action: 'cancel', after: {}, companyId, actor: who(user) }); return (await this.hedges(companyId)).find((x) => x.id === id)!;
  }
  /** Foreign-currency receivables and payables against open forwards. */
  async exposure(companyId: string) {
    const base = await this.base(companyId);
    const ar = await this.q(`SELECT currency, sum(total - amount_applied)::text AS s FROM ar_documents WHERE company_id = $1 AND status = 'posted' AND kind IN ('invoice', 'debit_note') AND currency <> $2 AND total > amount_applied GROUP BY currency`, [companyId, base]);
    const ap = await this.q(`SELECT currency, sum(total - withholding_total - amount_applied - amount_paid)::text AS s FROM ap_documents WHERE company_id = $1 AND status = 'posted' AND kind = 'invoice' AND currency <> $2 GROUP BY currency HAVING sum(total - withholding_total - amount_applied - amount_paid) > 0`, [companyId, base]);
    const fw = (await this.hedges(companyId)).filter((h) => h.status === 'open');
    return exposure(Object.fromEntries(ar.map((r) => [r.currency as string, r.s as string])), Object.fromEntries(ap.map((r) => [r.currency as string, r.s as string])), fw.map((h) => ({ currency: h.currency as string, direction: h.direction as 'buy', notional: h.notional as string })));
  }

  // ---- cash forecast ----------------------------------------------------------------------------------------------------------------
  cashItems(companyId: string) { return this.q('SELECT id, item_date::text AS item_date, description, amount::text AS amount, category FROM tr_cash_items WHERE company_id = $1 ORDER BY item_date', [companyId]); }
  async addCashItem(companyId: string, user: AuthUser, i: { date: string; description: string; amount: string; category?: string }) {
    const id = uuidv7(); await this.q('INSERT INTO tr_cash_items (id, company_id, item_date, description, amount, category, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, i.date, i.description, i.amount, i.category ?? 'other', user.id]);
    await this.audit.record({ entity: 'tr_cash_item', entityId: id, action: 'create', after: i, companyId, actor: who(user) }); return (await this.cashItems(companyId)).find((x) => x.id === id)!;
  }
  async removeCashItem(companyId: string, user: AuthUser, id: string) {
    const r = await this.q('DELETE FROM tr_cash_items WHERE id = $1 AND company_id = $2 RETURNING id', [id, companyId]); if (!r[0]) throw new NotFoundException('Cash item not found');
    await this.audit.record({ entity: 'tr_cash_item', entityId: id, action: 'delete', after: {}, companyId, actor: who(user) }); return { deleted: true };
  }
  /** Weekly projection: bank balances, open receivables and payables by due date, loan installments, investment maturities and manual items. */
  async forecast(companyId: string, q: { from?: string; weeks?: number; minCash?: string; arDelayDays?: number }) {
    const from = q.from ?? today(); const weeks = q.weeks ?? 13; const lag = q.arDelayDays ?? 0; const horizon = addDays(from, weeks * 7 - 1);
    const open = (await this.q(`SELECT COALESCE(sum(l.debit_base - l.credit_base), 0)::text AS s FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE j.company_id = $1 AND j.status = 'posted' AND j.deleted_at IS NULL AND j.entry_date <= $2::date AND l.account_id IN (SELECT gl_account_id FROM bank_accounts WHERE company_id = $1 AND deleted_at IS NULL AND active)`, [companyId, from]))[0]!.s as string;
    const items: CashItem[] = [];
    for (const r of await this.q(`SELECT due_date::text AS d, ((total - amount_applied) * exchange_rate)::text AS a FROM ar_documents WHERE company_id = $1 AND status = 'posted' AND kind IN ('invoice', 'debit_note') AND total > amount_applied`, [companyId])) items.push({ date: addDays(r.d as string, lag), amount: D(r.a as string).toFixed(2), category: 'receivables' });
    for (const r of await this.q(`SELECT due_date::text AS d, ((total - withholding_total - amount_applied - amount_paid) * exchange_rate)::text AS a FROM ap_documents WHERE company_id = $1 AND status = 'posted' AND kind = 'invoice' AND total - withholding_total - amount_applied - amount_paid > 0`, [companyId])) items.push({ date: r.d as string, amount: D(r.a as string).neg().toFixed(2), category: 'payables' });
    for (const r of await this.q(`SELECT p.due_date::text AS d, p.payment::text AS a FROM tr_loan_payments p JOIN tr_loans l ON l.id = p.loan_id WHERE l.company_id = $1 AND l.status = 'active' AND p.paid_on IS NULL`, [companyId])) items.push({ date: r.d as string, amount: D(r.a as string).neg().toFixed(2), category: 'loans' });
    for (const v of await this.investments(companyId, from)) if (v.status === 'active') items.push({ date: v.maturity_date as string, amount: v.maturityValue as string, category: 'investments' });
    for (const r of await this.cashItems(companyId)) items.push({ date: r.item_date as string, amount: r.amount as string, category: r.category as string });
    const f = cashForecast(open, items.filter((i) => i.date <= horizon), from, weeks, q.minCash);
    return { from, ...f };
  }
}
