import type { INestApplication } from '@nestjs/common';
import Decimal from 'decimal.js';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { computeDeductions, type DeductionDef, limitPostTax } from './deduction-rules';
import { bracketTax, calcPayroll, defaultTaxConfig, federalWithholding, prWithholding, type TaxProfile, underBase } from './payroll-rules';

const cfg = defaultTaxConfig(2026);
const prof: TaxProfile = { filingStatus: 'single', multipleJobs: false, dependentsCredit: '0', otherIncome: '0', deductions: '0', extraWithholding: '0', exempt: false, stateExtra: '0', prExemption: '0', chauffeur: false };
interface PLine { deductions: { code: string; amount: string; employer_amount: string }[]; deductions_total: string; id: string; region: string; gross: string; net: string; ytd_gross: string; regular_hours: string; overtime_hours: string; warnings: string[]; employee_taxes: Record<string, string>; employer_taxes: Record<string, string> }
const D = (v: string | number) => new Decimal(v);

describe('payroll rules', () => {
  it('applies progressive brackets', () => {
    expect(bracketTax(D(0), cfg.fed.brackets.single).toString()).toBe('0');
    expect(bracketTax(D(51500), cfg.fed.brackets.single).toString()).toBe('6042'); // 1,240 + 4,560 + 242
    expect(bracketTax(D(700000), cfg.fed.brackets.single).toFixed(2)).toBe(D(1240).plus(4560).plus(D(105700 - 50400).times('0.22')).plus(D(201775 - 105700).times('0.24')).plus(D(256225 - 201775).times('0.32')).plus(D(640600 - 256225).times('0.35')).plus(D(700000 - 640600).times('0.37')).toFixed(2));
  });
  it('withholds federal income tax with the W-4 adjustments', () => {
    expect(federalWithholding(D(2600), 'biweekly', prof, cfg).toString()).toBe('232.38'); // (67,600 - 16,100) taxed = 6,042 / 26
    expect(federalWithholding(D(2600), 'biweekly', { ...prof, extraWithholding: '10' }, cfg).toString()).toBe('242.38');
    expect(federalWithholding(D(2600), 'biweekly', { ...prof, exempt: true }, cfg).toString()).toBe('0');
    expect(federalWithholding(D(2600), 'biweekly', { ...prof, dependentsCredit: '2000' }, cfg).toString()).toBe('155.46'); // (6,042-2,000)/26
    expect(federalWithholding(D(500), 'biweekly', prof, cfg).toString()).toBe('0'); // below the standard deduction
    expect(federalWithholding(D(2600), 'biweekly', { ...prof, filingStatus: 'married_joint' }, cfg).lt('232.38')).toBe(true);
  });
  it('caps Social Security at the wage base and adds Medicare surtax over $200k', () => {
    expect(underBase(D(2600), D(183000), '184500').toString()).toBe('1500'); expect(underBase(D(2600), D(190000), '184500').toString()).toBe('0');
    const us = { gross: D(2600), frequency: 'biweekly' as const, region: 'US' as const, state: 'FL', profile: prof, cfg };
    const a = calcPayroll({ ...us, ytdGross: D(0) }); expect(a.employee.ss).toBe('161.20'); expect(a.employee.medicare).toBe('37.70'); expect(a.employee.medicareAdd).toBe('0.00'); expect(a.employee.state).toBe('0.00');
    expect(calcPayroll({ ...us, ytdGross: D(183000) }).employee.ss).toBe('93.00');
    expect(calcPayroll({ ...us, ytdGross: D(199000) }).employee.medicareAdd).toBe('14.40');
    expect(calcPayroll({ ...us, gross: D(1000), ytdGross: D(6900) }).employer.futa).toBe('0.60');
    expect(calcPayroll({ ...us, gross: D(1000), ytdGross: D(7000) }).employer.futa).toBe('0.00');
  });
  it('warns when state or unemployment rates are not configured', () => {
    const r = calcPayroll({ gross: D(2600), frequency: 'biweekly', region: 'US', state: 'CA', ytdGross: D(0), profile: prof, cfg });
    expect(r.warnings.join('|')).toMatch(/state withholding rate configured for CA/); expect(r.warnings.join('|')).toMatch(/SUTA/);
    const ok = calcPayroll({ gross: D(1000), frequency: 'weekly', region: 'US', state: 'CA', ytdGross: D(0), profile: prof, cfg: { ...cfg, stateWithholding: { CA: '0.05' }, suta: { CA: { rate: '0.034', wageBase: '7000' } } } });
    expect(ok.employee.state).toBe('50.00'); expect(ok.employer.suta).toBe('34.00'); expect(ok.warnings).toEqual([]);
  });
  it('computes Puerto Rico withholding, SINOT and chauffeur insurance', () => {
    expect(prWithholding(D(2000), 'biweekly', prof, cfg).toString()).toBe('232.88'); // 6,055 / 26
    expect(prWithholding(D(2000), 'biweekly', { ...prof, prExemption: '3500' }, cfg).toString()).toBe('199.23'); // 5,180 / 26 on 48,500
    const r = calcPayroll({ gross: D(2000), frequency: 'biweekly', region: 'PR', state: 'PR', ytdGross: D(8000), profile: { ...prof, chauffeur: true }, cfg });
    expect(r.employee.fed).toBe('0.00'); expect(r.employee.sinot).toBe('5.00'); expect(r.employer.sinot).toBe('5.00'); expect(r.employer.choferil).toBe('5.00'); expect(r.employer.futa).toBe('0.00');
    expect(r.warnings.join('|')).toMatch(/Fondo/);
  });
});

describe('deduction rules', () => {
  const def = (o: Partial<DeductionDef>): DeductionDef => ({ deductionTypeId: 'x', code: 'X', name: 'X', kind: 'benefit', taxTreatment: 'pre_tax', calcMethod: 'fixed', amount: '0', employerMatchPct: '0', employerFixed: '0', annualLimit: null, ytd: '0', ...o });
  it('computes fixed and percent deductions with employer contributions', () => {
    const r = computeDeductions(D(3000), [def({ code: 'H', amount: '200', employerFixed: '100' }), def({ code: 'K', kind: 'retirement', taxTreatment: 'pre_tax_income', calcMethod: 'percent', amount: '5', employerMatchPct: '50' })]);
    expect(r.items.map((i) => [i.code, i.amount.toFixed(2), i.employerAmount.toFixed(2)])).toEqual([['H', '200.00', '100.00'], ['K', '150.00', '75.00']]); expect(r.warnings).toEqual([]);
  });
  it('honors annual limits and never takes more than gross pay before tax', () => {
    const r = computeDeductions(D(1000), [def({ code: 'K', calcMethod: 'percent', amount: '10', annualLimit: '5000', ytd: '4950' }), def({ code: 'Z', amount: '2000' })]);
    expect(r.items[0]!.amount.toFixed(2)).toBe('50.00'); expect(r.items[1]!.amount.toFixed(2)).toBe('950.00'); expect(r.warnings.length).toBe(2);
  });
  it('caps garnishments at 25% of disposable pay and keeps net pay non-negative', () => {
    const items = computeDeductions(D(2000), [def({ code: 'G', kind: 'garnishment', taxTreatment: 'post_tax', amount: '1000' }), def({ code: 'L', kind: 'other', taxTreatment: 'post_tax', amount: '2000' })]).items;
    const r = limitPostTax(items, D('1604.12'), D('1604.12'));
    expect(r.items[0]!.amount.toFixed(2)).toBe('401.03'); expect(r.items[1]!.amount.toFixed(2)).toBe('1203.09'); expect(r.warnings).toHaveLength(2);
  });
  it('separates FICA wages from income-tax wages', () => {
    const base = { gross: D(3000), frequency: 'biweekly' as const, region: 'US' as const, state: 'FL', ytdGross: D(0), profile: prof, cfg };
    const r = calcPayroll({ ...base, ficaWages: D(2800), taxableWages: D(2650) });
    expect(r.employee).toMatchObject({ fed: '243.38', ss: '173.60', medicare: '40.60' });
  });
});

describe('payroll API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, c1: string, c2: string, usId: string, prId: string, hrId: string, limited: string, bankId: string;
  const acct: Record<string, string> = {}; const types: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const line = (run: { lines: { employee_id: string }[] }, id: string) => run.lines.find((l) => l.employee_id === id) as unknown as PLine;

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'PA', name: 'Pay A' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'PB', name: 'Pay B' }).expect(201)).body.id;
    await ctx.pool.query(`UPDATE org_companies SET timezone = 'UTC'`);
    await api('post', 'gl/accounts/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    for (const [code, name, type] of [['6901', 'Salaries', 'expense'], ['6902', 'Employer payroll taxes', 'expense'], ['6903', 'Benefits', 'expense'], ['2901', 'Wages payable', 'liability'], ['2902', 'Payroll taxes payable', 'liability'], ['2903', 'Benefit and garnishment payable', 'liability']] as const)
      acct[code] = (await api('post', 'gl/accounts', { code, name, type }).expect(201)).body.id;
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    bankId = (await api('post', 'ap/bank-accounts', { code: 'PAY', name: 'Payroll', bankName: 'Chase', glAccountId: acct['1110'], routingNumber: '021000021', accountNumber: '555000111222', achCompanyId: '1123456789', achCompanyName: 'PAY A' }).expect(201)).body.id;
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'pay_none', name: 'x' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['hcm.employees.read'] }).expect(200);
    const u = (await http().post('/api/v1/iam/users').set(h).send({ email: 'lim@x.local', fullName: 'Lim', password: 'Pay-Pass-123456' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/users/${u}/roles`).set(h).send({ roleIds: [role] }).expect(200);
    limited = (await http().post('/api/v1/auth/login').send({ email: 'lim@x.local', password: 'Pay-Pass-123456' }).expect(201)).body.accessToken;
    const hire = (firstName: string, state: string, payType: 'salary' | 'hourly', amount: string, extra: object = {}) => api('post', 'hcm/employees', { firstName, lastName: 'Pay', hireDate: '2026-01-05', state, ...extra, contract: { payType, baseAmount: amount, payFrequency: 'biweekly', startDate: '2026-01-05', flsaExempt: payType === 'salary' } }).expect(201).then((r) => r.body.id as string);
    usId = await hire('Una', 'FL', 'salary', '78000'); prId = await hire('Pia', 'PR', 'salary', '52000'); hrId = await hire('Hank', 'FL', 'hourly', '20');
    for (const d of ['01', '02', '03', '04', '05']) await api('post', 'hcm/attendance/entries', { employeeId: hrId, clockIn: `2026-06-${d}T08:00:00Z`, clockOut: `2026-06-${d}T18:00:00Z`, breakMinutes: 0, note: 'x' }).expect(201);
  });
  afterAll(async () => { await ctx.close(); });

  let run1: { id: string; version: number; lines: { employee_id: string; id: string }[] };
  it('requires payroll permissions and starts with an unverified tax configuration', async () => {
    await api('get', 'hcm/payroll/runs', undefined, limited).expect(403);
    const c = (await api('get', 'hcm/payroll/config?year=2026').expect(200)).body; expect(c.config.verified).toBe(false); expect(c.config.fica.ssWageBase).toBe('184500'); expect(c.version).toBe(1);
  });
  it('calculates a run for US and Puerto Rico employees, hourly with overtime', async () => {
    run1 = (await api('post', 'hcm/payroll/runs', { frequency: 'biweekly', periodStart: '2026-06-01', periodEnd: '2026-06-14', payDate: '2026-06-19' }).expect(201)).body;
    expect(run1.lines).toHaveLength(3);
    const us = line(run1, usId); expect(us.gross).toBe('3000.00'); expect(us.employee_taxes).toMatchObject({ fed: '320.38', ss: '186.00', medicare: '43.50', state: '0.00' }); expect(us.net).toBe('2450.12');
    expect(us.warnings.join('|')).toMatch(/SUTA/); expect(us.warnings.join('|')).toMatch(/tax profile/);
    const pr = line(run1, prId); expect(pr.region).toBe('PR'); expect(pr.gross).toBe('2000.00'); expect(pr.employee_taxes).toMatchObject({ fed: '0.00', prIncome: '232.88', sinot: '10.00', ss: '124.00' });
    const hr = line(run1, hrId); expect(hr.regular_hours).toBe('40.00'); expect(hr.overtime_hours).toBe('10.00'); expect(hr.gross).toBe('1100.00');
    expect(run1.lines.length).toBe(3);
  });
  it('rejects overlapping runs, adjusts draft lines and honors tax profiles', async () => {
    await api('post', 'hcm/payroll/runs', { frequency: 'biweekly', periodStart: '2026-06-10', periodEnd: '2026-06-20', payDate: '2026-06-25' }).expect(409);
    await api('post', 'hcm/payroll/runs', { frequency: 'biweekly', periodStart: '2026-06-01', periodEnd: '2026-06-14', payDate: '2026-06-10' }).expect(400);
    const r = (await api('put', `hcm/payroll/runs/${run1.id}/lines/${line(run1, hrId).id}`, { otherEarnings: '100' }).expect(200)).body;
    expect(line(r, hrId).gross).toBe('1200.00'); expect(line(r, hrId).employee_taxes.ss).toBe('74.40'); expect(r.lines).toHaveLength(3);
    const p = (await api('put', `hcm/payroll/employees/${usId}/profile`, { version: 0, extraWithholding: '10', filingStatus: 'single' }).expect(200)).body; expect(p.version).toBe(1);
    await api('put', `hcm/payroll/employees/${usId}/profile`, { version: 0, exempt: true }).expect(409);
    await api('put', `hcm/payroll/employees/${usId}/profile`, { version: 1, extraWithholding: '0' }).expect(200);
  });
  it('approves a run, freezes it and feeds year-to-date wages', async () => {
    const cur = (await api('get', `hcm/payroll/runs/${run1.id}`).expect(200)).body;
    await api('post', `hcm/payroll/runs/${run1.id}/approve`, { version: cur.version + 5 }).expect(409);
    expect((await api('post', `hcm/payroll/runs/${run1.id}/approve`, { version: cur.version }).expect(400)).body.error.message).toMatch(/Configure the payroll accounts/);
    await api('put', 'hcm/payroll/settings', { salaryExpenseAccountId: acct['2901'] }).expect(400); // must be an expense account
    await api('put', 'hcm/payroll/settings', { salaryExpenseAccountId: acct['6901'], employerTaxExpenseAccountId: acct['6902'], benefitExpenseAccountId: acct['6903'], wagesPayableAccountId: acct['2901'], taxPayableAccountId: acct['2902'] }).expect(200);
    const ok = (await api('post', `hcm/payroll/runs/${run1.id}/approve`, { version: cur.version }).expect(201)).body; expect(ok.status).toBe('approved');
    await api('put', `hcm/payroll/runs/${run1.id}/lines/${line(ok, usId).id}`, { otherEarnings: '5' }).expect(409);
    await api('post', `hcm/payroll/runs/${run1.id}/void`).expect(409);
    await expect(ctx.pool.query(`UPDATE hcm_pay_lines SET gross = 1 WHERE run_id = $1`, [run1.id])).rejects.toThrow(/approved run/);
    const cfg0 = (await api('get', 'hcm/payroll/config?year=2026').expect(200)).body;
    await api('put', 'hcm/payroll/config?year=2026', { suta: { FL: { rate: '0.027', wageBase: '7000' } }, version: cfg0.version }).expect(200);
    await api('put', 'hcm/payroll/config?year=2026', { suta: {}, version: cfg0.version }).expect(409);
    const r2 = (await api('post', 'hcm/payroll/runs', { frequency: 'biweekly', periodStart: '2026-06-15', periodEnd: '2026-06-28', payDate: '2026-07-03' }).expect(201)).body;
    const us = line(r2, usId); expect(us.ytd_gross).toBe('3000.00'); expect(us.employer_taxes.suta).toBe('81.00');
    expect(line(r2, hrId).warnings.join('|')).toMatch(/No hours/);
    const v = (await api('post', `hcm/payroll/runs/${r2.id}/void`).expect(201)).body; expect(v.status).toBe('void'); expect(v.lines).toHaveLength(0);
    await api('post', 'hcm/payroll/runs', { frequency: 'biweekly', periodStart: '2026-06-15', periodEnd: '2026-06-28', payDate: '2026-07-03' }).expect(201); // a voided run frees its period
  });
  it('produces 941, 941-PR, W-2/W-2PR and the Puerto Rico quarterly data', async () => {
    const f = (await api('get', 'hcm/payroll/reports/941?year=2026&quarter=2').expect(200)).body;
    expect(f).toMatchObject({ form: '941', wages: '4200.00', incomeTaxWithheld: '380.53', socialSecurityTax: '520.80', medicareTax: '121.80', employees: 2 });
    const pr = (await api('get', 'hcm/payroll/reports/941?year=2026&quarter=2&region=PR').expect(200)).body; expect(pr).toMatchObject({ form: '941-PR', wages: '2000.00', incomeTaxWithheld: '232.88' });
    const w2 = (await api('get', 'hcm/payroll/reports/annual?year=2026').expect(200)).body; expect(w2).toHaveLength(3); expect(w2.filter((x: { form: string }) => x.form === 'W-2PR')).toHaveLength(1);
    const q = (await api('get', 'hcm/payroll/reports/pr-quarterly?year=2026&quarter=2').expect(200)).body; expect(q.employees).toHaveLength(1); expect(q.employer.sinot).toBe('10.00'); expect(q.totals.hacienda).toBe('232.88');
    expect((await api('get', 'hcm/payroll/reports/941?year=2026&quarter=1').expect(200)).body.wages).toBe('0.00');
  });
  let run3: { id: string; version: number; lines: { employee_id: string; id: string }[]; journal_id?: string };
  it('applies benefits, retirement and garnishments with their tax treatment', async () => {
    const t = async (b: object) => (await api('post', 'hcm/payroll/deduction-types', { liabilityAccountId: acct['2903'], ...b }).expect(201)).body.id as string;
    await api('post', 'hcm/payroll/deduction-types', { code: 'BAD', name: 'x', kind: 'benefit', taxTreatment: 'pre_tax', calcMethod: 'fixed', liabilityAccountId: acct['6901'] }).expect(400);
    types.health = await t({ code: 'HEALTH', name: 'Health plan', kind: 'benefit', taxTreatment: 'pre_tax', calcMethod: 'fixed', employerFixed: '100', expenseAccountId: acct['6903'] });
    types.k401 = await t({ code: 'K401', name: '401(k)', kind: 'retirement', taxTreatment: 'pre_tax_income', calcMethod: 'percent', employerMatchPct: '50', annualLimit: '23500' });
    types.garn = await t({ code: 'GARN', name: 'Wage garnishment', kind: 'garnishment', taxTreatment: 'post_tax', calcMethod: 'fixed' });
    await api('post', 'hcm/payroll/deduction-types', { code: 'health', name: 'dup', kind: 'benefit', taxTreatment: 'pre_tax', calcMethod: 'fixed', liabilityAccountId: acct['2903'] }).expect(409);
    await api('post', `hcm/payroll/employees/${usId}/deductions`, { deductionTypeId: types.health, amount: '200', startDate: '2026-01-01' }).expect(201);
    await api('post', `hcm/payroll/employees/${usId}/deductions`, { deductionTypeId: types.health, amount: '50', startDate: '2026-02-01' }).expect(409);
    await api('post', `hcm/payroll/employees/${usId}/deductions`, { deductionTypeId: types.k401, amount: '5', startDate: '2026-01-01' }).expect(201);
    await api('post', `hcm/payroll/employees/${usId}/deductions`, { deductionTypeId: types.k401, amount: '3', startDate: '2026-01-01' }).expect(409);
    await api('post', `hcm/payroll/employees/${usId}/deductions`, { deductionTypeId: types.k401, amount: '150', startDate: '2026-03-01' }).expect(400);
    await api('post', `hcm/payroll/employees/${prId}/deductions`, { deductionTypeId: types.garn, amount: '1000', startDate: '2026-01-01' }).expect(201);
    run3 = (await api('post', 'hcm/payroll/runs', { frequency: 'biweekly', periodStart: '2026-06-29', periodEnd: '2026-07-12', payDate: '2026-07-17' }).expect(201)).body;
    const run = (await api('get', `hcm/payroll/runs/${run3.id}`).expect(200)).body;
    const us = line(run, usId);
    expect(us.employee_taxes).toMatchObject({ fed: '243.38', ss: '173.60', medicare: '40.60' }); expect(us.net).toBe('2192.42'); expect(us.deductions_total).toBe('350.00');
    expect(us.deductions.map((d: { code: string; amount: string; employer_amount: string }) => [d.code, d.amount, d.employer_amount])).toEqual([['HEALTH', '200.00', '100.00'], ['K401', '150.00', '75.00']]);
    const pr = line(run, prId); expect(pr.net).toBe('1203.09'); expect(pr.deductions[0]).toMatchObject({ code: 'GARN', amount: '401.03' }); expect(pr.warnings.join('|')).toMatch(/25% of disposable/);
    expect(run.totals.employerBenefits).toBe('175.00');
  });
  it('posts the approved run to the ledger, pays it and generates the direct-deposit file', async () => {
    const run = (await api('get', `hcm/payroll/runs/${run3.id}`).expect(200)).body;
    const ok = (await api('post', `hcm/payroll/runs/${run3.id}/approve`, { version: run.version }).expect(201)).body; expect(ok.journal_id).toBeTruthy();
    const j = (await ctx.pool.query(`SELECT sum(l.debit)::text AS d, sum(l.credit)::text AS c FROM gl_journal_lines l WHERE l.journal_id = $1`, [ok.journal_id])).rows[0];
    const er = Number(ok.totals.employerTaxes) + 175; expect(Number(j.d)).toBeCloseTo(Number(ok.totals.gross) + er, 2); expect(j.d).toBe(j.c);
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM gl_events WHERE event_type = 'hcm.payroll.approved' AND source_ref = $1 AND status = 'posted'`, [run3.id])).rows[0].n).toBe(1);
    await api('post', `hcm/payroll/runs/${run3.id}/pay`, { bankAccountId: bankId }, limited).expect(403);
    await api('get', `hcm/payroll/runs/${run3.id}/ach`).expect(400); // no bank account chosen and no direct deposit yet
    await api('put', `hcm/payroll/employees/${usId}/bank`, { routingNumber: '021000022', accountNumber: '000123456789', accountType: 'checking' }).expect(400);
    const b = (await api('put', `hcm/payroll/employees/${usId}/bank`, { routingNumber: '021000021', accountNumber: '000123456789', accountType: 'checking' }).expect(200)).body; expect(b).toMatchObject({ configured: true, accountLast4: '6789' }); expect(JSON.stringify(b)).not.toContain('000123456789');
    expect((await ctx.pool.query(`SELECT account_enc FROM hcm_employee_bank`)).rows[0].account_enc).not.toContain('123456789');
    const ach = (await api('get', `hcm/payroll/runs/${run3.id}/ach?bankAccountId=${bankId}`).expect(200)).body;
    expect(ach).toMatchObject({ entryCount: 1, totalCredit: 219242, paidByCheck: ['Pia Pay'], filename: `${ok.run_number}.ach` }); expect(ach.text.split('\n')[0]).toMatch(/^101/);
    const paid = (await api('post', `hcm/payroll/runs/${run3.id}/pay`, { bankAccountId: bankId }).expect(201)).body; expect(paid).toMatchObject({ status: 'paid', amount: '3395.51' });
    await api('post', `hcm/payroll/runs/${run3.id}/pay`, { bankAccountId: bankId }).expect(409);
    await expect(ctx.pool.query(`UPDATE hcm_pay_line_deductions SET amount = 1 WHERE run_id = $1`, [run3.id])).rejects.toThrow(/approved run/);
    expect((await api('get', `hcm/payroll/runs/${run3.id}`).expect(200)).body).toMatchObject({ status: 'paid' });
    const q3 = (await api('get', 'hcm/payroll/reports/941?year=2026&quarter=3').expect(200)).body; expect(q3.wages).toBe('2650.00'); expect(q3.socialSecurityWages).toBe('2800.00');
    await api('post', `hcm/payroll/deductions/${(await api('get', `hcm/payroll/employees/${usId}/deductions`).expect(200)).body[0].id}/end`, { endDate: '2026-07-31' }).expect(201);
  });
  it('isolates companies and audits payroll changes', async () => {
    expect((await api('get', 'hcm/payroll/runs', undefined, admin, c2).expect(200)).body).toEqual([]);
    await api('get', `hcm/payroll/runs/${run1.id}`, undefined, admin, c2).expect(404);
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity = 'hcm_pay_run' AND action IN ('approve', 'void', 'create')`)).rows[0].n).toBeGreaterThanOrEqual(4);
  });
});
