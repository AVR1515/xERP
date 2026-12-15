import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { currentContext } from '../../common/request-context';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { JournalsService } from './journals.service';
import { PeriodsService } from './periods.service';
import { ReportsService } from './reports.service';
import { closingLines, type PnlBalance } from './close-rules';

const D = (v: unknown) => new Decimal(String(v ?? 0));
const day = (v: Date | string) => (typeof v === 'string' ? v : v.toISOString().slice(0, 10));
export const CLOSE_SOURCE = 'gl.year_close';

@Injectable()
export class YearCloseService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly journals: JournalsService, private readonly periods: PeriodsService, private readonly reports: ReportsService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  /**
   * Closes a fiscal year: per book and per fund, income and expense accounts are zeroed against retained earnings
   * with `closing` journals dated on the last day of the year (in the adjustment period when there is one), then every
   * period is closed and the year is marked closed. Re-running after a partial failure is safe: closing journals are idempotent.
   */
  async close(companyId: string, userId: string | null, yearId: string, i: { retainedEarningsAccountId?: string; dryRun?: boolean }) {
    const y = (await this.q('SELECT id, code, start_date, end_date, status FROM gl_fiscal_years WHERE id = $1 AND company_id = $2', [yearId, companyId]))[0];
    if (!y) throw new NotFoundException('Fiscal year not found');
    if (y.status === 'closed') throw new ConflictException('The fiscal year is already closed');
    const start = day(y.start_date), end = day(y.end_date);

    const earlier = await this.q(`SELECT code FROM gl_fiscal_years WHERE company_id = $1 AND end_date < $2 AND status <> 'closed' LIMIT 1`, [companyId, start]);
    if (earlier.length) throw new ConflictException(`Close fiscal year ${earlier[0].code} first`);
    const unposted = (await this.q(`SELECT count(*)::int AS n FROM gl_journals WHERE company_id = $1 AND entry_date BETWEEN $2 AND $3 AND status <> 'posted' AND deleted_at IS NULL`, [companyId, start, end]))[0].n as number;
    if (unposted) throw new ConflictException(`${unposted} journal(s) in the year are not posted; post or delete them first`);

    const pending = await this.q(`SELECT id, name, number, is_adjustment, status, end_date FROM gl_periods WHERE fiscal_year_id = $1 ORDER BY is_adjustment, number`, [yearId]);
    const regular = pending.filter((p) => !p.is_adjustment);
    const last = regular[regular.length - 1];
    const blocking = regular.slice(0, -1).find((p) => p.status === 'open' || p.status === 'future');
    if (blocking) throw new ConflictException(`Close ${blocking.name} (and all earlier periods) before closing the year`);
    const adj = pending.find((p) => p.is_adjustment);
    const target = adj ?? last;
    if (target.status !== 'open') throw new ConflictException(`${target.name} must be open to receive the closing entries`);

    const re = await this.retainedAccount(companyId, i.retainedEarningsAccountId);
    const books = await this.q(`SELECT id, code, is_primary FROM gl_books WHERE company_id = $1 AND status = 'active' ORDER BY is_primary DESC, code`, [companyId]);
    const base = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;

    const plan: { bookId: string; book: string; fundId: string | null; netIncome: string; lines: number }[] = [];
    const jobs: { bookId: string; fundId: string | null; ref: string; lines: ReturnType<typeof closingLines>['lines'] }[] = [];
    for (const b of books) {
      const bal = await this.pnl(companyId, b.id, start, end);
      const funds = [...new Set(bal.map((r) => r.fundId))];
      for (const f of funds) {
        const c = closingLines(bal.filter((r) => r.fundId === f), re.id);
        if (!c.lines.length) continue;
        plan.push({ bookId: b.id, book: b.code, fundId: f, netIncome: c.netIncome.toFixed(), lines: c.lines.length });
        jobs.push({ bookId: b.id, fundId: f, ref: `${yearId}:${b.id}:${f ?? 'none'}`, lines: c.lines });
      }
    }
    const netIncome = plan.filter((p) => books.find((b) => b.id === p.bookId)?.is_primary).reduce((t, p) => t.plus(p.netIncome), D(0));
    if (i.dryRun) return { dryRun: true, year: y.code, date: end, currency: base, retainedEarningsAccountId: re.id, netIncome: netIncome.toFixed(), closings: plan, periodsToClose: pending.filter((p) => p.status !== 'closed' && p.status !== 'locked').map((p) => p.name) };

    const journalIds: string[] = [];
    for (const j of jobs) {
      const posted = await this.journals.postSystem(companyId, { bookId: j.bookId, entryDate: end, description: `Closing entry ${y.code}`.slice(0, 500), currency: base, kind: 'closing', adjustmentPeriod: !!adj, lines: j.lines }, { source: CLOSE_SOURCE, sourceRef: j.ref });
      journalIds.push(posted.id);
    }
    // Close the remaining periods in order (regular first, adjustment last).
    for (const p of [...regular, ...(adj ? [adj] : [])]) {
      const cur = (await this.q('SELECT status FROM gl_periods WHERE id = $1', [p.id]))[0].status as string;
      if (cur === 'open' || cur === 'future') {
        if (cur === 'future') await this.periods.act(companyId, p.id, 'open');
        await this.periods.act(companyId, p.id, 'close');
      }
    }
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const upd = await c.query(`UPDATE gl_fiscal_years SET status = 'closed' WHERE id = $1 AND company_id = $2 AND status = 'open'`, [yearId, companyId]);
      if (!upd.rowCount) throw new ConflictException('The fiscal year changed concurrently; retry');
      const id = uuidv7();
      await c.query('INSERT INTO gl_year_closings (id, company_id, fiscal_year_id, retained_account_id, net_income, journal_ids, closed_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, yearId, re.id, netIncome.toFixed(6), journalIds, userId ?? currentContext()?.actor?.id ?? null]);
      await this.audit.record({ entity: 'gl_fiscal_year', entityId: yearId, action: 'year_close', after: { year: y.code, netIncome: netIncome.toFixed(), journals: journalIds.length, retainedEarningsAccountId: re.id }, companyId }, c);
      await c.query('COMMIT');
      return { dryRun: false, year: y.code, date: end, currency: base, retainedEarningsAccountId: re.id, netIncome: netIncome.toFixed(), journalIds, closings: plan };
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }

  private async retainedAccount(companyId: string, id?: string) {
    const a = (await this.q(id ? 'SELECT id, type, is_postable FROM gl_accounts WHERE id = $2 AND company_id = $1 AND deleted_at IS NULL' : `SELECT id, type, is_postable FROM gl_accounts WHERE company_id = $1 AND code = '3200' AND deleted_at IS NULL`, id ? [companyId, id] : [companyId]))[0];
    if (!a) throw new BadRequestException(id ? 'Retained earnings account not found' : 'Give retainedEarningsAccountId (no account 3200 found)');
    if (a.type !== 'equity' || !a.is_postable) throw new BadRequestException('The retained earnings account must be a postable equity account');
    return a as { id: string };
  }

  /** Net balance of every income/expense account (by fund, cost center and dimensions) over the year, closing entries excluded. */
  private async pnl(companyId: string, bookId: string, from: string, to: string): Promise<PnlBalance[]> {
    const rows = await this.q(
      `SELECT l.account_id, l.fund_id, l.cost_center_id, l.dimensions, SUM(l.debit_base - l.credit_base) AS net
         FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id JOIN gl_accounts a ON a.id = l.account_id
        WHERE j.company_id = $1 AND j.book_id = $2 AND j.status = 'posted' AND j.deleted_at IS NULL AND j.kind <> 'closing' AND j.entry_date BETWEEN $3 AND $4 AND a.type IN ('revenue', 'expense')
        GROUP BY l.account_id, l.fund_id, l.cost_center_id, l.dimensions HAVING SUM(l.debit_base - l.credit_base) <> 0`, [companyId, bookId, from, to]);
    return rows.map((r) => ({ accountId: r.account_id, fundId: r.fund_id, costCenterId: r.cost_center_id, dimensions: r.dimensions ?? {}, net: D(r.net) }));
  }

  async status(companyId: string, yearId: string) {
    const y = (await this.q('SELECT id, code, status FROM gl_fiscal_years WHERE id = $1 AND company_id = $2', [yearId, companyId]))[0];
    if (!y) throw new NotFoundException('Fiscal year not found');
    const c = (await this.q('SELECT retained_account_id, net_income, journal_ids, closed_at FROM gl_year_closings WHERE fiscal_year_id = $1', [yearId]))[0];
    return { year: y.code, status: y.status, closing: c ? { retainedEarningsAccountId: c.retained_account_id, netIncome: D(c.net_income).toFixed(), journalIds: c.journal_ids, closedAt: c.closed_at } : null };
  }

  /** Opening balances of a fiscal year: balance-sheet accounts carried over from everything before its first day. */
  async openingBalances(companyId: string, yearId: string, bookId?: string) {
    const y = (await this.q('SELECT start_date, end_date, code FROM gl_fiscal_years WHERE id = $1 AND company_id = $2', [yearId, companyId]))[0];
    if (!y) throw new NotFoundException('Fiscal year not found');
    const tb = await this.reports.trialBalance(companyId, { from: day(y.start_date), to: day(y.end_date), bookId });
    const rows = tb.rows.filter((r) => ['asset', 'liability', 'equity'].includes(r.type) && !D(r.opening).isZero()).map((r) => ({ accountId: r.accountId, code: r.code, name: r.name, type: r.type, opening: r.opening, ...(() => { const d = D(r.opening); return d.gt(0) ? { debit: d.toFixed(), credit: '0' } : { debit: '0', credit: d.neg().toFixed() }; })() }));
    const sum = (k: 'debit' | 'credit') => rows.reduce((t, r) => t.plus(r[k]), D(0));
    const pnlOpen = tb.rows.filter((r) => ['revenue', 'expense'].includes(r.type) && !D(r.opening).isZero());
    return { year: y.code, currency: tb.currency, rows, totals: { debit: sum('debit').toFixed(), credit: sum('credit').toFixed() }, balanced: sum('debit').eq(sum('credit')), unclosedPriorYears: pnlOpen.length > 0 };
  }
}
