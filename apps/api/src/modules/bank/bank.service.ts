import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { PostingService } from '../gl/posting.service';
import type { AuthUser } from '../iam/iam.service';
import { pickAuto, reconcile, ruleMatches, scoreCandidates, type BankRule, type GlCandidate } from './match-rules';
import { fileHash, fingerprint, ParseError, parseStatement, type CsvOptions, type StatementFormat } from './statement-parsers';

const D = (v: unknown) => new Decimal(String(v ?? 0));
const day = (v: Date | string | null) => (v === null ? null : typeof v === 'string' ? v : v.toISOString().slice(0, 10));
const GL_LINES = `FROM gl_journal_lines jl JOIN gl_journals j ON j.id = jl.journal_id
  WHERE j.company_id = $1 AND j.status = 'posted' AND j.deleted_at IS NULL AND j.book_id = (SELECT id FROM gl_books WHERE company_id = $1 AND is_primary) AND jl.account_id = $2`;
const NOT_REVERSAL_NOISE = `AND NOT ((j.reversed_by_id IS NOT NULL OR j.reverses_id IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM bank_matches m2 JOIN gl_journal_lines l2 ON l2.id = m2.journal_line_id WHERE l2.journal_id IN (j.id, COALESCE(j.reversed_by_id, j.reverses_id))))`;
const SEL = `jl.id, jl.journal_id, j.number, j.entry_date, COALESCE(jl.description, j.description) AS description, (jl.debit_base - jl.credit_base) AS amount, j.source`;
const cand = (r: Record<string, unknown>): GlCandidate => ({ id: r.id as string, journalId: r.journal_id as string, journalNumber: (r.number as string) ?? null, date: day(r.entry_date as string)!, description: String(r.description ?? ''), amount: D(r.amount).toFixed(), source: String(r.source) });

@Injectable()
export class BankService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly posting: PostingService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  private async account(companyId: string, id: string) {
    const a = (await this.q('SELECT id, code, name, bank_name, gl_account_id, currency, account_last4 FROM bank_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]))[0];
    if (!a) throw new NotFoundException('Bank account not found');
    return a as { id: string; code: string; name: string; bank_name: string; gl_account_id: string; currency: string; account_last4: string | null };
  }
  private async baseCurrency(companyId: string) { return (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string; }
  private async glBalance(companyId: string, glAccountId: string, asOf?: string) {
    const r = (await this.q(`SELECT COALESCE(SUM(jl.debit_base - jl.credit_base), 0) AS v ${GL_LINES} AND ($3::date IS NULL OR j.entry_date <= $3)`, [companyId, glAccountId, asOf ?? null]))[0];
    return D(r.v);
  }

  async listAccounts(companyId: string) {
    const rows = await this.q('SELECT id, code, name, bank_name, gl_account_id, currency, account_last4 FROM bank_accounts WHERE company_id = $1 AND deleted_at IS NULL AND active ORDER BY code', [companyId]);
    const out = [];
    for (const a of rows) {
      const un = (await this.q(`SELECT COUNT(*) FILTER (WHERE status = 'unmatched')::int AS unmatched, COUNT(*)::int AS total FROM bank_statement_lines WHERE bank_account_id = $1`, [a.id]))[0];
      const last = (await this.q(`SELECT id, period_end, status, closing_balance FROM bank_statements WHERE bank_account_id = $1 ORDER BY period_end DESC, created_at DESC LIMIT 1`, [a.id]))[0];
      const gl = (await this.q(`SELECT COUNT(*)::int AS n ${GL_LINES} AND NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.journal_line_id = jl.id) ${NOT_REVERSAL_NOISE}`, [companyId, a.gl_account_id]))[0].n as number;
      out.push({ id: a.id, code: a.code, name: a.name, bankName: a.bank_name, currency: String(a.currency).trim(), last4: a.account_last4, glAccountId: a.gl_account_id, glBalance: (await this.glBalance(companyId, a.gl_account_id)).toFixed(), unmatchedLines: un.unmatched, unmatchedGl: gl,
        lastStatement: last ? { id: last.id, periodEnd: day(last.period_end), status: last.status, closingBalance: last.closing_balance === null ? null : D(last.closing_balance).toFixed() } : null });
    }
    return out;
  }

  // ---- import -------------------------------------------------------------------------------------
  async importStatement(companyId: string, user: AuthUser, bankAccountId: string, i: { format: StatementFormat; content: string; fileName?: string; csv?: CsvOptions; openingBalance?: string; closingBalance?: string }) {
    const acct = await this.account(companyId, bankAccountId);
    if (String(acct.currency).trim() !== (await this.baseCurrency(companyId))) throw new BadRequestException('Reconciliation currently supports bank accounts in the company base currency');
    let p; try { p = parseStatement(i.format, i.content, i.csv); } catch (e) { if (e instanceof ParseError) throw new BadRequestException(e.message); throw e; }
    if (p.currency && p.currency !== String(acct.currency).trim()) throw new BadRequestException(`The file is in ${p.currency} but the bank account is in ${String(acct.currency).trim()}`);
    if (p.accountHint && acct.account_last4 && p.accountHint.replace(/\D/g, '').length >= 4 && !p.accountHint.replace(/\D/g, '').endsWith(acct.account_last4)) throw new BadRequestException('The account number in the file does not match this bank account');
    if (!p.lines.length) throw new BadRequestException('The file has no transactions');
    if (p.lines.some((l) => new Decimal(l.amount).isZero())) p.warnings.push('Zero-amount transactions were skipped');
    const hash = fileHash(i.content);
    if ((await this.q('SELECT 1 FROM bank_statements WHERE bank_account_id = $1 AND file_hash = $2', [bankAccountId, hash]))[0]) throw new ConflictException('This file has already been imported for this bank account');
    const closing = i.closingBalance ?? p.closingBalance; const opening = i.openingBalance ?? p.openingBalance;
    const seen = new Map<string, number>(); const id = uuidv7(); const c = await this.pool.connect(); let inserted = 0; let skipped = 0;
    try {
      await c.query('BEGIN');
      const period = { start: p.periodStart, end: p.periodEnd! };
      await c.query(`INSERT INTO bank_statements (id, company_id, bank_account_id, format, file_name, file_hash, period_start, period_end, opening_balance, closing_balance, warnings, imported_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [id, companyId, bankAccountId, i.format, i.fileName ?? null, hash, period.start, period.end, opening ?? null, closing ?? null, JSON.stringify(p.warnings), user.id]);
      for (const l of p.lines) {
        if (new Decimal(l.amount).isZero()) { skipped++; continue; }
        const base = fingerprint(l, 0); const n = (seen.get(base) ?? 0); seen.set(base, n + 1);
        const fp = l.fitid ? base : fingerprint(l, n);
        const r = await c.query(`INSERT INTO bank_statement_lines (id, company_id, statement_id, bank_account_id, line_no, tx_date, description, reference, amount, fitid, tx_type, fingerprint) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (bank_account_id, fingerprint) DO NOTHING`,
          [uuidv7(), companyId, id, bankAccountId, inserted + skipped + 1, l.date, l.description.slice(0, 500), l.reference, l.amount, l.fitid, l.type, fp]);
        if (r.rowCount) inserted++; else skipped++;
      }
      await c.query('UPDATE bank_statements SET line_count = $2, skipped_count = $3 WHERE id = $1', [id, inserted, skipped]);
      await this.audit.record({ entity: 'bank_statement', entityId: id, action: 'import', after: { bankAccountId, format: i.format, lines: inserted, skipped, fileName: i.fileName ?? null }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return { ...(await this.getStatement(companyId, id)), imported: inserted, skipped, warnings: p.warnings };
  }

  async listStatements(companyId: string, bankAccountId?: string) {
    const rows = await this.q(`SELECT s.id, s.bank_account_id, b.code AS account_code, s.format, s.file_name, s.period_start, s.period_end, s.opening_balance, s.closing_balance, s.status, s.line_count, s.skipped_count, s.created_at,
        (SELECT COUNT(*)::int FROM bank_statement_lines l WHERE l.statement_id = s.id AND l.status = 'unmatched') AS unmatched
      FROM bank_statements s JOIN bank_accounts b ON b.id = s.bank_account_id WHERE s.company_id = $1 AND ($2::uuid IS NULL OR s.bank_account_id = $2) ORDER BY s.period_end DESC, s.created_at DESC LIMIT 200`, [companyId, bankAccountId ?? null]);
    return rows.map((r) => this.fmtStatement(r));
  }
  private fmtStatement(r: Record<string, unknown>) {
    return { id: r.id, bankAccountId: r.bank_account_id, accountCode: r.account_code, format: r.format, fileName: r.file_name, periodStart: day(r.period_start as string), periodEnd: day(r.period_end as string), openingBalance: r.opening_balance === null ? null : D(r.opening_balance).toFixed(), closingBalance: r.closing_balance === null ? null : D(r.closing_balance).toFixed(), status: r.status, lineCount: r.line_count, skippedCount: r.skipped_count, unmatched: r.unmatched, createdAt: r.created_at };
  }
  async getStatement(companyId: string, id: string) {
    const r = (await this.q(`SELECT s.id, s.bank_account_id, b.code AS account_code, s.format, s.file_name, s.period_start, s.period_end, s.opening_balance, s.closing_balance, s.status, s.line_count, s.skipped_count, s.created_at, s.warnings,
        (SELECT COUNT(*)::int FROM bank_statement_lines l WHERE l.statement_id = s.id AND l.status = 'unmatched') AS unmatched
      FROM bank_statements s JOIN bank_accounts b ON b.id = s.bank_account_id WHERE s.id = $1 AND s.company_id = $2`, [id, companyId]))[0];
    if (!r) throw new NotFoundException('Statement not found');
    return { ...this.fmtStatement(r), warnings: r.warnings as string[] };
  }
  async listLines(companyId: string, statementId: string, status?: string) {
    await this.getStatement(companyId, statementId);
    const rows = await this.q(`SELECT l.id, l.line_no, l.tx_date, l.description, l.reference, l.amount, l.status, l.tx_type,
        (SELECT COALESCE(json_agg(json_build_object('journalLineId', m.journal_line_id, 'method', m.method, 'journalNumber', j.number, 'description', COALESCE(jl.description, j.description))), '[]'::json) FROM bank_matches m JOIN gl_journal_lines jl ON jl.id = m.journal_line_id JOIN gl_journals j ON j.id = jl.journal_id WHERE m.line_id = l.id) AS matches
      FROM bank_statement_lines l WHERE l.statement_id = $1 AND l.company_id = $2 AND ($3::text IS NULL OR l.status = $3) ORDER BY l.tx_date, l.line_no`, [statementId, companyId, status ?? null]);
    return rows.map((r) => ({ id: r.id, lineNo: r.line_no, date: day(r.tx_date), description: r.description, reference: r.reference, amount: D(r.amount).toFixed(), status: r.status, type: r.tx_type, matches: r.matches }));
  }

  // ---- matching -----------------------------------------------------------------------------------
  private async line(companyId: string, id: string) {
    const l = (await this.q(`SELECT l.id, l.statement_id, l.bank_account_id, l.tx_date, l.description, l.reference, l.amount, l.status, s.status AS statement_status, b.gl_account_id
      FROM bank_statement_lines l JOIN bank_statements s ON s.id = l.statement_id JOIN bank_accounts b ON b.id = l.bank_account_id WHERE l.id = $1 AND l.company_id = $2`, [id, companyId]))[0];
    if (!l) throw new NotFoundException('Statement line not found');
    return { ...l, date: day(l.tx_date)!, amount: D(l.amount).toFixed() } as { id: string; statement_id: string; bank_account_id: string; date: string; description: string; reference: string | null; amount: string; status: string; statement_status: string; gl_account_id: string };
  }
  private open(l: { statement_status: string }) { if (l.statement_status === 'reconciled') throw new ConflictException('The statement is already reconciled'); }
  async unmatchedGl(companyId: string, bankAccountId: string, asOf?: string) {
    const a = await this.account(companyId, bankAccountId);
    const rows = await this.q(`SELECT ${SEL} ${GL_LINES} AND NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.journal_line_id = jl.id) ${NOT_REVERSAL_NOISE} AND ($3::date IS NULL OR j.entry_date <= $3) ORDER BY j.entry_date, j.number LIMIT 1000`, [companyId, a.gl_account_id, asOf ?? null]);
    return rows.map(cand);
  }
  async candidates(companyId: string, lineId: string, windowDays = 7) {
    const l = await this.line(companyId, lineId);
    const all = await this.unmatchedGl(companyId, l.bank_account_id);
    return { line: { id: l.id, date: l.date, amount: l.amount, description: l.description }, suggestions: scoreCandidates(l, all, windowDays), unmatchedGl: all.filter((c) => !new Decimal(c.amount).eq(l.amount) || Math.abs(Date.parse(c.date) - Date.parse(l.date)) / 864e5 > windowDays).slice(0, 200) };
  }
  private async doMatch(companyId: string, userId: string, l: { id: string; amount: string; gl_account_id: string }, glLineIds: string[], method: 'manual' | 'auto' | 'rule' | 'adjustment') {
    if (!glLineIds.length) throw new BadRequestException('Choose at least one ledger line');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const cur = (await c.query('SELECT status FROM bank_statement_lines WHERE id = $1 FOR UPDATE', [l.id])).rows[0];
      if (cur.status !== 'unmatched') throw new ConflictException(`The line is already ${cur.status}`);
      const rows = (await c.query(`SELECT ${SEL} ${GL_LINES} AND jl.id = ANY($3::uuid[]) AND NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.journal_line_id = jl.id)`, [companyId, l.gl_account_id, glLineIds])).rows;
      if (rows.length !== new Set(glLineIds).size) throw new BadRequestException('Some ledger lines are unavailable: wrong account, not posted, or already matched');
      const total = rows.reduce((t, r) => t.plus(D(r.amount)), new Decimal(0));
      if (!total.eq(l.amount)) throw new BadRequestException(`The selected ledger lines total ${total.toFixed(2)} but the bank line is ${D(l.amount).toFixed(2)}`);
      for (const r of rows) await c.query('INSERT INTO bank_matches (id, company_id, line_id, journal_line_id, method, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), companyId, l.id, r.id, method, userId]);
      await c.query(`UPDATE bank_statement_lines SET status = 'matched' WHERE id = $1`, [l.id]);
      await this.audit.record({ entity: 'bank_statement_line', entityId: l.id, action: `match_${method}`, after: { journalLineIds: glLineIds }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }
  async match(companyId: string, user: AuthUser, lineId: string, glLineIds: string[]) {
    const l = await this.line(companyId, lineId); this.open(l);
    await this.doMatch(companyId, user.id, l, glLineIds, 'manual');
    return this.lineView(companyId, lineId);
  }
  async unmatch(companyId: string, lineId: string) {
    const l = await this.line(companyId, lineId); this.open(l);
    if (l.status !== 'matched') throw new ConflictException('The line is not matched');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('DELETE FROM bank_matches WHERE line_id = $1', [lineId]);
      await c.query(`UPDATE bank_statement_lines SET status = 'unmatched' WHERE id = $1`, [lineId]);
      await this.audit.record({ entity: 'bank_statement_line', entityId: lineId, action: 'unmatch', companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return this.lineView(companyId, lineId);
  }
  async setIgnored(companyId: string, lineId: string, ignored: boolean) {
    const l = await this.line(companyId, lineId); this.open(l);
    if (ignored && l.status !== 'unmatched') throw new ConflictException('Only unmatched lines can be ignored');
    if (!ignored && l.status !== 'ignored') throw new ConflictException('The line is not ignored');
    await this.pool.query('UPDATE bank_statement_lines SET status = $2 WHERE id = $1', [lineId, ignored ? 'ignored' : 'unmatched']);
    await this.audit.record({ entity: 'bank_statement_line', entityId: lineId, action: ignored ? 'ignore' : 'unignore', companyId });
    return this.lineView(companyId, lineId);
  }
  private async lineView(companyId: string, lineId: string) {
    const l = await this.line(companyId, lineId);
    return (await this.listLines(companyId, l.statement_id)).find((x) => x.id === lineId)!;
  }

  /** Books an entry for a bank-only transaction (fee, interest, ...) and matches it to the line. */
  async adjust(companyId: string, user: AuthUser, lineId: string, i: { accountId: string; memo?: string | null; costCenterId?: string | null }, method: 'adjustment' | 'rule' = 'adjustment') {
    const l = await this.line(companyId, lineId); this.open(l);
    if (l.status !== 'unmatched') throw new ConflictException(`The line is already ${l.status}`);
    if (i.accountId === l.gl_account_id) throw new BadRequestException('Choose a different account than the bank account itself');
    const acc = (await this.q('SELECT is_postable, status FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.accountId, companyId]))[0];
    if (!acc || !acc.is_postable || acc.status !== 'active') throw new BadRequestException('The counter account must be an active, postable account');
    const amt = D(l.amount); const abs = amt.abs().toFixed(); const memo = (i.memo ?? l.description).slice(0, 200);
    const dep = amt.gt(0);
    const lines = dep ? [{ accountId: l.gl_account_id, debit: abs, description: memo }, { accountId: i.accountId, credit: abs, description: memo, costCenterId: i.costCenterId ?? null }] : [{ accountId: i.accountId, debit: abs, description: memo, costCenterId: i.costCenterId ?? null }, { accountId: l.gl_account_id, credit: abs, description: memo }];
    const ev = await this.posting.emit(companyId, { eventType: 'bank.adjustment.posted', sourceModule: 'bank', sourceRef: l.id, date: l.date, currency: await this.baseCurrency(companyId), payload: { lineId: l.id, _journal: { description: memo, lines } } });
    if (ev.status !== 'posted') throw new BadRequestException(`The accounting entry could not be posted: ${ev.error ?? ev.status}`);
    const gl = (await this.q('SELECT id FROM gl_journal_lines WHERE journal_id = $1 AND account_id = $2', [ev.journal_id, l.gl_account_id]))[0];
    await this.doMatch(companyId, user.id, l, [gl.id], method);
    return { ...(await this.lineView(companyId, lineId)), journalId: ev.journal_id };
  }

  // ---- rules ----------------------------------------------------------------------------------------
  private fmtRule(r: Record<string, unknown>) { return { id: r.id, bankAccountId: r.bank_account_id, name: r.name, priority: r.priority, matchText: r.match_text, direction: r.direction, amountMin: r.amount_min === null ? null : D(r.amount_min).toFixed(), amountMax: r.amount_max === null ? null : D(r.amount_max).toFixed(), accountId: r.account_id, memo: r.memo, active: r.active }; }
  async listRules(companyId: string) { return (await this.q('SELECT * FROM bank_rules WHERE company_id = $1 AND deleted_at IS NULL ORDER BY priority, name', [companyId])).map((r) => this.fmtRule(r)); }
  async saveRule(companyId: string, id: string | null, i: { bankAccountId?: string | null; name: string; priority?: number; matchText?: string | null; direction?: 'any' | 'debit' | 'credit'; amountMin?: string | null; amountMax?: string | null; accountId: string; memo?: string | null; active?: boolean }) {
    if (!i.matchText && i.amountMin == null && i.amountMax == null) throw new BadRequestException('A rule needs text to look for or an amount range');
    if (i.amountMin != null && i.amountMax != null && D(i.amountMin).gt(i.amountMax)) throw new BadRequestException('The minimum amount exceeds the maximum');
    if (i.bankAccountId) await this.account(companyId, i.bankAccountId);
    const acc = (await this.q('SELECT is_postable FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.accountId, companyId]))[0];
    if (!acc?.is_postable) throw new BadRequestException('The rule account must be a postable account');
    const vals = [i.bankAccountId ?? null, i.name, i.priority ?? 100, i.matchText ?? null, i.direction ?? 'any', i.amountMin ?? null, i.amountMax ?? null, i.accountId, i.memo ?? null, i.active ?? true];
    let rid = id;
    if (id) { const r = await this.pool.query('UPDATE bank_rules SET bank_account_id=$3, name=$4, priority=$5, match_text=$6, direction=$7, amount_min=$8, amount_max=$9, account_id=$10, memo=$11, active=$12 WHERE id=$1 AND company_id=$2 AND deleted_at IS NULL', [id, companyId, ...vals]); if (!r.rowCount) throw new NotFoundException('Rule not found'); }
    else { rid = uuidv7(); await this.pool.query('INSERT INTO bank_rules (id, company_id, bank_account_id, name, priority, match_text, direction, amount_min, amount_max, account_id, memo, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [rid, companyId, ...vals]); }
    await this.audit.record({ entity: 'bank_rule', entityId: rid!, action: id ? 'update' : 'create', after: i, companyId });
    return (await this.listRules(companyId)).find((r) => r.id === rid);
  }
  async deleteRule(companyId: string, id: string) {
    const r = await this.pool.query('UPDATE bank_rules SET deleted_at = now() WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]);
    if (!r.rowCount) throw new NotFoundException('Rule not found');
    await this.audit.record({ entity: 'bank_rule', entityId: id, action: 'delete', companyId });
    return { deleted: true };
  }

  /** Matches every unambiguous line to the ledger, then applies the rules to what is left. */
  async autoMatch(companyId: string, user: AuthUser, bankAccountId: string, o: { statementId?: string; dryRun?: boolean; windowDays?: number; useRules?: boolean }) {
    await this.account(companyId, bankAccountId);
    const lines = (await this.q(`SELECT l.id FROM bank_statement_lines l JOIN bank_statements s ON s.id = l.statement_id WHERE l.company_id = $1 AND l.bank_account_id = $2 AND l.status = 'unmatched' AND s.status = 'open' AND ($3::uuid IS NULL OR l.statement_id = $3) ORDER BY l.tx_date, l.line_no`, [companyId, bankAccountId, o.statementId ?? null])).map((r) => r.id as string);
    const rules = (await this.listRules(companyId)).filter((r) => r.active && (!r.bankAccountId || r.bankAccountId === bankAccountId)) as unknown as BankRule[];
    const used = new Set<string>(); const out: { lineId: string; description: string; amount: string; how: 'auto' | 'rule' | 'none'; journalLineId?: string; rule?: string; reasons?: string[] }[] = [];
    const pool = await this.unmatchedGl(companyId, bankAccountId);
    for (const id of lines) {
      const l = await this.line(companyId, id);
      const s = pickAuto(scoreCandidates(l, pool.filter((c) => !used.has(c.id)), o.windowDays ?? 5));
      if (s) { used.add(s.id); if (!o.dryRun) await this.doMatch(companyId, user.id, l, [s.id], 'auto'); out.push({ lineId: id, description: l.description, amount: l.amount, how: 'auto', journalLineId: s.id, reasons: s.reasons }); continue; }
      const rule = (o.useRules ?? true) ? rules.find((r) => ruleMatches(r, l)) : undefined;
      if (rule) { if (!o.dryRun) await this.adjust(companyId, user, id, { accountId: rule.accountId, memo: rule.memo ?? undefined }, 'rule'); out.push({ lineId: id, description: l.description, amount: l.amount, how: 'rule', rule: rule.name }); continue; }
      out.push({ lineId: id, description: l.description, amount: l.amount, how: 'none' });
    }
    return { dryRun: !!o.dryRun, matched: out.filter((x) => x.how === 'auto').length, byRule: out.filter((x) => x.how === 'rule').length, remaining: out.filter((x) => x.how === 'none').length, results: out };
  }

  // ---- reconciliation ---------------------------------------------------------------------------------
  async reconciliation(companyId: string, statementId: string) {
    const s = await this.getStatement(companyId, statementId); const a = await this.account(companyId, s.bankAccountId as string);
    if (s.closingBalance === null) throw new BadRequestException('The statement has no closing balance; set it first');
    const asOf = s.periodEnd as string;
    const gl = await this.glBalance(companyId, a.gl_account_id, asOf);
    const out = (await this.q(`SELECT ${SEL} ${GL_LINES} AND j.entry_date <= $3 ${NOT_REVERSAL_NOISE}
        AND (NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.journal_line_id = jl.id) OR EXISTS (SELECT 1 FROM bank_matches m JOIN bank_statement_lines sl ON sl.id = m.line_id WHERE m.journal_line_id = jl.id AND sl.tx_date > $3))
        ORDER BY j.entry_date`, [companyId, a.gl_account_id, asOf])).map(cand);
    const un = (await this.listLines(companyId, statementId)).filter((l) => l.status === 'unmatched');
    const r = reconcile(s.closingBalance as string, gl.toFixed(), out.map((x) => x.amount), un.map((x) => x.amount));
    return { statement: s, ...r, balanced: D(r.difference).isZero(), outstanding: out, unmatchedLines: un, canFinalize: s.status === 'open' && !un.length && D(r.difference).isZero() };
  }
  async setBalances(companyId: string, statementId: string, i: { openingBalance?: string | null; closingBalance?: string | null }) {
    const s = await this.getStatement(companyId, statementId);
    if (s.status === 'reconciled') throw new ConflictException('The statement is already reconciled');
    await this.pool.query('UPDATE bank_statements SET opening_balance = COALESCE($3, opening_balance), closing_balance = COALESCE($4, closing_balance) WHERE id = $1 AND company_id = $2', [statementId, companyId, i.openingBalance ?? null, i.closingBalance ?? null]);
    await this.audit.record({ entity: 'bank_statement', entityId: statementId, action: 'set_balances', before: { openingBalance: s.openingBalance, closingBalance: s.closingBalance }, after: i, companyId });
    return this.getStatement(companyId, statementId);
  }
  async finalize(companyId: string, user: AuthUser, statementId: string) {
    const r = await this.reconciliation(companyId, statementId);
    if (r.statement.status === 'reconciled') throw new ConflictException('The statement is already reconciled');
    if (r.unmatchedLines.length) throw new ConflictException(`${r.unmatchedLines.length} statement line(s) are still unmatched`);
    if (!r.balanced) throw new ConflictException(`The reconciliation is out of balance by ${r.difference}`);
    await this.pool.query(`UPDATE bank_statements SET status = 'reconciled', reconciled_by = $2, reconciled_at = now() WHERE id = $1 AND status = 'open'`, [statementId, user.id]);
    await this.audit.record({ entity: 'bank_statement', entityId: statementId, action: 'reconcile', after: { closingBalance: r.statementClosing, glBalance: r.glBalance }, companyId });
    return this.reconciliation(companyId, statementId);
  }
}
