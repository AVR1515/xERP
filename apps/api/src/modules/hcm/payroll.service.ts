import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { AttendanceService } from './attendance.service';
import { maskSsn } from './hcm-rules';
import { computeDeductions, type DeductionDef, limitPostTax, sumAmount } from './deduction-rules';
import { PayrollAccountingService } from './payroll-accounting.service';
import { calcPayroll, defaultTaxConfig, type Frequency, PERIODS, r2, sumTaxes, type TaxConfig, type TaxProfile } from './payroll-rules';

type Row = Record<string, unknown>;
export interface RunInput { frequency: Frequency; periodStart: string; periodEnd: string; payDate: string; employeeIds?: string[] }
export interface ProfileInput { filingStatus?: TaxProfile['filingStatus']; multipleJobs?: boolean; dependentsCredit?: string; otherIncome?: string; deductions?: string; extraWithholding?: string; exempt?: boolean; stateExtra?: string; prExemption?: string; chauffeur?: boolean; version?: number }
const D = (v: Decimal.Value) => new Decimal(v);
const PROFILE_DEFAULT: TaxProfile = { filingStatus: 'single', multipleJobs: false, dependentsCredit: '0', otherIncome: '0', deductions: '0', extraWithholding: '0', exempt: false, stateExtra: '0', prExemption: '0', chauffeur: false };
const regionOf = (state: string | null, country: string | null) => ((state ?? '').trim().toUpperCase() === 'PR' || country === 'PR' ? 'PR' : 'US') as 'US' | 'PR';

@Injectable()
export class PayrollService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly attendance: AttendanceService, private readonly acct: PayrollAccountingService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }

  // ---- tax configuration ----------------------------------------------------------------------------------
  async config(companyId: string, year: number): Promise<{ config: TaxConfig; version: number }> {
    const r = (await this.q('SELECT config, version FROM hcm_tax_years WHERE company_id = $1 AND tax_year = $2', [companyId, year]))[0];
    if (r) return { config: r.config as TaxConfig, version: r.version as number };
    const config = defaultTaxConfig(year);
    await this.q('INSERT INTO hcm_tax_years (id, company_id, tax_year, config) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [uuidv7(), companyId, year, config]);
    return this.config(companyId, year);
  }
  async updateConfig(companyId: string, user: AuthUser, year: number, patch: Partial<TaxConfig> & { version: number }) {
    const cur = await this.config(companyId, year);
    if (cur.version !== patch.version) throw new ConflictException('The tax configuration changed; reload and retry');
    const { version: _v, ...rest } = patch; void _v;
    const next = { ...cur.config, ...rest, taxYear: year } as TaxConfig;
    await this.q('UPDATE hcm_tax_years SET config = $3, version = version + 1, updated_at = now() WHERE company_id = $1 AND tax_year = $2', [companyId, year, next]);
    await this.audit.record({ entity: 'hcm_tax_config', entityId: `${companyId}:${year}`, action: 'update', after: { keys: Object.keys(rest), verified: next.verified }, companyId, actor: this.who(user) });
    return this.config(companyId, year);
  }

  // ---- employee tax profile (W-4 / Hacienda) --------------------------------------------------------------
  async profile(companyId: string, employeeId: string) {
    const e = (await this.q('SELECT id FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [employeeId, companyId]))[0];
    if (!e) throw new NotFoundException('Employee not found');
    const r = (await this.q('SELECT filing_status, multiple_jobs, dependents_credit, other_income, deductions, extra_withholding, exempt, state_extra, pr_exemption, chauffeur, version FROM hcm_tax_profiles WHERE company_id = $1 AND employee_id = $2', [companyId, employeeId]))[0];
    return r ?? { ...{ filing_status: 'single', multiple_jobs: false, dependents_credit: '0.00', other_income: '0.00', deductions: '0.00', extra_withholding: '0.00', exempt: false, state_extra: '0.00', pr_exemption: '0.00', chauffeur: false }, version: 0 };
  }
  async saveProfile(companyId: string, user: AuthUser, employeeId: string, i: ProfileInput) {
    const cur = await this.profile(companyId, employeeId);
    if (cur.version !== (i.version ?? 0)) throw new ConflictException('The tax profile changed; reload and retry');
    const m = { ...PROFILE_DEFAULT, ...this.toProfile(cur), ...Object.fromEntries(Object.entries(i).filter(([k, v]) => k !== 'version' && v !== undefined)) } as TaxProfile;
    await this.q(`INSERT INTO hcm_tax_profiles (id, company_id, employee_id, filing_status, multiple_jobs, dependents_credit, other_income, deductions, extra_withholding, exempt, state_extra, pr_exemption, chauffeur)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      ON CONFLICT (company_id, employee_id) DO UPDATE SET filing_status=$4, multiple_jobs=$5, dependents_credit=$6, other_income=$7, deductions=$8, extra_withholding=$9, exempt=$10, state_extra=$11, pr_exemption=$12, chauffeur=$13, version = hcm_tax_profiles.version + 1, updated_at = now()`,
    [uuidv7(), companyId, employeeId, m.filingStatus, m.multipleJobs, m.dependentsCredit, m.otherIncome, m.deductions, m.extraWithholding, m.exempt, m.stateExtra, m.prExemption, m.chauffeur]);
    await this.audit.record({ entity: 'hcm_tax_profile', entityId: employeeId, action: 'update', after: { filingStatus: m.filingStatus, exempt: m.exempt, extraWithholding: m.extraWithholding }, companyId, actor: this.who(user) });
    return this.profile(companyId, employeeId);
  }
  private toProfile(r: Row): TaxProfile {
    return { filingStatus: r.filing_status as TaxProfile['filingStatus'], multipleJobs: !!r.multiple_jobs, dependentsCredit: String(r.dependents_credit), otherIncome: String(r.other_income), deductions: String(r.deductions), extraWithholding: String(r.extra_withholding), exempt: !!r.exempt, stateExtra: String(r.state_extra), prExemption: String(r.pr_exemption), chauffeur: !!r.chauffeur };
  }

  // ---- pay runs ---------------------------------------------------------------------------------------------
  runs(companyId: string) {
    return this.q(`SELECT r.id, r.run_number, r.frequency, r.period_start::text AS period_start, r.period_end::text AS period_end, r.pay_date::text AS pay_date, r.status, r.version,
      (SELECT count(*)::int FROM hcm_pay_lines l WHERE l.run_id = r.id) AS employees,
      COALESCE((SELECT sum(gross) FROM hcm_pay_lines l WHERE l.run_id = r.id), 0)::text AS gross, COALESCE((SELECT sum(net) FROM hcm_pay_lines l WHERE l.run_id = r.id), 0)::text AS net
      FROM hcm_pay_runs r WHERE r.company_id = $1 ORDER BY r.pay_date DESC, r.created_at DESC LIMIT 200`, [companyId]);
  }
  async getRun(companyId: string, id: string) {
    const run = (await this.q(`SELECT id, run_number, frequency, period_start::text AS period_start, period_end::text AS period_end, pay_date::text AS pay_date, status, version, journal_id, payment_journal_id, paid_at FROM hcm_pay_runs WHERE id = $1 AND company_id = $2`, [id, companyId]))[0];
    if (!run) throw new NotFoundException('Pay run not found');
    const lines = await this.q(`SELECT l.id, l.employee_id, (e.first_name || ' ' || e.last_name) AS employee_name, e.employee_number, l.region, l.state, l.regular_hours::text AS regular_hours, l.overtime_hours::text AS overtime_hours,
      l.other_earnings::text AS other_earnings, l.gross::text AS gross, l.ytd_gross::text AS ytd_gross, l.taxable_wages::text AS taxable_wages, l.fica_wages::text AS fica_wages, l.deductions_total::text AS deductions_total, l.employee_taxes, l.employer_taxes, l.net::text AS net, l.warnings, l.version
      FROM hcm_pay_lines l JOIN hcm_employees e ON e.id = l.employee_id WHERE l.run_id = $1 ORDER BY e.last_name, e.first_name`, [id]);
    const ded = await this.q(`SELECT line_id, deduction_type_id, code, name, tax_treatment, amount::text AS amount, employer_amount::text AS employer_amount FROM hcm_pay_line_deductions WHERE run_id = $1 ORDER BY code`, [id]);
    for (const l of lines) l.deductions = ded.filter((d) => d.line_id === l.id);
    const tot = (f: (l: Row) => Decimal) => lines.reduce((a, l) => a.plus(f(l)), D(0)).toFixed(2);
    const totals = { gross: tot((l) => D(l.gross as string)), net: tot((l) => D(l.net as string)), employeeTaxes: tot((l) => sumTaxes(l.employee_taxes as never)), employerTaxes: tot((l) => Object.values(l.employer_taxes as Record<string, string>).reduce((a, v) => a.plus(v), D(0))), deductions: tot((l) => D(l.deductions_total as string)), employerBenefits: ded.reduce((a, d) => a.plus(d.employer_amount as string), D(0)).toFixed(2) };
    return { ...run, lines, totals };
  }
  private async ytd(companyId: string, employeeId: string, year: string, exceptRun: string | null, before: string, c: PoolClient) {
    const r = (await this.q(`SELECT COALESCE(sum(l.fica_wages), 0)::text AS g FROM hcm_pay_lines l JOIN hcm_pay_runs r ON r.id = l.run_id
      WHERE l.company_id = $1 AND l.employee_id = $2 AND r.status IN ('approved', 'paid') AND to_char(r.pay_date, 'YYYY') = $3 AND r.pay_date <= $4::date AND ($5::uuid IS NULL OR r.id <> $5)`, [companyId, employeeId, year, before, exceptRun], c))[0];
    return D(r?.g as string);
  }
  private async hours(companyId: string, user: AuthUser, employeeId: string, from: string, to: string) {
    const sheetUser = { ...user, permissions: new Set([...user.permissions, 'hcm.attendance.read']) } as AuthUser;
    const sheet = await this.attendance.timesheet(companyId, sheetUser, employeeId, from, to) as unknown as { totals: { workedMinutes: number; overtimeMinutes: number } };
    const worked = sheet.totals.workedMinutes; const ot = sheet.totals.overtimeMinutes;
    return { regular: D(worked - ot).div(60).toDecimalPlaces(2), overtime: D(ot).div(60).toDecimalPlaces(2) };
  }
  private async calcLine(companyId: string, run: Row, emp: Row, over: { regular?: string; overtime?: string; other?: string }, user: AuthUser, cfg: TaxConfig, c: PoolClient) {
    const frequency = run.frequency as Frequency; const start = run.period_start as string; const end = run.period_end as string;
    const warnings: string[] = [];
    let base: Decimal; let regH: Decimal | null = null; let otH: Decimal | null = null;
    const k = (await this.q(`SELECT pay_type, base_amount::text AS base_amount, pay_frequency FROM hcm_contracts WHERE employee_id = $1 AND start_date <= $3::date AND (end_date IS NULL OR end_date >= $2::date) ORDER BY start_date DESC LIMIT 1`, [emp.id, start, end], c))[0];
    if (!k) throw new BadRequestException(`${emp.name as string} has no contract in the period`);
    if (k.pay_frequency !== frequency) warnings.push(`Contract pay frequency is ${k.pay_frequency as string}, run is ${frequency}`);
    if (k.pay_type === 'salary') {
      base = D(k.base_amount as string).div(PERIODS[frequency]);
      const from = (emp.hire_date as string) > start ? (emp.hire_date as string) : start; const to = emp.termination_date && (emp.termination_date as string) < end ? (emp.termination_date as string) : end;
      const days = (s: string, e: string) => Math.round((Date.parse(e) - Date.parse(s)) / 86_400_000) + 1;
      if (from !== start || to !== end) { base = base.times(days(from, to)).div(days(start, end)); warnings.push('Salary prorated for a partial period'); }
    } else {
      const h = await this.hours(companyId, user, emp.id as string, start, end);
      regH = over.regular !== undefined ? D(over.regular) : h.regular; otH = over.overtime !== undefined ? D(over.overtime) : h.overtime;
      base = regH.times(k.base_amount as string).plus(otH.times(k.base_amount as string).times('1.5'));
      if (regH.plus(otH).isZero()) warnings.push('No hours recorded for the period');
    }
    const other = D(over.other ?? '0'); const gross = r2(base.plus(other));
    const year = (run.pay_date as string).slice(0, 4);
    const ytd = await this.ytd(companyId, emp.id as string, year, run.id as string, run.pay_date as string, c);
    const prof = (await this.q('SELECT filing_status, multiple_jobs, dependents_credit, other_income, deductions, extra_withholding, exempt, state_extra, pr_exemption, chauffeur FROM hcm_tax_profiles WHERE company_id = $1 AND employee_id = $2', [companyId, emp.id], c))[0];
    if (!prof) warnings.push('No tax profile (W-4); defaults to single with no adjustments');
    const region = regionOf(emp.state as string | null, emp.country as string | null);
    const defs = await this.deductionDefs(companyId, emp.id as string, start, end, year, run.id as string, c);
    const pre = computeDeductions(gross, defs);
    const preAmt = (t: string) => sumAmount(pre.items, (i) => i.taxTreatment === t);
    const ficaWages = Decimal.max(D(0), gross.minus(preAmt('pre_tax'))); const taxableWages = Decimal.max(D(0), ficaWages.minus(preAmt('pre_tax_income')));
    const res = calcPayroll({ gross, ficaWages, taxableWages, frequency, region, state: (emp.state as string | null), ytdGross: ytd, profile: prof ? this.toProfile(prof) : PROFILE_DEFAULT, cfg });
    const taxTotal = sumTaxes(res.employee); const preAll = sumAmount(pre.items, (i) => i.taxTreatment !== 'post_tax');
    const lim = limitPostTax(pre.items, gross.minus(preAll).minus(taxTotal), gross.minus(taxTotal));
    const dedTotal = sumAmount(lim.items); const net = r2(gross.minus(taxTotal).minus(dedTotal));
    return { region, gross, ytd, ficaWages, taxableWages, regH, otH, other, taxes: res.employee, employer: res.employer, items: lim.items, dedTotal, net, warnings: [...warnings, ...pre.warnings, ...lim.warnings, ...res.warnings] };
  }
  private async insertLine(companyId: string, run: Row, emp: Row, over: { regular?: string; overtime?: string; other?: string }, user: AuthUser, cfg: TaxConfig, c: PoolClient) {
    const l = await this.calcLine(companyId, run, emp, over, user, cfg, c);
    const lineId = uuidv7();
    await this.q(`INSERT INTO hcm_pay_lines (id, run_id, company_id, employee_id, region, state, regular_hours, overtime_hours, other_earnings, gross, ytd_gross, employee_taxes, employer_taxes, net, warnings, taxable_wages, fica_wages, deductions_total)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`, [lineId, run.id, companyId, emp.id, l.region, emp.state, l.regH?.toFixed(2) ?? null, l.otH?.toFixed(2) ?? null, l.other.toFixed(2), l.gross.toFixed(2), l.ytd.toFixed(2), l.taxes, l.employer, l.net.toFixed(2), JSON.stringify(l.warnings), l.taxableWages.toFixed(2), l.ficaWages.toFixed(2), l.dedTotal.toFixed(2)], c);
    for (const it of l.items) if (it.amount.gt(0) || it.employerAmount.gt(0)) await this.q('INSERT INTO hcm_pay_line_deductions (id, line_id, run_id, company_id, deduction_type_id, code, name, tax_treatment, amount, employer_amount) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [uuidv7(), lineId, run.id, companyId, it.deductionTypeId, it.code, it.name, it.taxTreatment, it.amount.toFixed(2), it.employerAmount.toFixed(2)], c);
  }
  private async deductionDefs(companyId: string, employeeId: string, start: string, end: string, year: string, exceptRun: string, c: PoolClient): Promise<DeductionDef[]> {
    const rows = await this.q(`SELECT d.deduction_type_id, d.amount::text AS amount, t.code, t.name, t.kind, t.tax_treatment, t.calc_method, t.employer_match_pct::text AS employer_match_pct, t.employer_fixed::text AS employer_fixed, t.annual_limit::text AS annual_limit,
      COALESCE((SELECT sum(pd.amount) FROM hcm_pay_line_deductions pd JOIN hcm_pay_lines pl ON pl.id = pd.line_id JOIN hcm_pay_runs pr ON pr.id = pd.run_id WHERE pl.employee_id = d.employee_id AND pd.deduction_type_id = d.deduction_type_id AND pr.status IN ('approved', 'paid') AND to_char(pr.pay_date, 'YYYY') = $5 AND pr.id <> $6), 0)::text AS ytd
      FROM hcm_employee_deductions d JOIN hcm_deduction_types t ON t.id = d.deduction_type_id
      WHERE d.company_id = $1 AND d.employee_id = $2 AND d.status = 'active' AND t.status = 'active' AND d.start_date <= $4::date AND (d.end_date IS NULL OR d.end_date >= $3::date)
      ORDER BY (t.tax_treatment = 'post_tax'), (t.kind = 'garnishment'), t.code`, [companyId, employeeId, start, end, year, exceptRun], c);
    return rows.map((r) => ({ deductionTypeId: r.deduction_type_id as string, code: r.code as string, name: r.name as string, kind: r.kind as string, taxTreatment: r.tax_treatment as DeductionDef['taxTreatment'], calcMethod: r.calc_method as 'fixed' | 'percent', amount: r.amount as string, employerMatchPct: r.employer_match_pct as string, employerFixed: r.employer_fixed as string, annualLimit: r.annual_limit as string | null, ytd: r.ytd as string }));
  }
  private async runNumber(companyId: string, date: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'HCM_PAYRUN', date, c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'HCM_PAYRUN', format: 'PAY-{N:5}', reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'HCM_PAYRUN', date, c);
    }
  }
  async createRun(companyId: string, user: AuthUser, i: RunInput) {
    if (i.periodEnd < i.periodStart) throw new BadRequestException('The period end cannot be before its start');
    if (i.payDate < i.periodEnd) throw new BadRequestException('The pay date cannot be before the end of the period');
    const overlap = (await this.q(`SELECT run_number FROM hcm_pay_runs WHERE company_id = $1 AND frequency = $2 AND status <> 'void' AND period_start <= $4::date AND period_end >= $3::date LIMIT 1`, [companyId, i.frequency, i.periodStart, i.periodEnd]))[0];
    if (overlap) throw new ConflictException(`Pay run ${overlap.run_number as string} already covers part of this period`);
    const cfg = (await this.config(companyId, Number(i.payDate.slice(0, 4)))).config;
    const emps = await this.q(`SELECT e.id, (e.first_name || ' ' || e.last_name) AS name, e.hire_date::text AS hire_date, e.termination_date::text AS termination_date, e.state, e.country FROM hcm_employees e
      WHERE e.company_id = $1 AND e.deleted_at IS NULL AND e.hire_date <= $3::date AND (e.termination_date IS NULL OR e.termination_date >= $2::date) AND ($4::uuid[] IS NULL OR e.id = ANY($4::uuid[]))
      AND EXISTS (SELECT 1 FROM hcm_contracts k WHERE k.employee_id = e.id AND k.pay_frequency = $5 AND k.start_date <= $3::date AND (k.end_date IS NULL OR k.end_date >= $2::date)) ORDER BY e.last_name`,
    [companyId, i.periodStart, i.periodEnd, i.employeeIds?.length ? i.employeeIds : null, i.frequency]);
    if (!emps.length) throw new BadRequestException('No employees are paid with that frequency in the period');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const id = uuidv7(); const number = await this.runNumber(companyId, i.payDate, c);
      await this.q('INSERT INTO hcm_pay_runs (id, company_id, run_number, frequency, period_start, period_end, pay_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, number, i.frequency, i.periodStart, i.periodEnd, i.payDate, user.id], c);
      const run = { id, frequency: i.frequency, period_start: i.periodStart, period_end: i.periodEnd, pay_date: i.payDate };
      for (const e of emps) await this.insertLine(companyId, run, e, {}, user, cfg, c);
      await this.audit.record({ entity: 'hcm_pay_run', entityId: id, action: 'create', after: { number, employees: emps.length, period: `${i.periodStart}..${i.periodEnd}` }, companyId, actor: this.who(user) }, c);
      await c.query('COMMIT');
      return this.getRun(companyId, id);
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }
  private async draftRun(companyId: string, id: string, c?: PoolClient) {
    const run = (await this.q(`SELECT id, status, frequency, period_start::text AS period_start, period_end::text AS period_end, pay_date::text AS pay_date, version FROM hcm_pay_runs WHERE id = $1 AND company_id = $2 ${c ? 'FOR UPDATE' : ''}`, [id, companyId], c))[0];
    if (!run) throw new NotFoundException('Pay run not found');
    if (run.status !== 'draft') throw new ConflictException('Only draft pay runs can change');
    return run;
  }
  async adjustLine(companyId: string, user: AuthUser, runId: string, lineId: string, over: { regularHours?: string; overtimeHours?: string; otherEarnings?: string }) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const run = await this.draftRun(companyId, runId, c);
      const cur = (await this.q('SELECT employee_id, regular_hours::text AS regular_hours, overtime_hours::text AS overtime_hours, other_earnings::text AS other_earnings FROM hcm_pay_lines WHERE id = $1 AND run_id = $2', [lineId, runId], c))[0];
      if (!cur) throw new NotFoundException('Pay line not found');
      const emp = (await this.q(`SELECT e.id, (e.first_name || ' ' || e.last_name) AS name, e.hire_date::text AS hire_date, e.termination_date::text AS termination_date, e.state, e.country FROM hcm_employees e WHERE e.id = $1`, [cur.employee_id], c))[0]!;
      const cfg = (await this.config(companyId, Number((run.pay_date as string).slice(0, 4)))).config;
      await this.q('DELETE FROM hcm_pay_line_deductions WHERE line_id = $1', [lineId], c);
      await this.q('DELETE FROM hcm_pay_lines WHERE id = $1', [lineId], c);
      await this.insertLine(companyId, run, emp, { regular: over.regularHours ?? (cur.regular_hours as string | null) ?? undefined, overtime: over.overtimeHours ?? (cur.overtime_hours as string | null) ?? undefined, other: over.otherEarnings ?? (cur.other_earnings as string) }, user, cfg, c);
      await this.audit.record({ entity: 'hcm_pay_run', entityId: runId, action: 'adjust_line', after: { employeeId: cur.employee_id, ...over }, companyId, actor: this.who(user) }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return this.getRun(companyId, runId);
  }
  async approve(companyId: string, user: AuthUser, id: string, version: number) {
    const run = await this.draftRun(companyId, id);
    if (run.version !== version) throw new ConflictException('The pay run changed; reload and retry');
    const detail = await this.getRun(companyId, id);
    if (!detail.lines.length) throw new BadRequestException('The pay run has no lines');
    const journalId = await this.acct.postRun(companyId, detail as never);
    const r = await this.q(`UPDATE hcm_pay_runs SET status = 'approved', approved_by = $2, approved_at = now(), journal_id = $3, version = version + 1, updated_at = now() WHERE id = $1 AND status = 'draft' RETURNING id`, [id, user.id, journalId]);
    if (!r.length) throw new ConflictException('Only draft pay runs can change');
    await this.audit.record({ entity: 'hcm_pay_run', entityId: id, action: 'approve', after: { status: 'approved' }, companyId, actor: this.who(user) });
    return this.getRun(companyId, id);
  }
  async voidRun(companyId: string, user: AuthUser, id: string) {
    await this.draftRun(companyId, id);
    await this.q('DELETE FROM hcm_pay_line_deductions WHERE run_id = $1', [id]);
    await this.q('DELETE FROM hcm_pay_lines WHERE run_id = $1', [id]);
    await this.q(`UPDATE hcm_pay_runs SET status = 'void', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ entity: 'hcm_pay_run', entityId: id, action: 'void', after: { status: 'void' }, companyId, actor: this.who(user) });
    return this.getRun(companyId, id);
  }

  // ---- filings ----------------------------------------------------------------------------------------------
  private async approvedLines(companyId: string, from: string, to: string) {
    return this.q(`SELECT l.employee_id, l.region, l.state, l.gross::text AS gross, l.taxable_wages::text AS taxable_wages, l.fica_wages::text AS fica_wages, l.employee_taxes, l.employer_taxes, e.first_name, e.last_name, e.employee_number, e.ssn_last4, r.pay_date::text AS pay_date
      FROM hcm_pay_lines l JOIN hcm_pay_runs r ON r.id = l.run_id JOIN hcm_employees e ON e.id = l.employee_id
      WHERE l.company_id = $1 AND r.status IN ('approved', 'paid') AND r.pay_date BETWEEN $2::date AND $3::date ORDER BY e.last_name, e.first_name, r.pay_date`, [companyId, from, to]);
  }
  private static quarter(year: number, q: number) { const m = (q - 1) * 3 + 1; const end = new Date(Date.UTC(year, m + 2, 0)).getUTCDate(); return { from: `${year}-${String(m).padStart(2, '0')}-01`, to: `${year}-${String(m + 2).padStart(2, '0')}-${end}` }; }
  private sum(rows: Row[], pick: (r: Row) => Decimal.Value) { return rows.reduce((a, r) => a.plus(pick(r)), D(0)); }
  /** Form 941 (US) / 941-PR (Puerto Rico) quarterly summary. */
  async form941(companyId: string, year: number, quarter: number, region: 'US' | 'PR') {
    const { from, to } = PayrollService.quarter(year, quarter);
    const rows = (await this.approvedLines(companyId, from, to)).filter((r) => r.region === region);
    const et = (r: Row, k: string) => D((r.employee_taxes as Record<string, string>)[k]!); const er = (r: Row, k: string) => D((r.employer_taxes as Record<string, string>)[k]!);
    const wages = this.sum(rows, (r) => r.taxable_wages as string); const ficaW = this.sum(rows, (r) => r.fica_wages as string);
    const ssTax = this.sum(rows, (r) => et(r, 'ss').plus(er(r, 'ss'))); const mTax = this.sum(rows, (r) => et(r, 'medicare').plus(er(r, 'medicare')).plus(et(r, 'medicareAdd')));
    const withheld = this.sum(rows, (r) => et(r, region === 'US' ? 'fed' : 'prIncome'));
    return { form: region === 'US' ? '941' : '941-PR', year, quarter, from, to, employees: new Set(rows.map((r) => r.employee_id)).size, wages: wages.toFixed(2), socialSecurityWages: ficaW.toFixed(2), incomeTaxWithheld: withheld.toFixed(2), socialSecurityTax: ssTax.toFixed(2), medicareTax: mTax.toFixed(2), totalTaxes: withheld.plus(ssTax).plus(mTax).toFixed(2), futa: this.sum(rows, (r) => er(r, 'futa')).toFixed(2) };
  }
  /** Annual employee wage statements: W-2 (US) and W-2PR / 499R-2 (Puerto Rico). SSN is always masked. */
  async annualStatements(companyId: string, year: number) {
    const rows = await this.approvedLines(companyId, `${year}-01-01`, `${year}-12-31`);
    const by = new Map<string, Row[]>(); for (const r of rows) by.set(r.employee_id as string, [...(by.get(r.employee_id as string) ?? []), r]);
    const et = (r: Row, k: string) => D((r.employee_taxes as Record<string, string>)[k]!);
    return [...by.values()].map((rs) => {
      const f = rs[0]!; const wages = this.sum(rs, (r) => r.taxable_wages as string); const ficaW = this.sum(rs, (r) => r.fica_wages as string); const pr = f.region === 'PR';
      return {
        employeeId: f.employee_id, employeeNumber: f.employee_number, name: `${f.first_name as string} ${f.last_name as string}`, ssn: maskSsn(f.ssn_last4 as string | null), form: pr ? 'W-2PR' : 'W-2', region: f.region, state: f.state,
        wages: wages.toFixed(2), incomeTaxWithheld: this.sum(rs, (r) => et(r, pr ? 'prIncome' : 'fed')).toFixed(2), stateTaxWithheld: this.sum(rs, (r) => et(r, 'state')).toFixed(2),
        socialSecurityWages: wages.toFixed(2), socialSecurityTax: this.sum(rs, (r) => et(r, 'ss')).toFixed(2), medicareWages: ficaW.toFixed(2), medicareTax: this.sum(rs, (r) => et(r, 'medicare').plus(et(r, 'medicareAdd'))).toFixed(2), sinot: this.sum(rs, (r) => et(r, 'sinot')).toFixed(2),
      };
    });
  }
  /** Puerto Rico quarterly return data (planilla trimestral) per employee and totals of employer contributions. */
  async prQuarterly(companyId: string, year: number, quarter: number) {
    const { from, to } = PayrollService.quarter(year, quarter);
    const rows = (await this.approvedLines(companyId, from, to)).filter((r) => r.region === 'PR');
    const et = (r: Row, k: string) => D((r.employee_taxes as Record<string, string>)[k]!); const er = (r: Row, k: string) => D((r.employer_taxes as Record<string, string>)[k]!);
    const by = new Map<string, Row[]>(); for (const r of rows) by.set(r.employee_id as string, [...(by.get(r.employee_id as string) ?? []), r]);
    const employees = [...by.values()].map((rs) => ({ employeeNumber: rs[0]!.employee_number, name: `${rs[0]!.first_name as string} ${rs[0]!.last_name as string}`, ssn: maskSsn(rs[0]!.ssn_last4 as string | null), wages: this.sum(rs, (r) => r.taxable_wages as string).toFixed(2), hacienda: this.sum(rs, (r) => et(r, 'prIncome')).toFixed(2), sinotEmployee: this.sum(rs, (r) => et(r, 'sinot')).toFixed(2) }));
    const total = (k: string) => this.sum(rows, (r) => er(r, k)).toFixed(2);
    return { year, quarter, from, to, employees, employer: { sinot: total('sinot'), choferil: total('choferil'), fondo: total('fondo'), unemployment: total('suta') }, totals: { wages: this.sum(rows, (r) => r.taxable_wages as string).toFixed(2), hacienda: this.sum(rows, (r) => et(r, 'prIncome')).toFixed(2) } };
  }
}
