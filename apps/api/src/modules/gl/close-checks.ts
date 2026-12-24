import type { Pool } from 'pg';
import { z } from 'zod';

export const taskDoneIn = z.object({ note: z.string().trim().max(500).optional() });
export const syncIn = z.object({ through: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
export const compareQ = z.object({ bookId: z.string().uuid(), asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), onlyDifferences: z.enum(['true', 'false']).optional() });
export const DEFAULT_TASKS: { title: string; check: 'journals_posted' | 'events_clear' | 'books_synced' | null }[] = [
  { title: 'All journals dated in the period are posted', check: 'journals_posted' },
  { title: 'No failed posting events', check: 'events_clear' },
  { title: 'Parallel books are synchronised with the primary book', check: 'books_synced' },
  { title: 'Bank reconciliations reviewed', check: null },
  { title: 'Accruals, prepaids and depreciation booked', check: null },
  { title: 'Intercompany balances reconciled', check: null },
  { title: 'Controller sign-off', check: null },
];

/** Primary-book posted journals (up to `through`) that a secondary book has not mirrored yet. */
export async function unsyncedCount(pool: Pool, companyId: string, bookId: string, through: string): Promise<number> {
  const r = await pool.query(`SELECT count(*)::int AS n FROM gl_journals j JOIN gl_books b ON b.id = j.book_id AND b.is_primary
      WHERE j.company_id = $1 AND j.status = 'posted' AND j.deleted_at IS NULL AND j.kind <> 'closing' AND j.source NOT LIKE 'sync:%' AND j.entry_date <= $3::date
        AND NOT EXISTS (SELECT 1 FROM gl_journals m WHERE m.company_id = $1 AND m.source = 'sync:' || $2::text AND m.source_ref = j.id::text AND m.deleted_at IS NULL)`, [companyId, bookId, through]);
  return r.rows[0].n as number;
}

export interface CheckResult { passed: boolean; detail: string }
/** Live evaluation of the automatic close checks for a period. */
export async function evaluateCheck(pool: Pool, companyId: string, code: string, period: { start_date: string; end_date: string }): Promise<CheckResult> {
  if (code === 'journals_posted') {
    const n = (await pool.query(`SELECT count(*)::int AS n FROM gl_journals WHERE company_id = $1 AND deleted_at IS NULL AND status IN ('draft', 'pending_approval', 'approved') AND entry_date BETWEEN $2::date AND $3::date`, [companyId, period.start_date, period.end_date])).rows[0].n as number;
    return { passed: n === 0, detail: n === 0 ? 'No unposted journals' : `${n} unposted journal(s)` };
  }
  if (code === 'events_clear') {
    const n = (await pool.query(`SELECT count(*)::int AS n FROM gl_events WHERE company_id = $1 AND status = 'failed'`, [companyId])).rows[0].n as number;
    return { passed: n === 0, detail: n === 0 ? 'No failed events' : `${n} failed event(s)` };
  }
  const books = (await pool.query(`SELECT id, code FROM gl_books WHERE company_id = $1 AND status = 'active' AND NOT is_primary`, [companyId])).rows as { id: string; code: string }[];
  const late: string[] = []; for (const b of books) { const n = await unsyncedCount(pool, companyId, b.id, period.end_date); if (n > 0) late.push(`${b.code}: ${n}`); }
  return { passed: late.length === 0, detail: late.length ? `Unsynchronised — ${late.join(', ')}` : books.length ? 'All books synchronised' : 'No parallel books' };
}

const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v));
/** Reasons a period cannot close yet; empty when it has no checklist (the checklist is opt-in). */
export async function closeBlockers(pool: Pool, companyId: string, periodId: string): Promise<string[]> {
  const p = (await pool.query('SELECT start_date, end_date FROM gl_periods WHERE id = $1 AND company_id = $2', [periodId, companyId])).rows[0]; if (!p) return [];
  const tasks = (await pool.query('SELECT title, check_code, status FROM gl_close_tasks WHERE period_id = $1 AND company_id = $2 ORDER BY seq', [periodId, companyId])).rows as { title: string; check_code: string | null; status: string }[];
  const out: string[] = [];
  for (const t of tasks) {
    if (t.check_code) { const r = await evaluateCheck(pool, companyId, t.check_code, { start_date: day(p.start_date), end_date: day(p.end_date) }); if (!r.passed) out.push(`${t.title}: ${r.detail}`); }
    else if (t.status !== 'done') out.push(`${t.title}: pending sign-off`);
  }
  return out;
}
