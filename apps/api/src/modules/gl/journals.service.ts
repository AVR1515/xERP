import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { LocaleService } from '../locale/locale.service';
import { NumberingService } from '../platform/numbering.service';
import { ApprovalsService, type Decision } from '../workflow/approvals.service';
import { GlService } from './gl.service';
import { lineShapeErrors, toBase, type LineIn } from './journal-rules';
import { PeriodsService } from './periods.service';

export const JOURNAL_ENTITY = 'gl_journal';
export type JournalKind = 'standard' | 'adjusting' | 'reclass' | 'reversal' | 'recurring' | 'revaluation' | 'closing';
export interface JournalInput { bookId?: string; entryDate: string; description: string; currency?: string; exchangeRate?: string; kind?: JournalKind; adjustmentPeriod?: boolean; autoReverseOn?: string | null; lines: LineIn[] }
const COLS = 'id, book_id, number, status, entry_date, period_id, description, currency, exchange_rate, total_debit, total_credit, source, source_ref, approval_id, reversed_by_id, reverses_id, kind, adjustment_period, auto_reverse_on, created_by, posted_by, posted_at, version, created_at';
const day = (v: Date | string) => (typeof v === 'string' ? v : v.toISOString().slice(0, 10));

@Injectable()
export class JournalsService implements OnModuleInit {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly gl: GlService, private readonly periods: PeriodsService,
    private readonly locale: LocaleService, private readonly numbering: NumberingService, private readonly approvals: ApprovalsService,
  ) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  onModuleInit() { this.approvals.onDecision((d) => this.onDecision(d)); }

  /** Approval outcome → journal status. Approved journals wait for an explicit post. */
  private async onDecision(d: Decision) {
    if (d.entityType !== JOURNAL_ENTITY) return;
    const to = d.status === 'approved' ? 'approved' : 'rejected';
    const r = await this.pool.query(`UPDATE gl_journals SET status = $3, version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND status = 'pending_approval'`, [d.entityId, d.companyId, to]);
    if (r.rowCount) await this.audit.record({ entity: JOURNAL_ENTITY, entityId: d.entityId, action: `approval_${to}`, after: { requestId: d.requestId }, companyId: d.companyId, actor: d.decidedBy ? { id: d.decidedBy, email: '' } : null });
  }

  // ---- reads -----------------------------------------------------------------------
  async list(companyId: string, f: { status?: string; from?: string; to?: string; q?: string }) {
    const where = ['company_id = $1', 'deleted_at IS NULL']; const p: unknown[] = [companyId];
    if (f.status) { p.push(f.status); where.push(`status = $${p.length}`); }
    if (f.from) { p.push(f.from); where.push(`entry_date >= $${p.length}`); }
    if (f.to) { p.push(f.to); where.push(`entry_date <= $${p.length}`); }
    if (f.q) { p.push(`%${f.q.replace(/[%_\\]/g, '\\$&')}%`); where.push(`(description ILIKE $${p.length} OR number ILIKE $${p.length})`); }
    return this.q(`SELECT ${COLS} FROM gl_journals WHERE ${where.join(' AND ')} ORDER BY entry_date DESC, created_at DESC LIMIT 500`, p);
  }
  async get(companyId: string, id: string) {
    const j = (await this.q(`SELECT ${COLS} FROM gl_journals WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [id, companyId]))[0];
    if (!j) throw new NotFoundException('Journal not found');
    const lines = await this.q(`SELECT l.id, l.line_no, l.account_id, a.code AS account_code, a.name AS account_name, l.description, l.debit, l.credit, l.debit_base, l.credit_base, l.cost_center_id, l.fund_id, l.dimensions
                                  FROM gl_journal_lines l JOIN gl_accounts a ON a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.line_no`, [id]);
    return { ...j, lines };
  }

  // ---- helpers ---------------------------------------------------------------------
  private async currencyInfo(companyId: string, currency?: string) {
    const base = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;
    const all = await this.locale.listCurrencies();
    const cur = all.find((c) => c.code === (currency ?? base)); const b = all.find((c) => c.code === base);
    if (!cur || !b) throw new BadRequestException('Unknown currency');
    return { base: b, cur };
  }
  private async resolveRate(companyId: string, base: string, cur: string, date: string, given?: string) {
    if (cur === base) return '1';
    if (given) return given;
    const f = await this.locale.findRate(companyId, cur, base, date);
    if (!f) throw new BadRequestException(`No exchange rate ${cur}->${base} on or before ${date}; provide exchangeRate`);
    return f.rate.toSignificantDigits(15).toFixed();
  }
  private async primaryBook(companyId: string, bookId?: string) {
    const b = (await this.q(bookId ? `SELECT id FROM gl_books WHERE id = $2 AND company_id = $1 AND status = 'active'` : `SELECT id FROM gl_books WHERE company_id = $1 AND is_primary`, bookId ? [companyId, bookId] : [companyId]))[0];
    if (!b) throw new BadRequestException(bookId ? 'Book not found or inactive' : 'Create a primary book first (POST /gl/books or seed the standard chart)');
    return b.id as string;
  }

  private async writeLines(c: PoolClient, journalId: string, lines: ReturnType<typeof toBase>['lines']) {
    await c.query('DELETE FROM gl_journal_lines WHERE journal_id = $1', [journalId]);
    let n = 0;
    for (const l of lines) await c.query(
      'INSERT INTO gl_journal_lines (id, journal_id, line_no, account_id, description, debit, credit, debit_base, credit_base, cost_center_id, fund_id, dimensions) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [uuidv7(), journalId, ++n, l.accountId, l.description, l.debit, l.credit, l.debitBase, l.creditBase, l.costCenterId, l.fundId, JSON.stringify(l.dimensions)]);
  }

  // ---- draft CRUD --------------------------------------------------------------------
  async createDraft(companyId: string, userId: string | null, i: JournalInput, opts: { source?: string; sourceRef?: string; reversesId?: string } = {}) {
    const { base, cur } = await this.currencyInfo(companyId, i.currency);
    const shape = lineShapeErrors(i.lines, cur.decimals); if (shape.length) throw new BadRequestException(shape);
    const rate = await this.resolveRate(companyId, base.code, cur.code, i.entryDate, i.exchangeRate);
    const conv = toBase(i.lines, rate, cur.decimals, base.decimals);
    const bookId = await this.primaryBook(companyId, i.bookId);
    const id = uuidv7();
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`INSERT INTO gl_journals (id, company_id, book_id, entry_date, description, currency, exchange_rate, total_debit, total_credit, source, source_ref, created_by, kind, adjustment_period, auto_reverse_on, reverses_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [id, companyId, bookId, i.entryDate, i.description, cur.code, rate, conv.totalDebit, conv.totalCredit, opts.source ?? 'manual', opts.sourceRef ?? null, userId, i.kind ?? 'standard', !!i.adjustmentPeriod, i.autoReverseOn ?? null, opts.reversesId ?? null]);
      await this.writeLines(c, id, conv.lines);
      await this.audit.record({ entity: JOURNAL_ENTITY, entityId: id, action: 'create', after: { description: i.description, entryDate: i.entryDate, lines: conv.lines.length }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      if ((e as { code?: string }).code === '23503') throw new BadRequestException('A line references an unknown account, cost center or fund');
      if ((e as { code?: string }).code === '23505') throw new ConflictException('A journal for that source reference already exists');
      throw e;
    } finally { c.release(); }
    return this.get(companyId, id);
  }

  async updateDraft(companyId: string, id: string, i: Partial<JournalInput> & { version: number }) {
    const cur = await this.get(companyId, id);
    if (cur.status !== 'draft' && cur.status !== 'rejected') throw new ConflictException(`A ${cur.status.replace('_', ' ')} journal cannot be edited`);
    if (cur.source !== 'manual' && cur.source !== 'recurring') throw new ConflictException('System-generated journals cannot be edited');
    const next: JournalInput = {
      kind: i.kind ?? cur.kind, adjustmentPeriod: i.adjustmentPeriod ?? cur.adjustment_period, autoReverseOn: i.autoReverseOn === undefined ? (cur.auto_reverse_on ? day(cur.auto_reverse_on) : null) : i.autoReverseOn,
      entryDate: i.entryDate ?? day(cur.entry_date), description: i.description ?? cur.description, currency: i.currency ?? cur.currency, exchangeRate: i.exchangeRate ?? (i.currency && i.currency !== cur.currency ? undefined : cur.exchange_rate),
      lines: i.lines ?? cur.lines.map((l: Record<string, string | null>) => ({ accountId: l.account_id!, description: l.description, debit: l.debit!, credit: l.credit!, costCenterId: l.cost_center_id, fundId: l.fund_id, dimensions: l.dimensions as unknown as Record<string, string> })),
    };
    const { base, cur: curInfo } = await this.currencyInfo(companyId, next.currency);
    const shape = lineShapeErrors(next.lines, curInfo.decimals); if (shape.length) throw new BadRequestException(shape);
    const rate = await this.resolveRate(companyId, base.code, curInfo.code, next.entryDate, next.exchangeRate ? String(next.exchangeRate) : undefined);
    const conv = toBase(next.lines, rate, curInfo.decimals, base.decimals);
    const bookId = i.bookId ? await this.primaryBook(companyId, i.bookId) : cur.book_id;
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const r = await c.query(`UPDATE gl_journals SET book_id = $3, entry_date = $4, description = $5, currency = $6, exchange_rate = $7, total_debit = $8, total_credit = $9, kind = $11, adjustment_period = $12, auto_reverse_on = $13, status = 'draft', version = version + 1, updated_at = now()
                                WHERE id = $1 AND company_id = $2 AND version = $10 AND status IN ('draft', 'rejected') AND deleted_at IS NULL`,
        [id, companyId, bookId, next.entryDate, next.description, curInfo.code, rate, conv.totalDebit, conv.totalCredit, i.version, next.kind, !!next.adjustmentPeriod, next.autoReverseOn ?? null]);
      if (!r.rowCount) throw new ConflictException('The journal was modified by someone else; reload and retry');
      await this.writeLines(c, id, conv.lines);
      await this.audit.record({ entity: JOURNAL_ENTITY, entityId: id, action: 'update', after: { lines: conv.lines.length, entryDate: next.entryDate }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      if ((e as { code?: string }).code === '23503') throw new BadRequestException('A line references an unknown account, cost center or fund');
      throw e;
    } finally { c.release(); }
    return this.get(companyId, id);
  }

  async deleteDraft(companyId: string, id: string) {
    const cur = await this.get(companyId, id);
    if (cur.status !== 'draft' && cur.status !== 'rejected') throw new ConflictException('Only drafts can be deleted');
    await this.pool.query('UPDATE gl_journals SET deleted_at = now() WHERE id = $1', [id]);
    await this.audit.record({ entity: JOURNAL_ENTITY, entityId: id, action: 'delete', before: { description: cur.description }, companyId });
  }

  // ---- validation ----------------------------------------------------------------------
  /** Everything that must hold for a journal to be submitted or posted. Returns the list of problems (empty = valid). */
  async validate(companyId: string, j: Awaited<ReturnType<JournalsService['get']>>): Promise<string[]> {
    const errors: string[] = [];
    if (j.lines.length < 2) errors.push('A journal needs at least two lines');
    const td = j.lines.reduce((a: number, l: { debit_base: string }) => a + Number(l.debit_base), 0), tc = j.lines.reduce((a: number, l: { credit_base: string }) => a + Number(l.credit_base), 0);
    if (!(td > 0) || Math.abs(td - tc) > 1e-9) errors.push(`Debits (${j.total_debit}) and credits (${j.total_credit}) must be equal and greater than zero`);
    const date = day(j.entry_date);
    const p = await this.periods.check(companyId, date, 'gl', !!j.adjustment_period); if (!p.ok) errors.push(p.reason!);
    if (j.auto_reverse_on && j.auto_reverse_on <= j.entry_date) errors.push('The automatic reversal date must be after the entry date');
    for (const l of j.lines as { line_no: number; account_id: string; cost_center_id: string | null; fund_id: string | null; dimensions: Record<string, string> }[]) {
      const e = await this.gl.validateLine(companyId, l.account_id, { costCenterId: l.cost_center_id, fundId: l.fund_id, dimensions: l.dimensions }, date, j.source === 'manual');
      errors.push(...e.map((m) => `Line ${l.line_no}: ${m}`));
    }
    return errors;
  }

  async check(companyId: string, id: string) { const errors = await this.validate(companyId, await this.get(companyId, id)); return { ok: !errors.length, errors }; }

  // ---- workflow ------------------------------------------------------------------------
  /** Validates, then routes through approval when a policy applies to the amount; otherwise the journal is approved at once. */
  async submit(companyId: string, user: AuthUser, id: string) {
    const j = await this.get(companyId, id);
    if (j.status !== 'draft' && j.status !== 'rejected') throw new ConflictException(`A ${j.status.replace('_', ' ')} journal cannot be submitted`);
    const errors = await this.validate(companyId, j); if (errors.length) throw new BadRequestException(errors);
    const amount = String(j.total_debit);
    const policy = (await this.q(`SELECT 1 FROM wf_policies WHERE company_id = $1 AND entity_type = $2 AND active AND ($3::numeric >= COALESCE(min_amount, $3::numeric)) AND ($3::numeric <= COALESCE(max_amount, $3::numeric)) LIMIT 1`, [companyId, JOURNAL_ENTITY, amount]))[0];
    if (!policy) {
      await this.pool.query(`UPDATE gl_journals SET status = 'approved', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: JOURNAL_ENTITY, entityId: id, action: 'submit', after: { approval: 'not required' }, companyId });
      return this.get(companyId, id);
    }
    await this.pool.query(`UPDATE gl_journals SET status = 'pending_approval', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    try {
      const req = await this.approvals.submit(companyId, user, { entityType: JOURNAL_ENTITY, entityId: id, amount, summary: `Journal: ${j.description}` });
      await this.pool.query('UPDATE gl_journals SET approval_id = $2 WHERE id = $1', [id, req.id]);
    } catch (e) {
      await this.pool.query(`UPDATE gl_journals SET status = $2, version = version + 1 WHERE id = $1`, [id, j.status]);
      throw e;
    }
    await this.audit.record({ entity: JOURNAL_ENTITY, entityId: id, action: 'submit', after: { approval: 'requested' }, companyId });
    return this.get(companyId, id);
  }

  private async ensureNumber(companyId: string, date: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'GL_JOURNAL', date, c); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'GL_JOURNAL', format: 'JE-{YYYY}-{N:6}', reset: 'yearly', gapless: true }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'GL_JOURNAL', date, c);
    }
  }

  /** Posts an approved journal: re-validates against the current period/accounts, assigns the gapless number, and makes it immutable. */
  async post(companyId: string, user: AuthUser, id: string) { return this.postInternal(companyId, user.id, id); }

  /**
   * Creates, validates, approves and posts a system-generated journal in one step (posting engine, T3.4).
   * Idempotent per (source, sourceRef): a second call returns the journal already posted. Nothing is left behind on failure.
   */
  async postSystem(companyId: string, i: JournalInput, opts: { source: string; sourceRef: string; reversesId?: string }) {
    const existing = (await this.q('SELECT id FROM gl_journals WHERE company_id = $1 AND source = $2 AND source_ref = $3 AND deleted_at IS NULL', [companyId, opts.source, opts.sourceRef]))[0];
    if (existing) return this.get(companyId, existing.id);
    const j = await this.createDraft(companyId, null, i, opts);
    const discard = () => this.pool.query('UPDATE gl_journals SET deleted_at = now() WHERE id = $1', [j.id]);
    try {
      const errors = await this.validate(companyId, j);
      if (errors.length) throw new BadRequestException(errors);
      await this.pool.query(`UPDATE gl_journals SET status = 'approved' WHERE id = $1`, [j.id]);
      return await this.postInternal(companyId, null, j.id);
    } catch (e) { await discard(); throw e; }
  }

  private async postInternal(companyId: string, userId: string | null, id: string) {
    const j = await this.get(companyId, id);
    if (j.status !== 'approved') throw new ConflictException(j.status === 'posted' ? 'The journal is already posted' : 'Only approved journals can be posted');
    const errors = await this.validate(companyId, j); if (errors.length) throw new BadRequestException(errors);
    const date = day(j.entry_date);
    const period = await this.periods.assertPostable(companyId, date, 'gl', !!j.adjustment_period);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const number = await this.ensureNumber(companyId, date, c);
      const r = await c.query(`UPDATE gl_journals SET status = 'posted', number = $3, period_id = $4, posted_by = $5, posted_at = now(), version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND status = 'approved'`, [id, companyId, number, period.id, userId]);
      if (!r.rowCount) throw new ConflictException('The journal changed concurrently; retry');
      await this.audit.record({ entity: JOURNAL_ENTITY, entityId: id, action: 'post', after: { number, period: period.name, totalDebit: j.total_debit }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return this.get(companyId, id);
  }

  // ---- reversals, auto-reversals, reclassifications (T3.5) --------------------------------------
  /** Posts the mirror image of a posted journal on `date` and links the two. Reversals themselves cannot be reversed. */
  async reverse(companyId: string, userId: string | null, id: string, i: { date: string; description?: string }) {
    const j = await this.get(companyId, id);
    if (j.status !== 'posted') throw new ConflictException('Only posted journals can be reversed');
    if (j.reversed_by_id) throw new ConflictException('The journal has already been reversed');
    if (j.reverses_id || j.kind === 'reversal') throw new ConflictException('A reversal cannot be reversed; post a new entry instead');
    if (i.date < day(j.entry_date)) throw new BadRequestException('The reversal date cannot precede the original entry');
    const input: JournalInput = {
      bookId: j.book_id, entryDate: i.date, description: (i.description ?? `Reversal of ${j.number}: ${j.description}`).slice(0, 500), currency: j.currency, exchangeRate: String(j.exchange_rate), kind: 'reversal',
      lines: (j.lines as Record<string, string | null>[]).map((l) => ({ accountId: l.account_id!, description: l.description, debit: l.credit!, credit: l.debit!, costCenterId: l.cost_center_id, fundId: l.fund_id, dimensions: l.dimensions as unknown as Record<string, string> })),
    };
    const rev = await this.postSystem(companyId, input, { source: 'reversal', sourceRef: id, reversesId: id });
    await this.pool.query('UPDATE gl_journals SET reversed_by_id = $2 WHERE id = $1', [id, rev.id]);
    await this.audit.record({ entity: JOURNAL_ENTITY, entityId: id, action: 'reverse', after: { reversalId: rev.id, reversalNumber: rev.number, date: i.date }, companyId });
    return rev;
  }

  /** Posts the automatic reversals that have come due (accruals, revaluations). A failure is retried on the next run, dated today. */
  async processAutoReversals(asOf: string, companyId?: string): Promise<{ reversed: number; failed: { id: string; error: string }[] }> {
    const due = await this.q(`SELECT id, company_id, to_char(auto_reverse_on, 'YYYY-MM-DD') AS on_date FROM gl_journals WHERE status = 'posted' AND reversed_by_id IS NULL AND auto_reverse_on IS NOT NULL AND auto_reverse_on <= $1 AND deleted_at IS NULL ${companyId ? 'AND company_id = $2' : ''} ORDER BY auto_reverse_on LIMIT 200`, companyId ? [asOf, companyId] : [asOf]);
    let reversed = 0; const failed: { id: string; error: string }[] = [];
    for (const d of due) {
      const attempt = async (date: string) => this.reverse(d.company_id, null, d.id, { date, description: undefined });
      try { await attempt(d.on_date); reversed++; }
      catch (e1) {
        try { if (d.on_date === asOf) throw e1; await attempt(asOf); reversed++; }
        catch (e) { failed.push({ id: d.id, error: [(e as { getResponse?: () => { message?: unknown } }).getResponse?.()?.message ?? (e as Error).message].flat().join('; ') }); }
      }
    }
    return { reversed, failed };
  }

  /** Moves `amount` between accounts / cost centers / funds / dimensions as a draft that follows the normal approval path. */
  async reclassify(companyId: string, userId: string, i: { date: string; description: string; amount: string; currency?: string; from: ReclassSide; to: ReclassSide }) {
    const from = (await this.q('SELECT normal_balance FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.from.accountId, companyId]))[0];
    if (!from) throw new BadRequestException('Source account not found');
    const fromSide = from.normal_balance === 'debit' ? 'credit' : 'debit'; // taking the amount out of the source
    const toSide = fromSide === 'credit' ? 'debit' : 'credit';
    return this.createDraft(companyId, userId, {
      entryDate: i.date, description: i.description, currency: i.currency, kind: 'reclass',
      lines: [{ ...i.from, description: i.description, [fromSide]: i.amount }, { ...i.to, description: i.description, [toSide]: i.amount }],
    });
  }
}

export interface ReclassSide { accountId: string; costCenterId?: string | null; fundId?: string | null; dimensions?: Record<string, string> }
