import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { PG_POOL } from '../../db/db.module';
import { LocaleService } from '../locale/locale.service';
import { buildSection, natural, tbColumns, type AcctRow } from './report-rules';

export interface Scope { bookId?: string; fundId?: string; costCenterId?: string; /** Leave year-end closing entries out (income statement, closing run). */ preClosing?: boolean }
const D = (v: unknown) => new Decimal(String(v ?? 0));
const day = (v: Date | string) => (typeof v === 'string' ? v : v.toISOString().slice(0, 10));

@Injectable()
export class ReportsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly locale: LocaleService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  private async ctx(companyId: string, s: Scope) {
    const base = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;
    const decimals = (await this.locale.listCurrencies()).find((c) => c.code === base)!.decimals;
    const book = (await this.q(s.bookId ? 'SELECT id, code FROM gl_books WHERE id = $2 AND company_id = $1' : 'SELECT id, code FROM gl_books WHERE company_id = $1 AND is_primary', s.bookId ? [companyId, s.bookId] : [companyId]))[0];
    if (!book) throw new BadRequestException(s.bookId ? 'Book not found' : 'The company has no primary book yet');
    return { base, decimals, book };
  }

  /** Activity of posted journals per account: debits/credits inside [from, to] and the net before `from`. */
  private async activity(companyId: string, bookId: string, from: string | null, to: string, s: Scope) {
    const p: unknown[] = [companyId, bookId, to, from ?? '0001-01-01']; let filt = '';
    if (s.fundId) { p.push(s.fundId); filt += ` AND l.fund_id = $${p.length}`; }
    if (s.costCenterId) { p.push(s.costCenterId); filt += ` AND l.cost_center_id = $${p.length}`; }
    if (s.preClosing) filt += ` AND j.kind <> 'closing'`;
    const rows = await this.q(
      `SELECT l.account_id, SUM(CASE WHEN j.entry_date < $4 THEN l.debit_base - l.credit_base ELSE 0 END) AS opening,
              SUM(CASE WHEN j.entry_date >= $4 THEN l.debit_base ELSE 0 END) AS debit, SUM(CASE WHEN j.entry_date >= $4 THEN l.credit_base ELSE 0 END) AS credit
         FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id
        WHERE j.company_id = $1 AND j.book_id = $2 AND j.status = 'posted' AND j.deleted_at IS NULL AND j.entry_date <= $3 ${filt} GROUP BY l.account_id`, p);
    return new Map(rows.map((r) => [r.account_id as string, { opening: D(r.opening), debit: D(r.debit), credit: D(r.credit) }]));
  }
  private accounts(companyId: string) { return this.q('SELECT id, code, name, type, normal_balance, parent_id, is_postable FROM gl_accounts WHERE company_id = $1 AND deleted_at IS NULL ORDER BY code', [companyId]) as Promise<AcctRow[]>; }

  // ---- trial balance ---------------------------------------------------------------------
  async trialBalance(companyId: string, i: Scope & { from: string; to: string; includeZero?: boolean }) {
    const { base, decimals, book } = await this.ctx(companyId, i);
    const act = await this.activity(companyId, book.id, i.from, i.to, i);
    const accts = await this.accounts(companyId);
    const rows = accts.filter((a) => a.is_postable).map((a) => {
      const x = act.get(a.id) ?? { opening: D(0), debit: D(0), credit: D(0) };
      const closing = x.opening.plus(x.debit).minus(x.credit);
      return { a, x, closing };
    }).filter(({ x, closing }) => i.includeZero || !(x.opening.isZero() && x.debit.isZero() && x.credit.isZero() && closing.isZero()));
    const out = rows.map(({ a, x, closing }) => ({ accountId: a.id, code: a.code, name: a.name, type: a.type, opening: x.opening.toFixed(decimals), debit: x.debit.toFixed(decimals), credit: x.credit.toFixed(decimals), closing: closing.toFixed(decimals), ...(() => { const c = tbColumns(closing, decimals); return { closingDebit: c.debit, closingCredit: c.credit }; })() }));
    const sum = (k: 'debit' | 'credit' | 'closingDebit' | 'closingCredit') => out.reduce((t, r) => t.plus(r[k]), D(0));
    const openingNet = rows.reduce((t, r) => t.plus(r.x.opening), D(0));
    const totals = { debit: sum('debit').toFixed(decimals), credit: sum('credit').toFixed(decimals), closingDebit: sum('closingDebit').toFixed(decimals), closingCredit: sum('closingCredit').toFixed(decimals) };
    return { currency: base, book: book.code, from: i.from, to: i.to, rows: out, totals, balanced: sum('debit').eq(sum('credit')) && sum('closingDebit').eq(sum('closingCredit')) && openingNet.isZero() };
  }

  // ---- general ledger ----------------------------------------------------------------------
  async ledger(companyId: string, i: Scope & { accountId: string; from: string; to: string; limit?: number; offset?: number }) {
    const { base, decimals, book } = await this.ctx(companyId, i);
    const a = (await this.q('SELECT id, code, name, type, normal_balance FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.accountId, companyId]))[0];
    if (!a) throw new NotFoundException('Account not found');
    const act = (await this.activity(companyId, book.id, i.from, i.to, i)).get(i.accountId);
    const p: unknown[] = [companyId, book.id, i.accountId, i.from, i.to]; let filt = '';
    if (i.fundId) { p.push(i.fundId); filt += ` AND l.fund_id = $${p.length}`; }
    if (i.costCenterId) { p.push(i.costCenterId); filt += ` AND l.cost_center_id = $${p.length}`; }
    const lim = Math.min(i.limit ?? 1000, 5000), off = i.offset ?? 0;
    const rows = await this.q(
      `SELECT j.id AS journal_id, j.number, j.entry_date, j.description AS journal_description, j.source, j.source_ref, j.kind, l.line_no, l.description, l.debit_base, l.credit_base, l.cost_center_id, l.fund_id, l.dimensions,
              j.currency, l.debit, l.credit
         FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id
        WHERE j.company_id = $1 AND j.book_id = $2 AND j.status = 'posted' AND j.deleted_at IS NULL AND l.account_id = $3 AND j.entry_date BETWEEN $4 AND $5 ${filt}
        ORDER BY j.entry_date, j.posted_at, j.id, l.line_no`, p);
    const opening = act?.opening ?? D(0);
    let run = natural(a.normal_balance, opening.gt(0) ? opening : 0, opening.lt(0) ? opening.neg() : 0);
    const all = rows.map((r) => {
      run = run.plus(natural(a.normal_balance, r.debit_base, r.credit_base));
      return { journalId: r.journal_id, number: r.number, date: day(r.entry_date), description: r.description ?? r.journal_description, journalDescription: r.journal_description, source: r.source, sourceRef: r.source_ref, kind: r.kind, lineNo: r.line_no,
        debit: D(r.debit_base).toFixed(decimals), credit: D(r.credit_base).toFixed(decimals), balance: run.toFixed(decimals), costCenterId: r.cost_center_id, fundId: r.fund_id, dimensions: r.dimensions,
        ...(r.currency.trim() !== base ? { currency: r.currency.trim(), foreignDebit: D(r.debit).toFixed(), foreignCredit: D(r.credit).toFixed() } : {}) };
    });
    const openingNatural = natural(a.normal_balance, opening.gt(0) ? opening : 0, opening.lt(0) ? opening.neg() : 0);
    return { currency: base, book: book.code, account: { id: a.id, code: a.code, name: a.name, normalBalance: a.normal_balance }, from: i.from, to: i.to,
      openingBalance: openingNatural.toFixed(decimals), totalDebit: all.reduce((t, r) => t.plus(r.debit), D(0)).toFixed(decimals), totalCredit: all.reduce((t, r) => t.plus(r.credit), D(0)).toFixed(decimals),
      closingBalance: run.toFixed(decimals), count: all.length, truncated: all.length > off + lim, lines: all.slice(off, off + lim) };
  }

  // ---- statements -----------------------------------------------------------------------------
  /** Income statement for [from, to]; with `compareFrom/compareTo` each node also carries the comparative amount. */
  async incomeStatement(companyId: string, i: Scope & { from: string; to: string; compareFrom?: string; compareTo?: string; includeZero?: boolean }) {
    const { base, decimals, book } = await this.ctx(companyId, i);
    const accts = await this.accounts(companyId);
    const build = async (from: string, to: string) => {
      const act = await this.activity(companyId, book.id, from, to, { ...i, preClosing: true });
      const amt = (r: AcctRow) => { const x = act.get(r.id); return x ? natural(r.normal_balance, x.debit, x.credit) : D(0); };
      const revenue = buildSection(accts, 'revenue', amt, !!i.includeZero, decimals), expenses = buildSection(accts, 'expense', amt, !!i.includeZero, decimals);
      return { revenue, expenses, netIncome: D(revenue.total).minus(expenses.total).toFixed(decimals) };
    };
    const cur = await build(i.from, i.to);
    const cmp = i.compareFrom && i.compareTo ? await build(i.compareFrom, i.compareTo) : null;
    return { currency: base, book: book.code, from: i.from, to: i.to, ...cur, ...(cmp ? { comparative: { from: i.compareFrom, to: i.compareTo, ...cmp } } : {}) };
  }

  /**
   * Balance sheet as of a date. Revenue/expense balances not yet closed to equity (T3.7) appear as "unclosed earnings", so
   * assets = liabilities + equity holds at any date, closed or not.
   */
  async balanceSheet(companyId: string, i: Scope & { asOf: string; includeZero?: boolean }) {
    const { base, decimals, book } = await this.ctx(companyId, i);
    const accts = await this.accounts(companyId);
    const act = await this.activity(companyId, book.id, null, i.asOf, i);
    const net = (r: AcctRow) => { const x = act.get(r.id); return x ? x.opening.plus(x.debit).minus(x.credit) : D(0); }; // debit-positive
    const nat = (r: AcctRow) => (r.normal_balance === 'debit' ? net(r) : net(r).neg());
    const assets = buildSection(accts, 'asset', nat, !!i.includeZero, decimals), liabilities = buildSection(accts, 'liability', nat, !!i.includeZero, decimals), equity = buildSection(accts, 'equity', nat, !!i.includeZero, decimals);
    const pl = accts.filter((a) => a.type === 'revenue' || a.type === 'expense').reduce((t, a) => t.minus(net(a)), D(0)); // credit-positive net income
    const totalEquity = D(equity.total).plus(pl);
    const diff = D(assets.total).minus(D(liabilities.total).plus(totalEquity));
    return { currency: base, book: book.code, asOf: i.asOf, assets, liabilities, equity: { ...equity, unclosedEarnings: pl.toFixed(decimals), totalEquity: totalEquity.toFixed(decimals) },
      totalLiabilitiesAndEquity: D(liabilities.total).plus(totalEquity).toFixed(decimals), balanced: diff.isZero() };
  }

  // ---- drill-down ---------------------------------------------------------------------------------
  /** From a journal to what created it: the accounting event (module, reference, payload) for system journals, or the manual/recurring origin. */
  async drilldown(companyId: string, journalId: string) {
    const j = (await this.q(`SELECT id, number, status, entry_date, description, currency, source, source_ref, kind, reverses_id, reversed_by_id, approval_id, created_by, posted_by, posted_at FROM gl_journals WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [journalId, companyId]))[0];
    if (!j) throw new NotFoundException('Journal not found');
    const lines = await this.q(`SELECT l.line_no, a.code AS account_code, a.name AS account_name, l.description, l.debit_base, l.credit_base FROM gl_journal_lines l JOIN gl_accounts a ON a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.line_no`, [journalId]);
    let origin: Record<string, unknown> = { type: j.source };
    if (typeof j.source === 'string' && j.source.startsWith('event:')) {
      const e = (await this.q('SELECT id, event_type, source_module, source_ref, entry_date, payload, received_at FROM gl_events WHERE company_id = $1 AND event_type = $2 AND source_ref = $3', [companyId, j.source.slice(6), j.source_ref]))[0];
      origin = { type: 'event', sourceModule: e?.source_module ?? null, sourceRef: j.source_ref, eventType: j.source.slice(6), eventId: e?.id ?? null, payload: e?.payload ?? null };
    } else if (j.source === 'reversal') origin = { type: 'reversal', reversesJournalId: j.reverses_id };
    else if (j.source === 'recurring') origin = { type: 'recurring', templateRef: j.source_ref };
    else if (j.source === 'revaluation') origin = { type: 'revaluation', ref: j.source_ref };
    return { journal: { ...j, entry_date: day(j.entry_date) }, origin, lines };
  }
}
