import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { PERMISSIONS } from '../iam/permissions';
import { DEFAULT_SOD_RULES, erasureBlockedUntil, findViolations, jetFlags, privacyDue, retentionError } from './grc-rules';

describe('GRC rules', () => {
  it('ships only SoD rules over real permission codes', () => {
    const known = new Set<string>(PERMISSIONS.map((p) => p.code));
    for (const r of DEFAULT_SOD_RULES) for (const p of [...r.permsA, ...r.permsB]) expect(known.has(p), `${r.code}: ${p}`).toBe(true);
    expect(new Set(DEFAULT_SOD_RULES.map((r) => r.code)).size).toBe(DEFAULT_SOD_RULES.length);
  });
  it('finds conflicts, honours unexpired exceptions and orders by severity', () => {
    const rules = [{ id: 'r1', code: 'A', name: 'a', severity: 'medium' as const, permsA: ['x.y.a'], permsB: ['x.y.b'] }, { id: 'r2', code: 'B', name: 'b', severity: 'high' as const, permsA: ['x.y.c', 'x.y.d'], permsB: ['x.y.e'] }];
    const users = [{ id: 'u1', email: 'a@x', name: 'A', perms: new Set(['x.y.a', 'x.y.b', 'x.y.d', 'x.y.e']) }, { id: 'u2', email: 'b@x', name: 'B', perms: new Set(['x.y.a']) }];
    const v = findViolations(users, rules, [{ ruleId: 'r1', userId: 'u1', reason: 'small team', expiresOn: '2026-12-31' }], '2026-06-01');
    expect(v.map((x) => [x.ruleCode, x.mitigated])).toEqual([['B', false], ['A', true]]); expect(v[0]!.conflictA).toEqual(['x.y.d']);
    expect(findViolations(users, rules, [{ ruleId: 'r1', userId: 'u1', reason: 'old', expiresOn: '2026-01-01' }], '2026-06-01').find((x) => x.ruleCode === 'A')!.mitigated).toBe(false);
  });
  it('computes privacy deadlines, legal holds and retention minimums', () => {
    expect(privacyDue('2026-01-01')).toBe('2026-02-15'); expect(privacyDue('2026-12-20')).toBe('2027-02-03');
    expect(erasureBlockedUntil('party', { lastDocument: '2024-03-10' }, '2026-06-01')).toBe('2031-03-10'); expect(erasureBlockedUntil('party', { lastDocument: '2015-03-10' }, '2026-06-01')).toBeNull(); expect(erasureBlockedUntil('party', {}, '2026-06-01')).toBeNull();
    expect(erasureBlockedUntil('employee', { active: true }, '2026-06-01')).toBe('9999-12-31'); expect(erasureBlockedUntil('employee', { terminationDate: '2023-01-31' }, '2026-06-01')).toBe('2027-01-31'); expect(erasureBlockedUntil('employee', { terminationDate: '2020-01-31' }, '2026-06-01')).toBeNull();
    expect(retentionError('audit_log', 365)).toMatch(/2555/); expect(retentionError('audit_log', 2555)).toBeNull();
  });
  it('flags unusual journal entries', () => {
    const j = { id: '1', number: 'J1', entryDate: '2026-03-14', postedAt: '2026-05-20T10:00:00Z', total: '25000.00', source: 'manual', createdBy: 'u', postedBy: 'u', description: 'x' };
    expect(jetFlags(j).sort()).toEqual(['late_posting', 'manual', 'round_amount', 'same_preparer_and_poster', 'weekend']);
    expect(jetFlags({ ...j, entryDate: '2026-03-16', postedAt: '2026-03-17T10:00:00Z', total: '123.45', source: 'ap', postedBy: 'v' })).toEqual([]);
  });
});

describe('GRC API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, co: string, co2: string, adminId: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, c = co) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join(' ');
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app; admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken; const h = { Authorization: `Bearer ${admin}` };
    co = (await http().post('/api/v1/org/companies').set(h).send({ code: 'GRCO', name: 'GRC Co' }).expect(201)).body.id; co2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'GRC2', name: 'GRC Two' }).expect(201)).body.id;
    adminId = (await http().get('/api/v1/auth/me').set(h)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('detects SoD conflicts, simulates a role and handles exceptions', async () => {
    expect((await api('post', 'grc/sod/rules/seed').expect(201)).body.added).toBeGreaterThan(10); expect((await api('post', 'grc/sod/rules/seed').expect(201)).body.added).toBe(0);
    const mk = async (email: string, perms: string[], code: string) => { const u = (await http().post('/api/v1/iam/users').set({ Authorization: `Bearer ${admin}` }).send({ email, fullName: email, password: 'Str0ng-Passw0rd-Here!' }).expect(201)).body.id; const role = (await http().post('/api/v1/iam/roles').set({ Authorization: `Bearer ${admin}` }).send({ code, name: code }).expect(201)).body.id; await http().put(`/api/v1/iam/roles/${role}/permissions`).set({ Authorization: `Bearer ${admin}` }).send({ permissions: perms }).expect(200); return { u, role }; };
    const a = await mk('buyer@x.test', ['md.parties.manage'], 'buyer'); const b = await mk('payer@x.test', ['ap.payments.release'], 'payer');
    await http().put(`/api/v1/iam/users/${a.u}/roles`).set({ Authorization: `Bearer ${admin}` }).send({ roleIds: [a.role] }).expect(200);
    const sim = (await api('get', `grc/sod/simulate?userId=${a.u}&addRoleId=${b.role}`).expect(200)).body; expect(sim.newConflicts.map((x: { ruleCode: string }) => x.ruleCode)).toContain('AP-01');
    expect((await api('get', 'grc/sod/violations').expect(200)).body.violations.some((v: { email: string }) => v.email === 'buyer@x.test')).toBe(false);
    await http().put(`/api/v1/iam/users/${a.u}/roles`).set({ Authorization: `Bearer ${admin}` }).send({ roleIds: [a.role, b.role] }).expect(200);
    const v = (await api('get', 'grc/sod/violations').expect(200)).body; const hit = v.violations.find((x: { email: string; ruleCode: string }) => x.email === 'buyer@x.test' && x.ruleCode === 'AP-01'); expect(hit).toMatchObject({ severity: 'high', mitigated: false, conflictA: ['md.parties.manage'], conflictB: ['ap.payments.release'] });
    const rule = (await api('get', 'grc/sod/rules').expect(200)).body.find((r: { code: string }) => r.code === 'AP-01').id;
    await api('post', 'grc/sod/exceptions', { ruleId: rule, userId: adminId, reason: 'self approval' }).expect(400);
    await api('post', 'grc/sod/exceptions', { ruleId: rule, userId: a.u, reason: 'Two-person team; CFO reviews every payment', expiresOn: '2099-12-31' }).expect(201);
    expect((await api('get', 'grc/sod/violations').expect(200)).body.violations.find((x: { email: string; ruleCode: string }) => x.email === 'buyer@x.test' && x.ruleCode === 'AP-01')).toMatchObject({ mitigated: true, exceptionReason: expect.stringContaining('CFO') });
    await api('post', 'grc/sod/rules', { code: 'BAD', name: 'x', severity: 'low', permsA: ['no.such.perm'], permsB: ['ap.payments.release'] }).expect(400);
    expect((await api('post', 'grc/sod/rules', { code: 'CUS-1', name: 'Custom', severity: 'low', permsA: ['gl.chart.manage'], permsB: ['gl.journals.post'] }).expect(201)).body.code).toBe('CUS-1');
  });

  it('keeps a control matrix with test results and deficiencies', async () => {
    expect((await api('post', 'grc/controls/seed').expect(201)).body.added).toBe(10); expect((await api('post', 'grc/controls/seed').expect(201)).body.added).toBe(0);
    const c = (await api('get', 'grc/controls').expect(200)).body; const id = c.find((x: { code: string }) => x.code === 'C-AP-01').id; expect(c[0]).toMatchObject({ tests: 0, last_tested: null });
    await api('post', `grc/controls/${id}/tests`, { testedOn: '2026-03-01', result: 'fail' }).expect(400); await api('post', `grc/controls/${id}/tests`, { testedOn: '2026-03-01', result: 'pass', deficiency: 'minor' }).expect(400);
    await api('post', `grc/controls/${id}/tests`, { testedOn: '2026-03-01', result: 'fail', deficiency: 'significant', notes: '2 of 25 samples lacked receipt' }).expect(201);
    const r = (await api('post', `grc/controls/${id}/tests`, { testedOn: '2026-06-01', result: 'pass' }).expect(201)).body; expect(r).toMatchObject({ tests: 2, last_result: 'pass', last_tested: '2026-06-01' });
    expect((await api('get', `grc/controls/${id}/tests`).expect(200)).body.map((t: { result: string }) => t.result)).toEqual(['pass', 'fail']); await api('post', 'grc/controls', { code: 'C-AP-01', name: 'dup', process: 'p', controlType: 'preventive', frequency: 'monthly' }).expect(409);
  });

  it('handles access, correction and deletion requests with legal holds', async () => {
    const cust = (await api('post', 'parties', { code: 'PRIV', legalName: 'Jane Customer', isCustomer: true, email: 'jane@x.test', personType: 'individual' }).expect(201)).body.id;
    const req = (await api('post', 'grc/privacy/requests', { kind: 'access', subjectType: 'party', subjectId: cust, subjectName: 'Jane Customer', receivedOn: '2026-01-10' }).expect(201)).body; expect(req).toMatchObject({ number: 'PR-0001', status: 'received', due_on: '2026-02-24', overdue: true });
    await api('get', `grc/privacy/requests/${req.id}/export`).expect(409); await api('post', `grc/privacy/requests/${req.id}/verify`).expect(201);
    const ex = (await api('get', `grc/privacy/requests/${req.id}/export`).expect(200)).body; expect(ex.data.profile).toMatchObject({ legal_name: 'Jane Customer', email: 'jane@x.test' }); expect(JSON.stringify(ex)).not.toMatch(/tax_id_enc|account_enc/);
    expect((await api('post', `grc/privacy/requests/${req.id}/complete`, { resolution: 'Copy sent by secure link' }).expect(201)).body.status).toBe('completed'); await api('post', `grc/privacy/requests/${req.id}/complete`, { resolution: 'again' }).expect(409);
    await api('post', 'grc/privacy/requests', { kind: 'delete', subjectType: 'party', subjectName: 'x' }).expect(400);
    const del = (await api('post', 'grc/privacy/requests', { kind: 'delete', subjectType: 'party', subjectId: cust, subjectName: 'Jane Customer' }).expect(201)).body;
    await api('post', `grc/privacy/requests/${del.id}/erase`).expect(409); await api('post', `grc/privacy/requests/${del.id}/verify`).expect(201); await api('post', `grc/privacy/requests/${del.id}/complete`, { resolution: 'x y z' }).expect(409);
    const done = (await api('post', `grc/privacy/requests/${del.id}/erase`).expect(201)).body; expect(done.status).toBe('completed');
    const p = (await api('get', `parties/${cust}`).expect(200)).body; expect(p).toMatchObject({ legal_name: 'Deleted subject PRIV', email: null, status: 'inactive' });
    const opt = (await api('post', 'grc/privacy/requests', { kind: 'opt_out', subjectType: 'other', subjectName: 'Visitor', subjectEmail: 'v@x.test' }).expect(201)).body; await api('post', `grc/privacy/requests/${opt.id}/verify`).expect(201); await api('post', `grc/privacy/requests/${opt.id}/complete`, { resolution: 'Added to suppression list' }).expect(201);
    expect((await api('get', 'grc/privacy/opt-outs').expect(200)).body.map((o: { subject_name: string }) => o.subject_name)).toEqual(['Visitor']); expect((await api('get', 'grc/privacy/requests', undefined, co2).expect(200)).body).toEqual([]);
  });

  it('refuses to erase an active employee and records the refusal', async () => {
    const dept = (await api('post', 'org/departments', { code: 'OPS', name: 'Operations' }).expect(201)).body.id;
    const emp = (await api('post', 'hcm/employees', { firstName: 'Ana', lastName: 'Soto', hireDate: '2026-01-05', ssn: '987-65-4321', departmentId: dept, contract: { payType: 'salary', baseAmount: '60000', payFrequency: 'biweekly', startDate: '2026-01-05', flsaExempt: true } }).expect(201)).body.id;
    const r = (await api('post', 'grc/privacy/requests', { kind: 'delete', subjectType: 'employee', subjectId: emp, subjectName: 'Ana Soto' }).expect(201)).body; await api('post', `grc/privacy/requests/${r.id}/verify`).expect(201);
    const out = (await api('post', `grc/privacy/requests/${r.id}/erase`).expect(201)).body; expect(out.status).toBe('rejected'); expect(out.resolution).toMatch(/4 years after termination/);
    const acc = (await api('post', 'grc/privacy/requests', { kind: 'access', subjectType: 'employee', subjectId: emp, subjectName: 'Ana Soto' }).expect(201)).body; await api('post', `grc/privacy/requests/${acc.id}/verify`).expect(201);
    const ex = JSON.stringify((await api('get', `grc/privacy/requests/${acc.id}/export`).expect(200)).body); expect(ex).toContain('***-**-4321'); expect(ex).not.toContain('987-65-4321');
  });

  it('enforces retention minimums, legal holds and dry runs', async () => {
    expect((await api('get', 'grc/retention/policies').expect(200)).body.every((p: { configured: boolean }) => !p.configured)).toBe(true);
    expect(msg(await api('put', 'grc/retention/policies/audit_log', { retentionDays: 365 }).expect(400))).toMatch(/2555/); await api('put', 'grc/retention/policies/nonsense', { retentionDays: 365 }).expect(404);
    await api('put', 'grc/retention/policies/notifications', { retentionDays: 30 }).expect(200);
    await ctx.pool.query(`INSERT INTO platform_notifications (id, company_id, user_id, type, title, created_at, read_at) VALUES (gen_random_uuid(), $1, $2, 't', 'old', now() - interval '90 days', now() - interval '80 days'), (gen_random_uuid(), $1, $2, 't', 'unread', now() - interval '90 days', NULL), (gen_random_uuid(), $1, $2, 't', 'new', now(), now())`, [co, adminId]);
    const dry = (await api('post', 'grc/retention/run', { dryRun: true }).expect(201)).body; expect(dry.results.find((r: { category: string }) => r.category === 'notifications')).toMatchObject({ affected: 1, skipped: null }); expect(dry.results.find((r: { category: string }) => r.category === 'audit_log').skipped).toBe('no policy');
    const count = async () => Number((await ctx.pool.query('SELECT count(*) FROM platform_notifications WHERE company_id = $1', [co])).rows[0].count);
    expect(await count()).toBe(3); await api('put', 'grc/retention/policies/notifications', { retentionDays: 30, legalHold: true }).expect(200);
    expect((await api('post', 'grc/retention/run', { dryRun: false }).expect(201)).body.results.find((r: { category: string }) => r.category === 'notifications')).toMatchObject({ affected: 0, skipped: 'legal hold' }); expect(await count()).toBe(3);
    await api('put', 'grc/retention/policies/notifications', { retentionDays: 30, legalHold: false }).expect(200); await api('post', 'grc/retention/run', { dryRun: false }).expect(201); expect(await count()).toBe(2);
  });

  it('prepares journal testing and the external audit package', async () => {
    await api('post', 'gl/accounts/seed-standard').expect(201); const acc: Record<string, string> = {}; for (const a of (await api('get', 'gl/accounts').expect(200)).body) acc[a.code] = a.id;
    for (const p of (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    const post = async (date: string, amount: string) => { const j = (await api('post', 'gl/journals', { entryDate: date, description: `JE ${date}`, lines: [{ accountId: acc['1110'], debit: amount }, { accountId: acc['4100'], credit: amount }] }).expect(201)).body; await api('post', `gl/journals/${j.id}/submit`).expect(201); await api('post', `gl/journals/${j.id}/post`).expect(201); };
    await post('2026-03-14', '20000.00'); await post('2026-03-16', '123.45');
    const jet = (await api('get', 'grc/audit/journal-testing?from=2026-01-01&to=2026-12-31').expect(200)).body; expect(jet.journals).toBe(2);
    const c = (k: string) => jet.criteria.find((x: { criterion: string }) => x.criterion === k); expect(c('weekend').count).toBe(1); expect(c('round_amount').count).toBe(1); expect(c('manual').count).toBe(2);
    await api('get', 'grc/audit/journal-testing?from=2026-12-31&to=2026-01-01').expect(400);
    const pkg = (await api('get', 'grc/audit/package?year=2026').expect(200)).body; expect(pkg).toMatchObject({ year: 2026, controls: { total: 10, tested: 1, failedTests: 1 }, journalEntryTesting: { journals: 2 } }); expect(pkg.segregationOfDuties.open).toBeGreaterThan(0); expect(pkg.privacy.length).toBeGreaterThan(0); expect(pkg.retentionRuns.length).toBeGreaterThan(0);
    await api('get', 'grc/audit/package').expect(400);
  });
});
