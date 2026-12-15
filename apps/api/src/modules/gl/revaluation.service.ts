import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { LocaleService } from '../locale/locale.service';
import { round, type LineIn } from './journal-rules';
import { JournalsService } from './journals.service';
import { addDays } from './recurrence-rules';

export interface RevalInput { asOf: string; rateDate?: string; gainLossAccountId: string; bookId?: string; dryRun?: boolean; adjustmentPeriod?: boolean }
export interface RevalLine { accountId: string; accountCode: string; currency: string; foreignBalance: string; carryingBase: string; rate: string; revaluedBase: string; adjustment: string }

@Injectable()
export class RevaluationService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly journals: JournalsService, private readonly locale: LocaleService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  /**
   * Unrealised FX gain/loss: every account flagged `is_fx_revalue` is restated, per transaction currency, to the closing rate.
   * The entry posts on `asOf` and reverses automatically the next day, so each run starts from the true transaction-date balance.
   */
  async run(companyId: string, i: RevalInput) {
    const base = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;
    const baseDec = (await this.locale.listCurrencies()).find((c) => c.code === base)!.decimals;
    const gl = (await this.q('SELECT id, is_postable FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.gainLossAccountId, companyId]))[0];
    if (!gl || !gl.is_postable) throw new BadRequestException('The gain/loss account must be an existing postable account');
    const book = (await this.q(i.bookId ? 'SELECT id FROM gl_books WHERE id = $2 AND company_id = $1' : 'SELECT id FROM gl_books WHERE company_id = $1 AND is_primary', i.bookId ? [companyId, i.bookId] : [companyId]))[0];
    if (!book) throw new BadRequestException('Book not found');
    const stale = await this.q(`SELECT number FROM gl_journals WHERE company_id = $1 AND kind = 'revaluation' AND status = 'posted' AND reversed_by_id IS NULL AND entry_date < $2 AND deleted_at IS NULL LIMIT 1`, [companyId, i.asOf]);
    if (stale.length) throw new ConflictException(`Reverse the previous revaluation (${stale[0].number}) first`);

    const bal = await this.q(
      `SELECT l.account_id, a.code, j.currency AS cur, SUM(l.debit - l.credit) AS fx, SUM(l.debit_base - l.credit_base) AS base
         FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id JOIN gl_accounts a ON a.id = l.account_id
        WHERE j.company_id = $1 AND j.status = 'posted' AND j.book_id = $2 AND j.entry_date <= $3 AND a.is_fx_revalue AND j.currency <> $4 AND j.deleted_at IS NULL
        GROUP BY l.account_id, a.code, j.currency HAVING SUM(l.debit - l.credit) <> 0 OR SUM(l.debit_base - l.credit_base) <> 0 ORDER BY a.code, j.currency`, [companyId, book.id, i.asOf, base]);
    const lines: RevalLine[] = []; const missing: string[] = [];
    for (const b of bal) {
      const cur = String(b.cur).trim();
      const f = await this.locale.findRate(companyId, cur, base, i.rateDate ?? i.asOf);
      if (!f) { missing.push(`${cur}->${base}`); continue; }
      const revalued = round(new Decimal(b.fx).mul(f.rate), baseDec), adj = revalued.minus(b.base);
      if (adj.isZero()) continue;
      lines.push({ accountId: b.account_id, accountCode: b.code, currency: cur, foreignBalance: new Decimal(b.fx).toFixed(), carryingBase: new Decimal(b.base).toFixed(baseDec), rate: f.rate.toSignificantDigits(15).toFixed(), revaluedBase: revalued.toFixed(baseDec), adjustment: adj.toFixed(baseDec) });
    }
    if (missing.length) throw new BadRequestException(`Missing exchange rates: ${[...new Set(missing)].join(', ')}`);
    const net = lines.reduce((a, l) => a.plus(l.adjustment), new Decimal(0));
    const result = { asOf: i.asOf, baseCurrency: base, lines, netUnrealised: net.toFixed(baseDec), journal: null as unknown };
    if (i.dryRun || !lines.length) return result;

    const jl: LineIn[] = lines.map((l) => ({ accountId: l.accountId, description: `FX revaluation ${l.currency} at ${l.rate}`, ...(new Decimal(l.adjustment).gt(0) ? { debit: l.adjustment } : { credit: new Decimal(l.adjustment).abs().toFixed(baseDec) }) }));
    if (!net.isZero()) jl.push({ accountId: i.gainLossAccountId, description: 'Unrealised FX gain/loss', ...(net.gt(0) ? { credit: net.toFixed(baseDec) } : { debit: net.abs().toFixed(baseDec) }) });
    const posted = await this.journals.postSystem(companyId, {
      bookId: book.id, entryDate: i.asOf, description: `FX revaluation as of ${i.asOf}`, kind: 'revaluation', adjustmentPeriod: i.adjustmentPeriod, autoReverseOn: addDays(i.asOf, 1), lines: jl,
    }, { source: 'revaluation', sourceRef: `${i.asOf}:${book.id}` });
    await this.audit.record({ entity: 'gl_journal', entityId: posted.id, action: 'revaluation', after: { asOf: i.asOf, lines: lines.length, net: net.toFixed(baseDec) }, companyId });
    return { ...result, journal: { id: posted.id, number: posted.number } };
  }
}
