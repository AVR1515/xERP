import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { PostingService } from '../gl/posting.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { duplicateKeys, lineAmount, policyErrors, type CategoryRule } from './expense-rules';
import { todayIso } from './hcm-rules';
import { LeaveService } from './leave.service';

type Row = Record<string, unknown>;
export interface ExpenseLineIn { expenseDate: string; categoryId: string; description: string; amount?: string; quantity?: string; hasReceipt?: boolean; receiptRef?: string | null }
const D = (v: Decimal.Value) => new Decimal(v);
const who = (u: AuthUser) => ({ id: u.id, email: u.email });

@Injectable()
export class ExpenseService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly posting: PostingService, private readonly leave: LeaveService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async glAccount(companyId: string, id: string, type: 'expense' | 'liability', what: string) {
    const a = (await this.q('SELECT type, is_postable FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]))[0];
    if (!a || a.type !== type || !a.is_postable) throw new BadRequestException(`${what} must be a postable ${type} account`);
  }

  // ---- settings and categories ----------------------------------------------------------------------------
  async settings(companyId: string) { return { reimbursablePayableAccountId: ((await this.q('SELECT reimbursable_payable_account_id AS a FROM hcm_payroll_settings WHERE company_id = $1', [companyId]))[0]?.a as string | null | undefined) ?? null }; }
  async setSettings(companyId: string, user: AuthUser, accountId: string | null) {
    if (accountId) await this.glAccount(companyId, accountId, 'liability', 'The reimbursable expenses payable account');
    await this.q('INSERT INTO hcm_payroll_settings (company_id, reimbursable_payable_account_id) VALUES ($1,$2) ON CONFLICT (company_id) DO UPDATE SET reimbursable_payable_account_id = $2, updated_at = now()', [companyId, accountId]);
    await this.audit.record({ entity: 'hcm_expense_settings', entityId: companyId, action: 'update', after: { accountId }, companyId, actor: who(user) });
    return this.settings(companyId);
  }
  categories(companyId: string) { return this.q(`SELECT id, code, name, gl_account_id, receipt_required_over::text AS receipt_required_over, per_diem_rate::text AS per_diem_rate, status, version FROM hcm_expense_categories WHERE company_id = $1 ORDER BY code`, [companyId]); }
  async createCategory(companyId: string, user: AuthUser, i: { code: string; name: string; glAccountId: string; receiptRequiredOver?: string; perDiemRate?: string | null }) {
    await this.glAccount(companyId, i.glAccountId, 'expense', 'The category account'); const id = uuidv7();
    try { await this.q('INSERT INTO hcm_expense_categories (id, company_id, code, name, gl_account_id, receipt_required_over, per_diem_rate) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, i.code, i.name, i.glAccountId, i.receiptRequiredOver ?? '75', i.perDiemRate ?? null]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A category with that code already exists'); throw e; }
    await this.audit.record({ entity: 'hcm_expense_category', entityId: id, action: 'create', after: { code: i.code }, companyId, actor: who(user) });
    return (await this.categories(companyId)).find((c) => c.id === id);
  }
  async updateCategory(companyId: string, user: AuthUser, id: string, i: { name?: string; glAccountId?: string; receiptRequiredOver?: string; perDiemRate?: string | null; status?: 'active' | 'inactive'; version: number }) {
    if (i.glAccountId) await this.glAccount(companyId, i.glAccountId, 'expense', 'The category account');
    const r = await this.q(`UPDATE hcm_expense_categories SET name = COALESCE($3, name), gl_account_id = COALESCE($4, gl_account_id), receipt_required_over = COALESCE($5, receipt_required_over), per_diem_rate = CASE WHEN $6::boolean THEN $7 ELSE per_diem_rate END, status = COALESCE($8, status), version = version + 1 WHERE id = $1 AND company_id = $2 AND version = $9 RETURNING id`,
      [id, companyId, i.name ?? null, i.glAccountId ?? null, i.receiptRequiredOver ?? null, i.perDiemRate !== undefined, i.perDiemRate ?? null, i.status ?? null, i.version]);
    if (!r.length) throw new ConflictException('The category changed or does not exist; reload and retry');
    await this.audit.record({ entity: 'hcm_expense_category', entityId: id, action: 'update', after: { ...i }, companyId, actor: who(user) });
    return (await this.categories(companyId)).find((c) => c.id === id);
  }

  // ---- reports -----------------------------------------------------------------------------------------------
  private static readonly SELECT = `r.id, r.number, r.employee_id, (e.first_name || ' ' || e.last_name) AS employee_name, r.title, r.purpose, r.status, r.total::text AS total, r.submitted_at, r.decided_at, r.decision_note, r.paid_at, r.payment_method, r.journal_id, r.version, e.manager_id`;
  async list(companyId: string, user: AuthUser, f: { scope: 'mine' | 'review' | 'all'; status?: string }) {
    const mine = await this.leave.myEmployee(companyId, user.id);
    const params: unknown[] = [companyId]; let where = 'r.company_id = $1';
    if (f.status) { params.push(f.status); where += ` AND r.status = $${params.length}`; }
    if (f.scope === 'all') { if (!user.permissions.has('hcm.expenses.read')) throw new ForbiddenException('You cannot view all expense reports'); }
    else if (f.scope === 'review') { if (user.permissions.has('hcm.expenses.approve') || user.permissions.has('hcm.expenses.read')) where += ` AND r.status <> 'draft'`; else { params.push(mine?.id ?? null); where += ` AND e.manager_id = $${params.length} AND r.status <> 'draft'`; } }
    else { params.push(mine?.id ?? null); where += ` AND r.employee_id = $${params.length}`; }
    return this.q(`SELECT ${ExpenseService.SELECT} FROM hcm_expense_reports r JOIN hcm_employees e ON e.id = r.employee_id WHERE ${where} ORDER BY r.created_at DESC LIMIT 300`, params);
  }
  async get(companyId: string, user: AuthUser, id: string): Promise<Row & { lines: Row[] }> {
    const r = (await this.q(`SELECT ${ExpenseService.SELECT} FROM hcm_expense_reports r JOIN hcm_employees e ON e.id = r.employee_id WHERE r.id = $1 AND r.company_id = $2`, [id, companyId]))[0];
    if (!r) throw new NotFoundException('Expense report not found');
    const mine = await this.leave.myEmployee(companyId, user.id);
    if (r.employee_id !== mine?.id && r.manager_id !== mine?.id && !user.permissions.has('hcm.expenses.read') && !user.permissions.has('hcm.expenses.approve')) throw new NotFoundException('Expense report not found');
    const lines = await this.q(`SELECT l.id, l.expense_date::text AS expense_date, l.category_id, c.code AS category_code, c.name AS category_name, l.description, l.quantity::text AS quantity, l.amount::text AS amount, l.has_receipt, l.receipt_ref FROM hcm_expense_lines l JOIN hcm_expense_categories c ON c.id = l.category_id WHERE l.report_id = $1 ORDER BY l.expense_date, l.id`, [id]);
    return { ...r, lines };
  }
  private async resolveLines(companyId: string, lines: ExpenseLineIn[]) {
    const out = [];
    for (const l of lines) {
      const c = (await this.q(`SELECT code, receipt_required_over::text AS rro, per_diem_rate::text AS pdr, status FROM hcm_expense_categories WHERE id = $1 AND company_id = $2`, [l.categoryId, companyId]))[0];
      if (!c || c.status !== 'active') throw new BadRequestException('Unknown or inactive expense category');
      const cat: CategoryRule = { code: c.code as string, receiptRequiredOver: c.rro as string, perDiemRate: c.pdr as string | null };
      let a; try { a = lineAmount(cat, l); } catch (e) { throw new BadRequestException((e as Error).message); }
      out.push({ ...l, cat, amount: a.amount, quantity: a.quantity, hasReceipt: l.hasReceipt ?? false });
    }
    return out;
  }
  private async writeLines(companyId: string, reportId: string, lines: Awaited<ReturnType<ExpenseService['resolveLines']>>, c: PoolClient) {
    await this.q('DELETE FROM hcm_expense_lines WHERE report_id = $1', [reportId], c);
    for (const l of lines) await this.q('INSERT INTO hcm_expense_lines (id, report_id, company_id, expense_date, category_id, description, quantity, amount, has_receipt, receipt_ref) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [uuidv7(), reportId, companyId, l.expenseDate, l.categoryId, l.description, l.quantity?.toFixed(2) ?? null, l.amount.toFixed(2), l.hasReceipt, l.receiptRef ?? null], c);
    const total = lines.reduce((a, l) => a.plus(l.amount), D(0));
    await this.q('UPDATE hcm_expense_reports SET total = $2, version = version + 1 WHERE id = $1', [reportId, total.toFixed(2)], c);
  }
  private async number(companyId: string, c: PoolClient) {
    const date = todayIso();
    try { return await this.numbering.allocate(companyId, 'HCM_EXPENSE', date, c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'HCM_EXPENSE', format: 'EXP-{N:4}', reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'HCM_EXPENSE', date, c);
    }
  }
  private async ownerOf(companyId: string, user: AuthUser, employeeId?: string) {
    const mine = await this.leave.myEmployee(companyId, user.id);
    if (!employeeId || employeeId === mine?.id) { if (!mine) throw new BadRequestException('Your user is not linked to an employee record'); return mine.id; }
    if (!user.permissions.has('hcm.expenses.manage')) throw new ForbiddenException('You can only create expense reports for yourself');
    const e = (await this.q('SELECT 1 FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [employeeId, companyId]))[0];
    if (!e) throw new NotFoundException('Employee not found');
    return employeeId;
  }
  async create(companyId: string, user: AuthUser, i: { employeeId?: string; title: string; purpose?: string | null; lines: ExpenseLineIn[] }) {
    const employeeId = await this.ownerOf(companyId, user, i.employeeId); const lines = await this.resolveLines(companyId, i.lines);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN'); const id = uuidv7(); const number = await this.number(companyId, c);
      await this.q('INSERT INTO hcm_expense_reports (id, company_id, number, employee_id, title, purpose, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, number, employeeId, i.title, i.purpose ?? null, user.id], c);
      await this.writeLines(companyId, id, lines, c);
      await this.audit.record({ entity: 'hcm_expense_report', entityId: id, action: 'create', after: { number, employeeId, lines: lines.length }, companyId, actor: who(user) }, c);
      await c.query('COMMIT'); return this.get(companyId, user, id);
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }
  private async editable(companyId: string, user: AuthUser, id: string) {
    const r = (await this.q('SELECT employee_id, status, version, created_by FROM hcm_expense_reports WHERE id = $1 AND company_id = $2', [id, companyId]))[0];
    if (!r) throw new NotFoundException('Expense report not found');
    const mine = await this.leave.myEmployee(companyId, user.id);
    if (r.employee_id !== mine?.id && !user.permissions.has('hcm.expenses.manage')) throw new ForbiddenException('You can only change your own expense reports');
    return r;
  }
  async update(companyId: string, user: AuthUser, id: string, i: { title?: string; purpose?: string | null; lines?: ExpenseLineIn[]; version: number }) {
    const r = await this.editable(companyId, user, id);
    if (!['draft', 'rejected'].includes(r.status as string)) throw new ConflictException('Only draft or rejected reports can be edited');
    if (r.version !== i.version) throw new ConflictException('The report changed; reload and retry');
    const lines = i.lines ? await this.resolveLines(companyId, i.lines) : null; const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await this.q(`UPDATE hcm_expense_reports SET title = COALESCE($2, title), purpose = CASE WHEN $3::boolean THEN $4 ELSE purpose END, status = 'draft', decision_note = NULL WHERE id = $1`, [id, i.title ?? null, i.purpose !== undefined, i.purpose ?? null], c);
      if (lines) await this.writeLines(companyId, id, lines, c); else await this.q('UPDATE hcm_expense_reports SET version = version + 1 WHERE id = $1', [id], c);
      await this.audit.record({ entity: 'hcm_expense_report', entityId: id, action: 'update', after: { lines: lines?.length }, companyId, actor: who(user) }, c);
      await c.query('COMMIT'); return this.get(companyId, user, id);
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }
  async remove(companyId: string, user: AuthUser, id: string) {
    const r = await this.editable(companyId, user, id);
    if (r.status !== 'draft') throw new ConflictException('Only drafts can be deleted');
    await this.q('DELETE FROM hcm_expense_lines WHERE report_id = $1', [id]); await this.q('DELETE FROM hcm_expense_reports WHERE id = $1', [id]);
    await this.audit.record({ entity: 'hcm_expense_report', entityId: id, action: 'delete', after: {}, companyId, actor: who(user) });
    return { id };
  }
  /** Validates company policy and sends the report to the approver. Returns warnings (possible repeats of earlier reports). */
  async submit(companyId: string, user: AuthUser, id: string) {
    const r = await this.editable(companyId, user, id);
    if (!['draft', 'rejected'].includes(r.status as string)) throw new ConflictException('The report was already submitted');
    const rep = await this.get(companyId, user, id); const today = todayIso();
    if (!rep.lines.length) throw new BadRequestException('Add at least one expense line');
    const cats = new Map((await this.q('SELECT id, code, receipt_required_over::text AS rro, per_diem_rate::text AS pdr FROM hcm_expense_categories WHERE company_id = $1', [companyId])).map((c) => [c.id as string, { code: c.code as string, receiptRequiredOver: c.rro as string, perDiemRate: c.pdr as string | null }]));
    const errors = rep.lines.flatMap((l) => policyErrors(cats.get(l.category_id as string)!, { expenseDate: l.expense_date as string, amount: D(l.amount as string), hasReceipt: l.has_receipt as boolean }, today));
    if (duplicateKeys(rep.lines.map((l) => ({ expenseDate: l.expense_date as string, categoryId: l.category_id as string, amount: l.amount as string }))).length) errors.push('The report repeats an expense (same date, category and amount)');
    if (errors.length) throw new BadRequestException(errors.join('; '));
    const warnings: string[] = [];
    for (const l of rep.lines) {
      const d = (await this.q(`SELECT r.number FROM hcm_expense_lines x JOIN hcm_expense_reports r ON r.id = x.report_id WHERE r.employee_id = $1 AND r.id <> $2 AND r.status <> 'rejected' AND x.expense_date = $3::date AND x.category_id = $4 AND x.amount = $5 LIMIT 1`, [rep.employee_id, id, l.expense_date, l.category_id, l.amount]))[0];
      if (d) warnings.push(`${l.category_code} ${l.expense_date} ${l.amount} may already be in ${d.number as string}`);
    }
    await this.q(`UPDATE hcm_expense_reports SET status = 'submitted', submitted_at = now(), version = version + 1 WHERE id = $1`, [id]);
    await this.audit.record({ entity: 'hcm_expense_report', entityId: id, action: 'submit', after: { total: rep.total, warnings: warnings.length }, companyId, actor: who(user) });
    return { ...(await this.get(companyId, user, id)), warnings };
  }
  private async canDecide(companyId: string, user: AuthUser, employeeId: string, managerId: string | null) {
    const mine = await this.leave.myEmployee(companyId, user.id);
    if (mine?.id === employeeId) throw new ForbiddenException('You cannot approve your own expense report');
    if (!(mine && managerId === mine.id) && !user.permissions.has('hcm.expenses.approve')) throw new ForbiddenException('Only the employee\'s manager or an expense approver can decide');
  }
  async decide(companyId: string, user: AuthUser, id: string, i: { approve: boolean; note?: string | null; version: number }) {
    const rep = await this.get(companyId, user, id);
    if (rep.status !== 'submitted') throw new ConflictException('Only submitted reports can be decided');
    if (rep.version !== i.version) throw new ConflictException('The report changed; reload and retry');
    await this.canDecide(companyId, user, rep.employee_id as string, rep.manager_id as string | null);
    if (!i.approve) {
      if (!i.note) throw new BadRequestException('Explain why the report is rejected');
      await this.q(`UPDATE hcm_expense_reports SET status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3, version = version + 1 WHERE id = $1`, [id, user.id, i.note]);
    } else {
      const s = await this.settings(companyId); if (!s.reimbursablePayableAccountId) throw new BadRequestException('Configure the reimbursable expenses payable account first');
      const cats = new Map((await this.q('SELECT id, gl_account_id FROM hcm_expense_categories WHERE company_id = $1', [companyId])).map((c) => [c.id as string, c.gl_account_id as string]));
      const by = new Map<string, Decimal>(); for (const l of rep.lines) by.set(cats.get(l.category_id as string)!, (by.get(cats.get(l.category_id as string)!) ?? D(0)).plus(l.amount as string));
      const memo = `Expense report ${rep.number as string} · ${rep.employee_name as string}`;
      const jl = [...[...by].map(([accountId, v]) => ({ accountId, debit: v.toFixed(2), description: memo })), { accountId: s.reimbursablePayableAccountId, credit: D(rep.total as string).toFixed(2), description: memo }];
      const ev = await this.posting.emit(companyId, { eventType: 'hcm.expense.approved', sourceModule: 'hcm', sourceRef: id, date: todayIso(), payload: { reportId: id, total: rep.total, _journal: { description: memo, lines: jl } } });
      if (ev.status !== 'posted' || !ev.journal_id) throw new BadRequestException(`The expense entry could not be posted: ${ev.error ?? ev.status}`);
      await this.q(`UPDATE hcm_expense_reports SET status = 'approved', decided_by = $2, decided_at = now(), decision_note = $3, journal_id = $4, version = version + 1 WHERE id = $1`, [id, user.id, i.note ?? null, ev.journal_id]);
    }
    await this.audit.record({ entity: 'hcm_expense_report', entityId: id, action: i.approve ? 'approve' : 'reject', after: { total: rep.total }, companyId, actor: who(user) });
    return this.get(companyId, user, id);
  }
  /** Records the reimbursement: Dr reimbursable payable, Cr bank. */
  async pay(companyId: string, user: AuthUser, id: string, i: { bankAccountId: string; method: 'ach' | 'check' | 'cash'; version: number }) {
    const rep = await this.get(companyId, user, id);
    if (rep.status !== 'approved') throw new ConflictException(rep.status === 'paid' ? 'The report is already paid' : 'Only approved reports can be paid');
    if (rep.version !== i.version) throw new ConflictException('The report changed; reload and retry');
    const bank = (await this.q('SELECT gl_account_id FROM bank_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND active', [i.bankAccountId, companyId]))[0];
    if (!bank) throw new BadRequestException('Unknown bank account');
    const s = await this.settings(companyId); const memo = `Reimbursement ${rep.number as string} · ${rep.employee_name as string}`; const amt = D(rep.total as string).toFixed(2);
    const ev = await this.posting.emit(companyId, { eventType: 'hcm.expense.paid', sourceModule: 'hcm', sourceRef: id, date: todayIso(), payload: { reportId: id, amount: amt, _journal: { description: memo, lines: [{ accountId: s.reimbursablePayableAccountId, debit: amt, description: memo }, { accountId: bank.gl_account_id as string, credit: amt, description: memo }] } } });
    if (ev.status !== 'posted' || !ev.journal_id) throw new BadRequestException(`The payment entry could not be posted: ${ev.error ?? ev.status}`);
    await this.q(`UPDATE hcm_expense_reports SET status = 'paid', paid_at = now(), payment_journal_id = $2, bank_account_id = $3, payment_method = $4, version = version + 1 WHERE id = $1`, [id, ev.journal_id, i.bankAccountId, i.method]);
    await this.audit.record({ entity: 'hcm_expense_report', entityId: id, action: 'pay', after: { amount: amt, method: i.method }, companyId, actor: who(user) });
    return this.get(companyId, user, id);
  }
}
