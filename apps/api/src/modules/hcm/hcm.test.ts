import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { addDays, buildOrgTree, contractSchema, createsCycle, maskSsn, normalizeSsn } from './hcm-rules';

describe('hcm rules', () => {
  it('validates and masks SSNs', () => {
    expect(normalizeSsn('123456789')).toEqual({ ok: true, value: '123-45-6789' });
    expect(normalizeSsn('123-45-6789')).toMatchObject({ ok: true });
    for (const bad of ['000-12-3456', '666-12-3456', '123-00-4567', '123-45-0000', '12345678', '123-45-678a']) expect(normalizeSsn(bad).ok).toBe(false);
    expect(maskSsn('6789')).toBe('***-**-6789'); expect(maskSsn(null)).toBeNull();
  });
  it('detects reporting loops', () => {
    const p = new Map<string, string | null>([['a', null], ['b', 'a'], ['c', 'b']]);
    expect(createsCycle('a', 'c', p)).toBe(true); expect(createsCycle('c', 'a', p)).toBe(false); expect(createsCycle('b', 'a', p)).toBe(false); expect(createsCycle('a', null, p)).toBe(false);
    expect(createsCycle('x', 'a', new Map([['a', 'b'], ['b', 'a']]))).toBe(true); // already corrupt
  });
  it('builds the org tree with head counts', () => {
    const t = buildOrgTree([{ id: '1', name: 'Zed', title: null, department: null, status: 'active', manager_id: null }, { id: '2', name: 'Amy', title: null, department: null, status: 'active', manager_id: '1' }, { id: '3', name: 'Bob', title: null, department: null, status: 'active', manager_id: '2' }, { id: '4', name: 'Orphan', title: null, department: null, status: 'active', manager_id: 'gone' }]);
    expect(t.map((n) => [n.name, n.headcount])).toEqual([['Orphan', 1], ['Zed', 3]]);
    expect(t[1]!.reports[0]!.reports[0]!.name).toBe('Bob');
  });
  it('validates contracts and date arithmetic', () => {
    const base = { payType: 'salary', baseAmount: '60000', payFrequency: 'biweekly', startDate: '2026-01-01' };
    expect(contractSchema.safeParse(base).success).toBe(true);
    expect(contractSchema.safeParse({ ...base, contractType: 'fixed_term' }).success).toBe(false);
    expect(contractSchema.safeParse({ ...base, endDate: '2025-12-31' }).success).toBe(false);
    expect(contractSchema.safeParse({ ...base, payType: 'hourly', flsaExempt: true }).success).toBe(false);
    expect(contractSchema.safeParse({ ...base, startDate: '2026-02-30' }).success).toBe(false);
    expect(contractSchema.safeParse({ ...base, baseAmount: '-5' }).success).toBe(false);
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('hcm API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, hrOnly: string, c1: string, c2: string, dept1: string, dept2: string, pos1: string, pos2: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const contract = (o: object = {}) => ({ payType: 'salary', baseAmount: '72000', payFrequency: 'biweekly', startDate: '2026-01-05', flsaExempt: true, ...o });
  let ceo: string, mgr: string, emp: string;

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    dept1 = (await api('post', 'org/departments', { code: 'OPS', name: 'Operations' }).expect(201)).body.id;
    dept2 = (await api('post', 'org/departments', { code: 'FIN', name: 'Finance' }).expect(201)).body.id;
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'hr_basic', name: 'HR basic' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['hcm.employees.read', 'hcm.employees.manage'] }).expect(200);
    const u = (await http().post('/api/v1/iam/users').set(h).send({ email: 'hr@x.local', fullName: 'HR', password: 'Hcm-Pass-123456' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/users/${u}/roles`).set(h).send({ roleIds: [role] }).expect(200);
    hrOnly = (await http().post('/api/v1/auth/login').send({ email: 'hr@x.local', password: 'Hcm-Pass-123456' }).expect(201)).body.accessToken;
  });
  afterAll(async () => { await ctx.close(); });

  it('manages positions and salary bands', async () => {
    pos1 = (await api('post', 'hcm/positions', { code: 'MGR', title: 'Operations Manager', departmentId: dept1, minSalary: '60000', maxSalary: '90000', headcount: 1 }).expect(201)).body.id;
    pos2 = (await api('post', 'hcm/positions', { code: 'ANL', title: 'Analyst', departmentId: dept2, minSalary: '40000', maxSalary: '55000', headcount: 3 }).expect(201)).body.id;
    await api('post', 'hcm/positions', { code: 'mgr', title: 'Dup' }).expect(409);
    await api('post', 'hcm/positions', { code: 'BAD', title: 'Bad', minSalary: '10', maxSalary: '5' }).expect(400);
    await api('post', 'hcm/positions', { code: 'X', title: 'X', departmentId: '00000000-0000-4000-8000-000000000000' }).expect(400);
    expect((await api('get', 'hcm/positions').expect(200)).body.map((p: { code: string }) => p.code)).toEqual(['ANL', 'MGR']);
  });

  it('hires employees with a contract, a number, a masked SSN and a first history entry', async () => {
    ceo = (await api('post', 'hcm/employees', { firstName: 'Carmen', lastName: 'Rivera', hireDate: '2026-01-05', ssn: '123-45-6789', departmentId: dept1, workEmail: 'carmen@x.test', contract: contract({ baseAmount: '150000' }) }).expect(201)).body.id;
    const e = (await api('get', `hcm/employees/${ceo}`).expect(200)).body;
    expect(e).toMatchObject({ employee_number: 'EMP-00001', ssn_masked: '***-**-6789', status: 'active', hire_date: expect.any(String) });
    expect(JSON.stringify(e)).not.toContain('123-45-6789'); expect(e).not.toHaveProperty('ssn_enc'); expect(e).not.toHaveProperty('ssn_hash');
    expect(e.currentContract).toMatchObject({ pay_type: 'salary', status: 'active' }); expect(Number(e.currentContract.base_amount)).toBe(150000);
    expect(e.history).toHaveLength(1); expect(e.history[0]).toMatchObject({ event_type: 'hire' }); expect(e.history[0].changes.baseAmount).toBe('150000.00');
    mgr = (await api('post', 'hcm/employees', { firstName: 'Luis', lastName: 'Soto', hireDate: '2026-02-01', departmentId: dept1, positionId: pos1, managerId: ceo, contract: contract({ startDate: '2026-02-01', baseAmount: '80000' }) }).expect(201)).body.id;
    emp = (await api('post', 'hcm/employees', { firstName: 'Ana', lastName: 'Diaz', hireDate: '2026-03-01', departmentId: dept2, positionId: pos2, managerId: mgr, contract: contract({ startDate: '2026-03-01', payType: 'hourly', baseAmount: '24.5', payFrequency: 'weekly', flsaExempt: false }) }).expect(201)).body.id;
    expect((await api('get', `hcm/employees/${emp}`).expect(200)).body.employee_number).toBe('EMP-00003');
    await api('post', 'hcm/employees', { firstName: 'Dup', lastName: 'Ssn', hireDate: '2026-03-01', ssn: '123456789' }).expect(409);
    await api('post', 'hcm/employees', { firstName: 'Bad', lastName: 'Ssn', hireDate: '2026-03-01', ssn: '000-11-2222' }).expect(400);
    await api('post', 'hcm/employees', { firstName: 'Bad', lastName: 'Mgr', hireDate: '2026-03-01', managerId: '00000000-0000-4000-8000-000000000000' }).expect(400);
    await api('post', 'hcm/employees', { firstName: 'Early', lastName: 'Contract', hireDate: '2026-03-01', contract: contract({ startDate: '2026-02-01' }) }).expect(400);
  });

  it('hides pay from users without compensation access and reveals SSNs only with permission (audited)', async () => {
    await api('post', 'hcm/employees', { firstName: 'No', lastName: 'Pay', hireDate: '2026-03-01', contract: contract() }, hrOnly).expect(403); // needs hcm.compensation.manage
    const list = (await api('get', 'hcm/employees', undefined, hrOnly).expect(200)).body;
    expect(list).toHaveLength(3); expect(list[0]).not.toHaveProperty('base_amount');
    const one = (await api('get', `hcm/employees/${mgr}`, undefined, hrOnly).expect(200)).body;
    expect(one.contracts).toBeNull(); expect(one.currentContract).toBeNull(); expect(one.history[0].changes).not.toHaveProperty('baseAmount'); expect(JSON.stringify(one)).not.toContain('80000');
    await api('post', `hcm/employees/${ceo}/contracts`, contract({ startDate: '2026-04-01' }), hrOnly).expect(403);
    await api('post', `hcm/employees/${ceo}/reveal-ssn`, undefined, hrOnly).expect(403);
    expect((await api('post', `hcm/employees/${ceo}/reveal-ssn`).expect(201)).body).toEqual({ ssn: '123-45-6789' });
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity = 'hcm_employee' AND action = 'reveal_ssn'`)).rows[0].n).toBe(1);
    expect(JSON.stringify((await ctx.pool.query(`SELECT after FROM audit_log WHERE entity = 'hcm_employee'`)).rows)).not.toContain('123-45-6789');
    expect((await api('get', 'hcm/employees?q=ana', undefined, admin).expect(200)).body.map((e: { first_name: string }) => e.first_name)).toEqual(['Ana']);
  });

  it('records dated changes in an append-only history and blocks reporting loops', async () => {
    const v = (await api('get', `hcm/employees/${emp}`).expect(200)).body.version;
    const r = (await api('post', `hcm/employees/${emp}/changes`, { effectiveDate: '2026-06-01', departmentId: dept1, positionId: pos1, reason: 'Moved to operations', version: v }).expect(201)).body;
    expect(r).toMatchObject({ department_name: 'Operations', position_title: 'Operations Manager' });
    expect(r.history[0]).toMatchObject({ event_type: 'promotion', reason: 'Moved to operations' }); expect(r.history[0].changes.department).toEqual({ from: 'Finance', to: 'Operations' });
    await api('post', `hcm/employees/${emp}/changes`, { effectiveDate: '2026-06-01', departmentId: dept1, version: v }).expect(409); // stale
    await api('post', `hcm/employees/${emp}/changes`, { effectiveDate: '2026-05-01', managerId: ceo, version: r.version }).expect(400); // before the last change
    await api('post', `hcm/employees/${emp}/changes`, { effectiveDate: '2026-02-01', managerId: ceo, version: r.version }).expect(400); // before the hire
    await api('post', `hcm/employees/${emp}/changes`, { effectiveDate: '2099-01-01', managerId: ceo, version: r.version }).expect(400); // future
    await api('post', `hcm/employees/${emp}/changes`, { effectiveDate: '2026-06-02', departmentId: dept1, version: r.version }).expect(400); // nothing changes
    const cv = (await api('get', `hcm/employees/${ceo}`).expect(200)).body.version;
    await api('post', `hcm/employees/${ceo}/changes`, { effectiveDate: '2026-06-01', managerId: emp, version: cv }).expect(400); // CEO → Ana → Luis → CEO would loop
    await api('post', `hcm/employees/${ceo}/changes`, { effectiveDate: '2026-06-01', managerId: ceo, version: cv }).expect(400);
    const leave = (await api('post', `hcm/employees/${mgr}/changes`, { effectiveDate: '2026-07-01', status: 'on_leave', reason: 'Parental leave', version: (await api('get', `hcm/employees/${mgr}`).expect(200)).body.version }).expect(201)).body;
    expect(leave).toMatchObject({ status: 'on_leave' }); expect(leave.history[0].event_type).toBe('status_change');
    await expect(ctx.pool.query(`UPDATE hcm_job_history SET reason = 'tamper'`)).rejects.toThrow(/append-only/);
    await expect(ctx.pool.query(`DELETE FROM hcm_job_history`)).rejects.toThrow(/append-only/);
  });

  it('changes pay with a new contract: the old one ends the day before, band warnings and history', async () => {
    const r = (await api('post', `hcm/employees/${emp}/contracts`, contract({ startDate: '2026-07-01', baseAmount: '95000' })).expect(201)).body;
    expect(r.warnings).toEqual(['The salary is above the position range']);
    expect(r.contracts.map((c: { status: string; end_date: string | null }) => [c.status, c.end_date])).toEqual([['active', null], ['ended', '2026-06-30']]);
    expect(r.history[0]).toMatchObject({ event_type: 'salary_change' }); expect(r.history[0].changes).toMatchObject({ baseAmount: '95000.00', baseAmountBefore: '24.50' });
    await api('post', `hcm/employees/${emp}/contracts`, contract({ startDate: '2026-07-01' })).expect(400); // must start after the current one
    await api('post', `hcm/employees/${emp}/contracts`, contract({ startDate: '2026-06-15' })).expect(400); // before the last change
    await api('post', `hcm/employees/${emp}/contracts`, { ...contract({ startDate: '2026-08-01' }), contractType: 'fixed_term' }).expect(400);
  });

  it('terminates with report reassignment, ends the contract and supports rehire', async () => {
    const t = { terminationDate: '2026-09-30', terminationType: 'voluntary', reason: 'Relocation' };
    expect((await api('post', `hcm/employees/${mgr}/terminate`, t).expect(409)).body.error.message).toMatch(/report to this person/);
    await api('post', `hcm/employees/${mgr}/terminate`, { ...t, reassignReportsTo: mgr }).expect(400);
    const r = (await api('post', `hcm/employees/${mgr}/terminate`, { ...t, reassignReportsTo: ceo }).expect(201)).body;
    expect(r).toMatchObject({ status: 'terminated', termination_type: 'voluntary' }); expect(r.contracts[0]).toMatchObject({ status: 'ended' }); expect(r.contracts[0].end_date).toBe('2026-09-30');
    expect((await api('get', `hcm/employees/${emp}`).expect(200)).body.manager_name).toBe('Carmen Rivera');
    await api('post', `hcm/employees/${mgr}/terminate`, t).expect(409);
    await api('post', `hcm/employees/${mgr}/changes`, { effectiveDate: '2026-10-01', departmentId: dept2, version: r.version }).expect(400);
    await api('post', `hcm/employees/${emp}/changes`, { effectiveDate: '2026-10-01', managerId: mgr, version: (await api('get', `hcm/employees/${emp}`).expect(200)).body.version }).expect(400); // terminated managers are refused
    await api('post', `hcm/employees/${mgr}/rehire`, { hireDate: '2026-09-30', contract: contract({ startDate: '2026-09-30' }) }).expect(400);
    const re = (await api('post', `hcm/employees/${mgr}/rehire`, { hireDate: '2026-11-02', managerId: ceo, contract: contract({ startDate: '2026-11-02', baseAmount: '85000' }) }).expect(201)).body;
    expect(re).toMatchObject({ status: 'active', termination_date: null, manager_name: 'Carmen Rivera' }); expect(re.original_hire_date).toContain('2026-02-01'); expect(re.history[0].event_type).toBe('rehire');
    await api('post', `hcm/employees/${mgr}/rehire`, { hireDate: '2026-11-03', contract: contract() }).expect(409);
  });

  it('draws the org chart, summarises headcount and isolates companies', async () => {
    const chart = (await api('get', 'hcm/org-chart').expect(200)).body;
    expect(chart.total).toBe(3); expect(chart.roots).toHaveLength(1); expect(chart.roots[0]).toMatchObject({ name: 'Carmen Rivera', headcount: 3 });
    expect(chart.roots[0].reports.map((n: { name: string }) => n.name)).toEqual(['Ana Diaz', 'Luis Soto']);
    const s = (await api('get', 'hcm/summary').expect(200)).body; expect(s.byStatus).toEqual([{ status: 'active', n: 3 }]);
    expect((await api('get', 'hcm/employees', undefined, admin, c2).expect(200)).body).toHaveLength(0);
    await api('get', `hcm/employees/${ceo}`, undefined, admin, c2).expect(404);
    await api('post', 'hcm/employees', { firstName: 'X', lastName: 'Y', hireDate: '2026-03-01', departmentId: dept1 }, admin, c2).expect(400); // department of another company
    await api('post', 'hcm/employees', { firstName: 'Same', lastName: 'Ssn', hireDate: '2026-03-01', ssn: '123-45-6789' }, admin, c2).expect(201); // SSN uniqueness is per company
  });

  it('edits personal data with optimistic locking and removes unused positions only', async () => {
    const v = (await api('get', `hcm/employees/${ceo}`).expect(200)).body.version;
    expect((await api('put', `hcm/employees/${ceo}`, { phone: '787-555-0100', city: 'San Juan', state: 'PR', version: v }).expect(200)).body).toMatchObject({ phone: '787-555-0100', city: 'San Juan', version: v + 1 });
    await api('put', `hcm/employees/${ceo}`, { phone: '1', version: v }).expect(409);
    await api('delete', `hcm/positions/${pos1}`).expect(409);
    const spare = (await api('post', 'hcm/positions', { code: 'TMP', title: 'Temp' }).expect(201)).body.id;
    await api('delete', `hcm/positions/${spare}`).expect(200);
  });
});
