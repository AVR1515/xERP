import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { PG_POOL } from '../../db/db.module';
import { unsyncedCount } from './close-checks';
import { JournalsService } from './journals.service';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v));

@Injectable()
export class BooksService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly journals: JournalsService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows as Row[]); }
  private async target(companyId: string, bookId: string) {
    const b = (await this.q('SELECT id, code, is_primary, status FROM gl_books WHERE id = $1 AND company_id = $2', [bookId, companyId]))[0]; if (!b) throw new NotFoundException('Book not found');
    if (b.is_primary) throw new BadRequestException('The primary book is the source and cannot be synchronised'); if (b.status !== 'active') throw new BadRequestException('The book is inactive'); return b;
  }
  /** Books with the primary-book journals still waiting to be mirrored. */
  async status(companyId: string, through: string) {
    const books = await this.q(`SELECT id, code, name, kind, currency, is_primary FROM gl_books WHERE company_id = $1 AND status = 'active' ORDER BY is_primary DESC, code`, [companyId]);
    const out: Row[] = []; for (const b of books) out.push({ ...b, unsynced: b.is_primary ? 0 : await unsyncedCount(this.pool, companyId, b.id as string, through) }); return out;
  }
  /** Mirrors the posted primary-book journals into a parallel book (idempotent per source journal). Book-specific adjustments are ordinary journals posted to that book. */
  async sync(companyId: string, bookId: string, through: string) {
    const b = await this.target(companyId, bookId);
    const todo = await this.q(`SELECT j.id FROM gl_journals j JOIN gl_books pb ON pb.id = j.book_id AND pb.is_primary
        WHERE j.company_id = $1 AND j.status = 'posted' AND j.deleted_at IS NULL AND j.kind <> 'closing' AND j.source NOT LIKE 'sync:%' AND j.entry_date <= $3::date
          AND NOT EXISTS (SELECT 1 FROM gl_journals m WHERE m.company_id = $1 AND m.source = 'sync:' || $2::text AND m.source_ref = j.id::text AND m.deleted_at IS NULL) ORDER BY j.entry_date, j.created_at`, [companyId, bookId, through]);
    let copied = 0; const failed: { journalId: string; number: string | null; error: string }[] = [];
    for (const t of todo) {
      const j = await this.journals.get(companyId, t.id as string);
      try {
        await this.journals.postSystem(companyId, { bookId, entryDate: day(j.entry_date), description: `[${b.code as string}] ${j.description as string}`.slice(0, 500), currency: j.currency as string, exchangeRate: String(j.exchange_rate), kind: j.kind === 'adjusting' ? 'adjusting' : 'standard', adjustmentPeriod: !!j.adjustment_period,
          lines: (j.lines as Row[]).map((l) => ({ accountId: l.account_id as string, description: (l.description as string | null) ?? null, debit: D(l.debit as string).gt(0) ? D(l.debit as string).toFixed() : undefined, credit: D(l.credit as string).gt(0) ? D(l.credit as string).toFixed() : undefined, costCenterId: (l.cost_center_id as string | null) ?? null, fundId: (l.fund_id as string | null) ?? null, dimensions: (l.dimensions as Record<string, string>) ?? undefined })) },
          { source: `sync:${bookId}`, sourceRef: t.id as string });
        copied++;
      } catch (e) { failed.push({ journalId: t.id as string, number: (j.number as string | null) ?? null, error: [(e as { getResponse?: () => { message?: unknown } }).getResponse?.()?.message ?? (e as Error).message].flat().join('; ') }); }
    }
    return { book: b.code, through, candidates: todo.length, copied, failed, remaining: await unsyncedCount(this.pool, companyId, bookId, through) };
  }
  /** Account-by-account balances of the primary book against a parallel book: the reconciliation of GAAP vs fiscal (or any other basis). */
  async compare(companyId: string, q: { bookId: string; asOf: string; onlyDifferences?: string }) {
    const book = (await this.q('SELECT id, code, name, kind, is_primary FROM gl_books WHERE id = $1 AND company_id = $2', [q.bookId, companyId]))[0]; if (!book) throw new NotFoundException('Book not found');
    const primary = (await this.q('SELECT id, code, name FROM gl_books WHERE company_id = $1 AND is_primary', [companyId]))[0]; if (!primary) throw new ConflictException('No primary book');
    if (book.is_primary) throw new BadRequestException('Choose a parallel book to compare with the primary book');
    const rows = await this.q(`SELECT a.code, a.name, a.type,
        COALESCE(sum(CASE WHEN j.book_id = $2 THEN l.debit_base - l.credit_base END), 0)::numeric(24,2)::text AS prim,
        COALESCE(sum(CASE WHEN j.book_id = $3 THEN l.debit_base - l.credit_base END), 0)::numeric(24,2)::text AS other
      FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id JOIN gl_accounts a ON a.id = l.account_id
      WHERE j.company_id = $1 AND j.status = 'posted' AND j.deleted_at IS NULL AND j.book_id IN ($2, $3) AND j.entry_date <= $4::date GROUP BY a.code, a.name, a.type ORDER BY a.code`, [companyId, primary.id, q.bookId, q.asOf]);
    const all = rows.map((r) => ({ code: r.code as string, name: r.name as string, type: r.type as string, primary: r.prim as string, book: r.other as string, difference: D(r.other as string).minus(r.prim as string).toFixed(2) }));
    const diffs = all.filter((r) => !D(r.difference).isZero()); const shown = q.onlyDifferences === 'true' ? diffs : all;
    const sum = (t: string[]) => diffs.filter((r) => t.includes(r.type)).reduce((a, r) => a.plus(r.difference), D(0));
    return { primary: primary.code, book: book.code, asOf: q.asOf, rows: shown, differences: diffs.length, inSync: diffs.length === 0,
      impact: { assets: sum(['asset']).toFixed(2), liabilities: sum(['liability']).neg().toFixed(2), equity: sum(['equity']).neg().toFixed(2), netIncome: sum(['revenue', 'expense']).neg().toFixed(2) } };
  }
}
