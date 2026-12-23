import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { duplicateKeys, lineAmount, policyErrors } from './expense-rules';

const meals = { code: 'MEALS', receiptRequiredOver: '75', perDiemRate: null };
describe('expense rules', () => {
  it('prices per-diem lines by rate × days and ignores typed amounts', () => {
    const pd = { code: 'PD', receiptRequiredOver: '75', perDiemRate: '59.00' };
    expect(lineAmount(pd, { expenseDate: '2026-05-01', description: 'x', quantity: '3', amount: '999' }).amount.toFixed(2)).toBe('177.00');
    expect(() => lineAmount(pd, { expenseDate: '2026-05-01', description: 'x' })).toThrow(/days/);
    expect(lineAmount(meals, { expenseDate: '2026-05-01', description: 'x', amount: '12.345' }).amount.toFixed(2)).toBe('12.34'); // half-even
    expect(() => lineAmount(meals, { expenseDate: '2026-05-01', description: 'x' })).toThrow(/greater than zero/);
  });
  it('requires receipts over the limit and rejects future dates', () => {
    const a = (n: string) => ({ expenseDate: '2026-05-01', amount: lineAmount(meals, { expenseDate: '', description: '', amount: n }).amount, hasReceipt: false });
    expect(policyErrors(meals, a('75.00'), '2026-05-02')).toEqual([]); expect(policyErrors(meals, a('75.01'), '2026-05-02')[0]).toMatch(/receipt/); expect(policyErrors(meals, { ...a('10'), hasReceipt: true }, '2026-04-30')[0]).toMatch(/future/);
    expect(policyErrors({ ...meals, perDiemRate: '59' }, a('500'), '2026-05-02')).toEqual([]); // per diem needs no receipt
  });
  it('finds repeated lines inside a report', () => {
    expect(duplicateKeys([{ expenseDate: '2026-05-01', categoryId: 'a', amount: '10' }, { expenseDate: '2026-05-01', categoryId: 'a', amount: '10.00' }, { expenseDate: '2026-05-02', categoryId: 'a', amount: '10' }])).toHaveLength(1);
  });
});

describe('expenses and portal API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, eva: string, max: string, other: string, c1: string, maxId: string, bankId: string, rep: { id: string; version: number; lines: { id: string }[] };
  const acct: Record<string, string> = {}; const cat: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': c1 }).send(body);
  const past = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10); const future = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  const sumLines = async (journalId: string) => (await ctx.pool.query(`SELECT sum(debit)::text AS d, sum(credit)::text AS c FROM gl_journal_lines WHERE journal_id = $1`, [journalId])).rows[0];

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'EX', name: 'Expense Co' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    for (const [code, name, type] of [['6911', 'Travel', 'expense'], ['6912', 'Meals', 'expense'], ['2911', 'Employee reimbursements payable', 'liability'], ['6901', 'Salaries', 'expense'], ['6902', 'Employer taxes', 'expense'], ['2901', 'Wages payable', 'liability'], ['2902', 'Payroll taxes payable', 'liability']] as const) acct[code] = (await api('post', 'gl/accounts', { code, name, type }).expect(201)).body.id;
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body; for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    bankId = (await api('post', 'ap/bank-accounts', { code: 'OP', name: 'Operating', bankName: 'Chase', glAccountId: acct['1110'] }).expect(201)).body.id;
    const mkRole = async (code: string, perms: string[]) => { const r = (await http().post('/api/v1/iam/roles').set(h).send({ code, name: code }).expect(201)).body.id; await http().put(`/api/v1/iam/roles/${r}/permissions`).set(h).send({ permissions: perms }).expect(200); return r as string; };
    const mkUser = async (email: string, role: string) => { const u = (await http().post('/api/v1/iam/users').set(h).send({ email, fullName: email, password: 'Exp-Pass-123456' }).expect(201)).body.id; await http().put(`/api/v1/iam/users/${u}/roles`).set(h).send({ roleIds: [role] }).expect(200); return { id: u as string, token: (await http().post('/api/v1/auth/login').send({ email, password: 'Exp-Pass-123456' }).expect(201)).body.accessToken as string }; };
    const staff = await mkRole('staff', ['hcm.portal.self', 'hcm.expenses.submit', 'hcm.expenses.review']); const mgr = await mkRole('mgr', ['hcm.portal.self', 'hcm.expenses.submit', 'hcm.expenses.review']);
    const eu = await mkUser('eva@x.local', staff); const mu = await mkUser('max@x.local', mgr); const ou = await mkUser('other@x.local', staff); eva = eu.token; max = mu.token; other = ou.token;
    const contract = { payType: 'salary', baseAmount: '60000', payFrequency: 'biweekly', startDate: '2025-01-06', flsaExempt: true };
    maxId = (await api('post', 'hcm/employees', { firstName: 'Max', lastName: 'Boss', hireDate: '2025-01-06', userId: mu.id, state: 'FL', contract }).expect(201)).body.id;
    await api('post', 'hcm/employees', { firstName: 'Eva', lastName: 'Staff', hireDate: '2025-01-06', userId: eu.id, managerId: maxId, state: 'FL', contract }).expect(201);
    await api('post', 'hcm/employees', { firstName: 'Olga', lastName: 'Other', hireDate: '2025-01-06', userId: ou.id, state: 'FL', contract }).expect(201);
  });
  afterAll(async () => { await ctx.close(); });

  it('configures categories with per-diem rates', async () => {
    await api('post', 'hcm/expenses/categories', { code: 'BAD', name: 'x', glAccountId: acct['2911'] }).expect(400);
    for (const [code, name, a, extra] of [['TRAVEL', 'Travel', '6911', {}], ['MEALS', 'Meals', '6912', { receiptRequiredOver: '25' }], ['PERDIEM', 'Per diem', '6912', { perDiemRate: '59' }]] as const) cat[code] = (await api('post', 'hcm/expenses/categories', { code, name, glAccountId: acct[a], ...extra }).expect(201)).body.id;
    await api('post', 'hcm/expenses/categories', { code: 'travel', name: 'dup', glAccountId: acct['6911'] }).expect(409);
    await api('put', 'hcm/expenses/settings', { reimbursablePayableAccountId: acct['6911'] }, admin).expect(400);
    await api('get', 'hcm/expenses/categories', undefined, eva).expect(200); await api('post', 'hcm/expenses/categories', { code: 'X', name: 'x', glAccountId: acct['6911'] }, eva).expect(403);
  });

  it('enforces the expense policy before submission', async () => {
    const lines = [{ expenseDate: past, categoryId: cat.TRAVEL, description: 'Flight', amount: '120.00' }, { expenseDate: past, categoryId: cat.PERDIEM, description: 'Conference', quantity: '3', amount: '1' }];
    rep = (await api('post', 'hcm/expenses/reports', { title: 'Conference trip', lines }, eva).expect(201)).body;
    expect(rep.lines).toHaveLength(2); expect((await api('get', `hcm/expenses/reports/${rep.id}`, undefined, eva).expect(200)).body).toMatchObject({ total: '297.00', status: 'draft', number: 'EXP-0001' });
    expect((await api('post', `hcm/expenses/reports/${rep.id}/submit`, undefined, eva).expect(400)).body.error.message).toMatch(/receipt is required/);
    await api('put', `hcm/expenses/reports/${rep.id}`, { lines: [{ ...lines[0], expenseDate: future }], version: rep.version }, eva).expect(200);
    expect((await api('post', `hcm/expenses/reports/${rep.id}/submit`, undefined, eva).expect(400)).body.error.message).toMatch(/future/);
    const dup = (await api('post', 'hcm/expenses/reports', { title: 'Dup', lines: [{ ...lines[0], hasReceipt: true }, { ...lines[0], hasReceipt: true }] }, eva).expect(201)).body;
    expect((await api('post', `hcm/expenses/reports/${dup.id}/submit`, undefined, eva).expect(400)).body.error.message).toMatch(/repeats/);
    await api('delete', `hcm/expenses/reports/${dup.id}`, undefined, eva).expect(200);
    await api('post', 'hcm/expenses/reports', { title: 'x', lines: [{ ...lines[0], amount: '10' }], employeeId: maxId }, eva).expect(403); // not on behalf of others
    const cur = (await api('get', `hcm/expenses/reports/${rep.id}`, undefined, eva).expect(200)).body;
    const ok = (await api('put', `hcm/expenses/reports/${rep.id}`, { lines: [{ ...lines[0], hasReceipt: true, receiptRef: 'RCPT-1' }, lines[1]], version: cur.version }, eva).expect(200)).body; rep = ok;
    const sub = (await api('post', `hcm/expenses/reports/${rep.id}/submit`, undefined, eva).expect(201)).body; expect(sub.status).toBe('submitted'); expect(sub.warnings).toEqual([]);
    await api('put', `hcm/expenses/reports/${rep.id}`, { title: 'late edit', version: sub.version }, eva).expect(409);
    await expect(ctx.pool.query(`UPDATE hcm_expense_lines SET amount = 1 WHERE report_id = $1`, [rep.id])).rejects.toThrow(/cannot change/);
  });

  it('routes approval to the manager, posts the entry and records the reimbursement', async () => {
    await api('get', `hcm/expenses/reports/${rep.id}`, undefined, other).expect(404);
    expect((await api('get', 'hcm/expenses/reports?scope=review', undefined, max).expect(200)).body.map((r: { id: string }) => r.id)).toEqual([rep.id]);
    expect((await api('get', 'hcm/expenses/reports?scope=review', undefined, other).expect(200)).body).toEqual([]);
    await api('get', 'hcm/expenses/reports?scope=all', undefined, max).expect(403);
    let cur = (await api('get', `hcm/expenses/reports/${rep.id}`, undefined, max).expect(200)).body;
    await api('post', `hcm/expenses/reports/${rep.id}/decision`, { approve: true, version: cur.version }, eva).expect(403); // own report
    await api('post', `hcm/expenses/reports/${rep.id}/decision`, { approve: true, version: cur.version }, other).expect(404);
    await api('post', `hcm/expenses/reports/${rep.id}/decision`, { approve: false, version: cur.version }, max).expect(400); // note required
    const rej = (await api('post', `hcm/expenses/reports/${rep.id}/decision`, { approve: false, note: 'Missing agenda', version: cur.version }, max).expect(201)).body; expect(rej).toMatchObject({ status: 'rejected', decision_note: 'Missing agenda' });
    await api('post', `hcm/expenses/reports/${rep.id}/submit`, undefined, eva).expect(201); // fixed and resubmitted
    cur = (await api('get', `hcm/expenses/reports/${rep.id}`, undefined, max).expect(200)).body;
    await api('post', `hcm/expenses/reports/${rep.id}/decision`, { approve: true, version: cur.version }, max).expect(400); // payable account not configured yet
    await api('put', 'hcm/expenses/settings', { reimbursablePayableAccountId: acct['2911'] }).expect(200);
    await api('post', `hcm/expenses/reports/${rep.id}/decision`, { approve: true, version: cur.version + 9 }, max).expect(409);
    const ap = (await api('post', `hcm/expenses/reports/${rep.id}/decision`, { approve: true, version: cur.version }, max).expect(201)).body; expect(ap.status).toBe('approved'); expect(ap.journal_id).toBeTruthy();
    const j = await sumLines(ap.journal_id); expect(Number(j.d)).toBe(297); expect(j.c).toBe(j.d);
    await api('post', `hcm/expenses/reports/${rep.id}/pay`, { bankAccountId: bankId, method: 'ach', version: ap.version }, max).expect(403);
    const paid = (await api('post', `hcm/expenses/reports/${rep.id}/pay`, { bankAccountId: bankId, method: 'ach', version: ap.version }).expect(201)).body; expect(paid.status).toBe('paid');
    await api('post', `hcm/expenses/reports/${rep.id}/pay`, { bankAccountId: bankId, method: 'ach', version: paid.version }).expect(409);
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM gl_events WHERE event_type IN ('hcm.expense.approved', 'hcm.expense.paid') AND status = 'posted'`)).rows[0].n).toBe(2);
    expect((await api('get', 'hcm/expenses/reports?scope=all').expect(200)).body).toHaveLength(1);
  });

  it('serves the employee portal with own data only', async () => {
    const me = (await api('get', 'hcm/portal/me', undefined, eva).expect(200)).body;
    expect(me).toMatchObject({ linked: true, employee: { first_name: 'Eva', manager_name: 'Max Boss', hire_date: '2025-01-06' }, contract: { pay_type: 'salary', base_amount: '60000.000000' }, expenses: { open: 0, submitted: 0, awaiting_payment: '0' } });
    expect(JSON.stringify(me)).not.toMatch(/ssn_last4/);
    expect((await api('get', 'hcm/portal/me').expect(200)).body.linked).toBe(false); // the admin is not an employee
    const upd = (await api('put', 'hcm/portal/contact', { phone: '787-555-0100', city: 'San Juan', version: me.employee.version }, eva).expect(200)).body; expect(upd.employee).toMatchObject({ phone: '787-555-0100', city: 'San Juan', last_name: 'Staff' });
    await api('put', 'hcm/portal/contact', { phone: '1', version: me.employee.version }, eva).expect(409);
    // pay stubs: only approved runs, only the caller's own line
    await api('put', 'hcm/payroll/settings', { salaryExpenseAccountId: acct['6901'], employerTaxExpenseAccountId: acct['6902'], wagesPayableAccountId: acct['2901'], taxPayableAccountId: acct['2902'] }).expect(200);
    const run = (await api('post', 'hcm/payroll/runs', { frequency: 'biweekly', periodStart: '2026-06-01', periodEnd: '2026-06-14', payDate: '2026-06-19' }).expect(201)).body;
    expect((await api('get', 'hcm/portal/paystubs', undefined, eva).expect(200)).body).toEqual([]); // draft runs are not visible
    await api('post', `hcm/payroll/runs/${run.id}/approve`, { version: run.version }).expect(201);
    const stubs = (await api('get', 'hcm/portal/paystubs', undefined, eva).expect(200)).body; expect(stubs).toHaveLength(1); expect(stubs[0]).toMatchObject({ gross: '2307.69', pay_date: '2026-06-19' });
    const stub = (await api('get', `hcm/portal/paystubs/${stubs[0].id}`, undefined, eva).expect(200)).body; expect(stub).toMatchObject({ gross: '2307.69', ytd_gross: '2307.69' }); expect(stub.employee_taxes.ss).toBe('143.08');
    await api('get', `hcm/portal/paystubs/${stubs[0].id}`, undefined, max).expect(404); await api('get', `hcm/portal/paystubs/${stubs[0].id}`, undefined, other).expect(404);
    expect((await api('get', 'hcm/portal/me', undefined, eva).expect(200)).body.latestPayStub.net).toBe(stubs[0].net);
  });
});
