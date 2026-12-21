import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { PostingService } from '../gl/posting.service';
import { decryptSecret, encryptSecret } from '../iam/crypto-secrets';
import type { AuthUser } from '../iam/iam.service';
import { validRouting } from '../masterdata/party-rules';
import { buildNacha } from '../ap/nacha';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
export interface SettingsInput { salaryExpenseAccountId?: string | null; employerTaxExpenseAccountId?: string | null; benefitExpenseAccountId?: string | null; wagesPayableAccountId?: string | null; taxPayableAccountId?: string | null }
export interface DeductionTypeInput { code: string; name: string; kind: 'benefit' | 'retirement' | 'garnishment' | 'other'; taxTreatment: 'pre_tax' | 'pre_tax_income' | 'post_tax'; calcMethod: 'fixed' | 'percent'; employerMatchPct?: string; employerFixed?: string; annualLimit?: string | null; liabilityAccountId: string; expenseAccountId?: string | null; status?: 'active' | 'inactive' }
export interface Settings { salaryExpenseAccountId: string | null; employerTaxExpenseAccountId: string | null; benefitExpenseAccountId: string | null; wagesPayableAccountId: string | null; taxPayableAccountId: string | null }
interface RunDetail { id: string; run_number: string; pay_date: string; lines: { gross: string; net: string; employee_taxes: Record<string, string>; employer_taxes: Record<string, string>; deductions: { deduction_type_id: string; amount: string; employer_amount: string }[] }[] }

@Injectable()
export class PayrollAccountingService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly posting: PostingService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows as Row[]); }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }
  private async account(companyId: string, id: string | null | undefined, type: 'asset' | 'liability' | 'expense', what: string) {
    if (!id) return;
    const a = (await this.q('SELECT type, is_postable FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]))[0];
    if (!a || a.type !== type || !a.is_postable) throw new BadRequestException(`${what} must be a postable ${type} account`);
  }

  // ---- GL settings ----------------------------------------------------------------------------------------
  async settings(companyId: string): Promise<Settings> {
    const s = (await this.q('SELECT salary_expense_account_id, employer_tax_expense_account_id, benefit_expense_account_id, wages_payable_account_id, tax_payable_account_id FROM hcm_payroll_settings WHERE company_id = $1', [companyId]))[0];
    const g = (k: string) => (s?.[k] as string | null | undefined) ?? null;
    return { salaryExpenseAccountId: g('salary_expense_account_id'), employerTaxExpenseAccountId: g('employer_tax_expense_account_id'), benefitExpenseAccountId: g('benefit_expense_account_id'), wagesPayableAccountId: g('wages_payable_account_id'), taxPayableAccountId: g('tax_payable_account_id') };
  }
  async setSettings(companyId: string, user: AuthUser, i: SettingsInput) {
    await this.account(companyId, i.salaryExpenseAccountId, 'expense', 'The salary expense account'); await this.account(companyId, i.employerTaxExpenseAccountId, 'expense', 'The employer tax expense account'); await this.account(companyId, i.benefitExpenseAccountId, 'expense', 'The benefit expense account');
    await this.account(companyId, i.wagesPayableAccountId, 'liability', 'The wages payable account'); await this.account(companyId, i.taxPayableAccountId, 'liability', 'The payroll taxes payable account');
    const cur = await this.settings(companyId); const m = { ...cur, ...Object.fromEntries(Object.entries(i).filter(([, v]) => v !== undefined)) } as typeof cur;
    await this.q(`INSERT INTO hcm_payroll_settings (company_id, salary_expense_account_id, employer_tax_expense_account_id, benefit_expense_account_id, wages_payable_account_id, tax_payable_account_id) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (company_id) DO UPDATE SET salary_expense_account_id=$2, employer_tax_expense_account_id=$3, benefit_expense_account_id=$4, wages_payable_account_id=$5, tax_payable_account_id=$6, updated_at = now()`,
    [companyId, m.salaryExpenseAccountId, m.employerTaxExpenseAccountId, m.benefitExpenseAccountId, m.wagesPayableAccountId, m.taxPayableAccountId]);
    await this.audit.record({ entity: 'hcm_payroll_settings', entityId: companyId, action: 'update', after: m, companyId, actor: this.who(user) });
    return this.settings(companyId);
  }

  // ---- deduction / benefit types ---------------------------------------------------------------------------
  private static readonly TYPE_COLS = 'id, code, name, kind, tax_treatment, calc_method, employer_match_pct::text AS employer_match_pct, employer_fixed::text AS employer_fixed, annual_limit::text AS annual_limit, liability_account_id, expense_account_id, status, version';
  types(companyId: string) { return this.q(`SELECT ${PayrollAccountingService.TYPE_COLS} FROM hcm_deduction_types WHERE company_id = $1 ORDER BY code`, [companyId]); }
  async createType(companyId: string, user: AuthUser, i: DeductionTypeInput) {
    await this.account(companyId, i.liabilityAccountId, 'liability', 'The liability account'); await this.account(companyId, i.expenseAccountId, 'expense', 'The expense account');
    const id = uuidv7();
    try { await this.q('INSERT INTO hcm_deduction_types (id, company_id, code, name, kind, tax_treatment, calc_method, employer_match_pct, employer_fixed, annual_limit, liability_account_id, expense_account_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [id, companyId, i.code, i.name, i.kind, i.taxTreatment, i.calcMethod, i.employerMatchPct ?? '0', i.employerFixed ?? '0', i.annualLimit ?? null, i.liabilityAccountId, i.expenseAccountId ?? null]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A deduction type with that code already exists'); throw e; }
    if (i.kind === 'garnishment' && i.taxTreatment !== 'post_tax') throw new BadRequestException('Garnishments are post-tax');
    await this.audit.record({ entity: 'hcm_deduction_type', entityId: id, action: 'create', after: { code: i.code, taxTreatment: i.taxTreatment }, companyId, actor: this.who(user) });
    return (await this.types(companyId)).find((t) => t.id === id);
  }
  async updateType(companyId: string, user: AuthUser, id: string, i: Partial<DeductionTypeInput> & { version: number }) {
    const cur = (await this.q('SELECT * FROM hcm_deduction_types WHERE id = $1 AND company_id = $2', [id, companyId]))[0];
    if (!cur) throw new NotFoundException('Deduction type not found');
    await this.account(companyId, i.liabilityAccountId, 'liability', 'The liability account'); await this.account(companyId, i.expenseAccountId, 'expense', 'The expense account');
    const r = await this.q(`UPDATE hcm_deduction_types SET name = COALESCE($3, name), employer_match_pct = COALESCE($4, employer_match_pct), employer_fixed = COALESCE($5, employer_fixed), annual_limit = CASE WHEN $6::boolean THEN $7 ELSE annual_limit END,
      liability_account_id = COALESCE($8, liability_account_id), expense_account_id = CASE WHEN $9::boolean THEN $10 ELSE expense_account_id END, status = COALESCE($11, status), version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND version = $12 RETURNING id`,
    [id, companyId, i.name ?? null, i.employerMatchPct ?? null, i.employerFixed ?? null, i.annualLimit !== undefined, i.annualLimit ?? null, i.liabilityAccountId ?? null, i.expenseAccountId !== undefined, i.expenseAccountId ?? null, i.status ?? null, i.version]);
    if (!r.length) throw new ConflictException('The deduction type changed; reload and retry');
    await this.audit.record({ entity: 'hcm_deduction_type', entityId: id, action: 'update', after: { ...i }, companyId, actor: this.who(user) });
    return (await this.types(companyId)).find((t) => t.id === id);
  }

  // ---- employee deductions ----------------------------------------------------------------------------------
  employeeDeductions(companyId: string, employeeId: string) {
    return this.q(`SELECT d.id, d.deduction_type_id, t.code, t.name, t.kind, t.tax_treatment, t.calc_method, d.amount::text AS amount, d.start_date::text AS start_date, d.end_date::text AS end_date, d.note, d.status
      FROM hcm_employee_deductions d JOIN hcm_deduction_types t ON t.id = d.deduction_type_id WHERE d.company_id = $1 AND d.employee_id = $2 ORDER BY d.status, t.code, d.start_date`, [companyId, employeeId]);
  }
  async addEmployeeDeduction(companyId: string, user: AuthUser, employeeId: string, i: { deductionTypeId: string; amount: string; startDate: string; endDate?: string | null; note?: string | null }) {
    const e = (await this.q('SELECT 1 FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [employeeId, companyId]))[0];
    if (!e) throw new NotFoundException('Employee not found');
    const t = (await this.q('SELECT calc_method, status FROM hcm_deduction_types WHERE id = $1 AND company_id = $2', [i.deductionTypeId, companyId]))[0];
    if (!t || t.status !== 'active') throw new BadRequestException('Unknown or inactive deduction type');
    if (t.calc_method === 'percent' && D(i.amount).gt(100)) throw new BadRequestException('A percentage cannot exceed 100');
    const dup = (await this.q(`SELECT 1 FROM hcm_employee_deductions WHERE employee_id = $1 AND deduction_type_id = $2 AND status = 'active' AND (end_date IS NULL OR end_date >= $3::date) AND ($4::date IS NULL OR start_date <= $4::date)`, [employeeId, i.deductionTypeId, i.startDate, i.endDate ?? null]))[0];
    if (dup) throw new ConflictException('The employee already has this deduction in that period; end it first');
    const id = uuidv7();
    await this.q('INSERT INTO hcm_employee_deductions (id, company_id, employee_id, deduction_type_id, amount, start_date, end_date, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, employeeId, i.deductionTypeId, i.amount, i.startDate, i.endDate ?? null, i.note ?? null]);
    await this.audit.record({ entity: 'hcm_employee_deduction', entityId: id, action: 'create', after: { employeeId, deductionTypeId: i.deductionTypeId, amount: i.amount }, companyId, actor: this.who(user) });
    return (await this.employeeDeductions(companyId, employeeId)).find((d) => d.id === id);
  }
  async endEmployeeDeduction(companyId: string, user: AuthUser, id: string, endDate: string) {
    const r = await this.q(`UPDATE hcm_employee_deductions SET status = 'ended', end_date = LEAST(COALESCE(end_date, $3::date), $3::date), version = version + 1 WHERE id = $1 AND company_id = $2 AND status = 'active' AND $3::date >= start_date RETURNING employee_id`, [id, companyId, endDate]);
    if (!r.length) throw new NotFoundException('Active deduction not found, or the end date is before its start');
    await this.audit.record({ entity: 'hcm_employee_deduction', entityId: id, action: 'end', after: { endDate }, companyId, actor: this.who(user) });
    return this.employeeDeductions(companyId, r[0]!.employee_id as string);
  }

  // ---- direct deposit ---------------------------------------------------------------------------------------
  async bank(companyId: string, employeeId: string) {
    const b = (await this.q('SELECT routing_number, account_last4, account_type, version FROM hcm_employee_bank WHERE company_id = $1 AND employee_id = $2', [companyId, employeeId]))[0];
    return b ? { configured: true, routingNumber: b.routing_number, accountLast4: b.account_last4, accountType: b.account_type, version: b.version } : { configured: false, version: 0 };
  }
  async setBank(companyId: string, user: AuthUser, employeeId: string, i: { routingNumber: string; accountNumber: string; accountType: 'checking' | 'savings' }) {
    const e = (await this.q('SELECT 1 FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [employeeId, companyId]))[0];
    if (!e) throw new NotFoundException('Employee not found');
    if (!validRouting(i.routingNumber)) throw new BadRequestException('The routing number is not a valid ABA number');
    if (!/^\d{4,17}$/.test(i.accountNumber)) throw new BadRequestException('The account number must have 4 to 17 digits');
    await this.q(`INSERT INTO hcm_employee_bank (id, company_id, employee_id, routing_number, account_enc, account_last4, account_type) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (company_id, employee_id) DO UPDATE SET routing_number=$4, account_enc=$5, account_last4=$6, account_type=$7, version = hcm_employee_bank.version + 1, updated_at = now()`,
    [uuidv7(), companyId, employeeId, i.routingNumber, encryptSecret(i.accountNumber), i.accountNumber.slice(-4), i.accountType]);
    await this.audit.record({ entity: 'hcm_employee_bank', entityId: employeeId, action: 'update', after: { accountLast4: i.accountNumber.slice(-4), accountType: i.accountType }, companyId, actor: this.who(user) });
    return this.bank(companyId, employeeId);
  }
  async removeBank(companyId: string, user: AuthUser, employeeId: string) {
    await this.q('DELETE FROM hcm_employee_bank WHERE company_id = $1 AND employee_id = $2', [companyId, employeeId]);
    await this.audit.record({ entity: 'hcm_employee_bank', entityId: employeeId, action: 'delete', after: {}, companyId, actor: this.who(user) });
    return this.bank(companyId, employeeId);
  }

  // ---- accounting -------------------------------------------------------------------------------------------
  /** Emits the payroll event (idempotent by run id) and returns the journal id. Throws if settings are incomplete or the period is closed. */
  async postRun(companyId: string, run: RunDetail): Promise<string> {
    const s = await this.settings(companyId);
    const missing = ([['salaryExpenseAccountId', 'salary expense'], ['employerTaxExpenseAccountId', 'employer tax expense'], ['wagesPayableAccountId', 'wages payable'], ['taxPayableAccountId', 'payroll taxes payable']] as const).filter(([k]) => !s[k]).map(([, n]) => n);
    if (missing.length) throw new BadRequestException(`Configure the payroll accounts first: ${missing.join(', ')}`);
    const types = new Map((await this.types(companyId)).map((t) => [t.id as string, t]));
    const add = (m: Map<string, Decimal>, k: string, v: Decimal) => m.set(k, (m.get(k) ?? D(0)).plus(v));
    let gross = D(0), net = D(0), eeTax = D(0), erTax = D(0); const liab = new Map<string, Decimal>(); const exp = new Map<string, Decimal>();
    for (const l of run.lines) {
      gross = gross.plus(l.gross); net = net.plus(l.net);
      eeTax = eeTax.plus(Object.values(l.employee_taxes).reduce((a, v) => a.plus(v), D(0))); erTax = erTax.plus(Object.values(l.employer_taxes).reduce((a, v) => a.plus(v), D(0)));
      for (const d of l.deductions) {
        const t = types.get(d.deduction_type_id)!; add(liab, t.liability_account_id as string, D(d.amount).plus(d.employer_amount));
        if (D(d.employer_amount).gt(0)) { const acc = (t.expense_account_id as string | null) ?? s.benefitExpenseAccountId; if (!acc) throw new BadRequestException(`Configure an expense account for ${t.code as string} or a default benefit expense account`); add(exp, acc, D(d.employer_amount)); }
      }
    }
    const memo = `Payroll ${run.run_number}`; const lines: { accountId: string; debit?: string; credit?: string; description: string }[] = [];
    const dr = (accountId: string, v: Decimal, d: string) => { if (v.gt(0)) lines.push({ accountId, debit: v.toFixed(2), description: d }); };
    const cr = (accountId: string, v: Decimal, d: string) => { if (v.gt(0)) lines.push({ accountId, credit: v.toFixed(2), description: d }); };
    dr(s.salaryExpenseAccountId!, gross, `${memo} gross wages`); dr(s.employerTaxExpenseAccountId!, erTax, `${memo} employer taxes`); for (const [a, v] of exp) dr(a, v, `${memo} employer benefits`);
    cr(s.wagesPayableAccountId!, net, `${memo} net pay`); cr(s.taxPayableAccountId!, eeTax.plus(erTax), `${memo} payroll taxes`); for (const [a, v] of liab) cr(a, v, `${memo} deductions and benefits`);
    const ev = await this.posting.emit(companyId, { eventType: 'hcm.payroll.approved', sourceModule: 'hcm', sourceRef: run.id, date: run.pay_date, payload: { runId: run.id, gross: gross.toFixed(2), net: net.toFixed(2), _journal: { description: memo, lines } } });
    if (ev.status !== 'posted' || !ev.journal_id) throw new BadRequestException(`The payroll entry could not be posted: ${ev.error ?? ev.status}`);
    return ev.journal_id as string;
  }

  private async runOf(companyId: string, id: string) {
    const r = (await this.q(`SELECT id, run_number, status, pay_date::text AS pay_date, pay_bank_account_id FROM hcm_pay_runs WHERE id = $1 AND company_id = $2`, [id, companyId]))[0];
    if (!r) throw new NotFoundException('Pay run not found');
    return r;
  }
  private async bankAccount(companyId: string, id: string) {
    const b = (await this.q('SELECT id, gl_account_id, routing_number, ach_company_id, ach_company_name, bank_name FROM bank_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND active', [id, companyId]))[0];
    if (!b) throw new BadRequestException('Unknown bank account');
    return b;
  }
  /** Records the payment of an approved run from a bank account (Dr wages payable, Cr bank). */
  async pay(companyId: string, user: AuthUser, id: string, bankAccountId: string) {
    const run = await this.runOf(companyId, id);
    if (run.status === 'paid') throw new ConflictException('The pay run is already paid');
    if (run.status !== 'approved') throw new ConflictException('Only approved pay runs can be paid');
    const s = await this.settings(companyId); const bank = await this.bankAccount(companyId, bankAccountId);
    const net = D((await this.q('SELECT COALESCE(sum(net), 0)::text AS n FROM hcm_pay_lines WHERE run_id = $1', [id]))[0]!.n as string);
    if (net.lte(0)) throw new BadRequestException('There is no net pay to pay');
    const memo = `Payroll ${run.run_number as string} payment`;
    const ev = await this.posting.emit(companyId, { eventType: 'hcm.payroll.paid', sourceModule: 'hcm', sourceRef: id, date: run.pay_date as string, payload: { runId: id, amount: net.toFixed(2), bankAccountId, _journal: { description: memo, lines: [{ accountId: s.wagesPayableAccountId, debit: net.toFixed(2), description: memo }, { accountId: bank.gl_account_id, credit: net.toFixed(2), description: memo }] } } });
    if (ev.status !== 'posted' || !ev.journal_id) throw new BadRequestException(`The payment entry could not be posted: ${ev.error ?? ev.status}`);
    await this.q(`UPDATE hcm_pay_runs SET status = 'paid', paid_at = now(), payment_journal_id = $2, pay_bank_account_id = $3, version = version + 1, updated_at = now() WHERE id = $1`, [id, ev.journal_id, bankAccountId]);
    await this.audit.record({ entity: 'hcm_pay_run', entityId: id, action: 'pay', after: { amount: net.toFixed(2), bankAccountId }, companyId, actor: this.who(user) });
    return { id, status: 'paid', amount: net.toFixed(2), journalId: ev.journal_id };
  }
  /** NACHA direct-deposit file (PPD credits) for the run. Account numbers are decrypted only here (audited). Employees without direct deposit are listed to be paid by check. */
  async ach(companyId: string, user: AuthUser, id: string, bankAccountId?: string) {
    const run = await this.runOf(companyId, id);
    if (!['approved', 'paid'].includes(run.status as string)) throw new ConflictException('Approve the pay run before generating the ACH file');
    const bankId = bankAccountId ?? (run.pay_bank_account_id as string | null);
    if (!bankId) throw new BadRequestException('Choose the bank account that originates the payments');
    const bank = await this.bankAccount(companyId, bankId);
    if (!bank.routing_number || !bank.ach_company_id) throw new BadRequestException('The bank account needs a routing number and an ACH company id');
    const company = (await this.q('SELECT name FROM org_companies WHERE id = $1', [companyId]))[0]!;
    const rows = await this.q(`SELECT (e.first_name || ' ' || e.last_name) AS name, e.employee_number, l.net::text AS net, b.routing_number, b.account_enc, b.account_type FROM hcm_pay_lines l JOIN hcm_employees e ON e.id = l.employee_id
      LEFT JOIN hcm_employee_bank b ON b.employee_id = l.employee_id AND b.company_id = l.company_id WHERE l.run_id = $1 AND l.net > 0 ORDER BY e.last_name, e.first_name`, [id]);
    const entries = []; const byCheck: string[] = [];
    for (const r of rows) {
      if (!r.routing_number) { byCheck.push(r.name as string); continue; }
      entries.push({ transactionCode: (r.account_type === 'savings' ? '32' : '22') as '22' | '32', rdfiRouting: r.routing_number as string, accountNumber: decryptSecret(r.account_enc as string), amountCents: D(r.net as string).times(100).toNumber(), individualId: String(r.employee_number).slice(-15), individualName: r.name as string });
    }
    if (!entries.length) throw new ConflictException('No employee in the run has direct deposit');
    let out;
    try {
      out = buildNacha({ immediateDestination: bank.routing_number as string, immediateOrigin: bank.ach_company_id as string, destinationName: bank.bank_name as string, originName: (bank.ach_company_name as string | null) ?? (company.name as string), createdAt: new Date(), referenceCode: run.run_number as string,
        batches: [{ companyName: (bank.ach_company_name as string | null) ?? (company.name as string), companyId: bank.ach_company_id as string, secCode: 'PPD', entryDescription: 'PAYROLL', effectiveDate: run.pay_date as string, odfiRouting: bank.routing_number as string, entries }] });
    } catch (e) { throw new BadRequestException((e as Error).message); }
    await this.audit.record({ entity: 'hcm_pay_run', entityId: id, action: 'ach_file', after: { entries: out.entryCount, total: out.totalCredit / 100, byCheck: byCheck.length }, companyId, actor: this.who(user) });
    return { filename: `${run.run_number as string}.ach`, ...out, paidByCheck: byCheck };
  }
}
