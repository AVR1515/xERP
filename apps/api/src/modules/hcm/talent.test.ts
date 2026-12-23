import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { canMove, expiryDate, goalScore, scheduleTasks } from './talent-rules';

describe('talent rules', () => {
  it('only allows forward stage moves and rejection/withdrawal', () => {
    expect(canMove('applied', 'screening')).toBe(true); expect(canMove('applied', 'offer')).toBe(false); expect(canMove('offer', 'hired')).toBe(true); expect(canMove('interview', 'rejected')).toBe(true);
    expect(canMove('rejected', 'screening')).toBe(false); expect(canMove('hired', 'rejected')).toBe(false);
  });
  it('schedules onboarding tasks from the start date', () => {
    expect(scheduleTasks([{ title: 'a', assigneeRole: 'hr', dueDays: 0 }, { title: 'b', assigneeRole: 'it', dueDays: 30 }], '2026-03-02').map((t) => t.dueDate)).toEqual(['2026-03-02', '2026-04-01']);
  });
  it('computes training expiry clamped to month end', () => {
    expect(expiryDate('2026-01-31', 1)).toBe('2026-02-28'); expect(expiryDate('2024-02-29', 12)).toBe('2025-02-28'); expect(expiryDate('2026-05-10', 24)).toBe('2028-05-10'); expect(expiryDate('2026-05-10', null)).toBeNull();
  });
  it('weights goal progress', () => {
    expect(goalScore([{ weight: 30, progress: 100 }, { weight: 70, progress: 50 }])).toBe(65); expect(goalScore([])).toBeNull();
  });
});

const dayOffset = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe('talent API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, empTok: string, mgrTok: string, c1: string, c2: string, eva: string, max: string, req: string, tpl: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const contract = { payType: 'salary', baseAmount: '60000', payFrequency: 'biweekly', startDate: '2026-03-02' };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'TA', name: 'Talent A' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'TB', name: 'Talent B' }).expect(201)).body.id;
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'staff', name: 'staff' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['hcm.performance.self', 'hcm.onboarding.self'] }).expect(200);
    const mk = async (email: string) => { const u = (await http().post('/api/v1/iam/users').set(h).send({ email, fullName: email, password: 'Talent-Pass-123456' }).expect(201)).body.id; await http().put(`/api/v1/iam/users/${u}/roles`).set(h).send({ roleIds: [role] }).expect(200); return { id: u as string, token: (await http().post('/api/v1/auth/login').send({ email, password: 'Talent-Pass-123456' }).expect(201)).body.accessToken as string }; };
    const eu = await mk('eva@x.local'); const mu = await mk('max@x.local'); empTok = eu.token; mgrTok = mu.token;
    max = (await api('post', 'hcm/employees', { firstName: 'Max', lastName: 'Boss', hireDate: '2025-01-06', userId: mu.id, contract: { ...contract, startDate: '2025-01-06' } }).expect(201)).body.id;
    eva = (await api('post', 'hcm/employees', { firstName: 'Eva', lastName: 'Staff', hireDate: '2025-01-06', userId: eu.id, managerId: max, contract: { ...contract, startDate: '2025-01-06' } }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('runs the recruiting pipeline and hires into an employee with onboarding', async () => {
    tpl = (await api('post', 'hcm/talent/onboarding/templates', { name: 'Standard', tasks: [{ title: 'Sign paperwork', assigneeRole: 'employee', dueDays: 0 }, { title: 'Laptop', assigneeRole: 'it', dueDays: 1 }, { title: 'Intro 30 days', assigneeRole: 'manager', dueDays: 30 }] }).expect(201)).body.id;
    await api('post', 'hcm/talent/onboarding/templates', { name: 'standard', tasks: [{ title: 'x', assigneeRole: 'hr', dueDays: 0 }] }).expect(409);
    await api('post', 'hcm/talent/onboarding/templates', { name: 'Bad', tasks: [] }).expect(400);
    const r = (await api('post', 'hcm/talent/requisitions', { title: 'Analyst', openings: 1 }).expect(201)).body; req = r.id; expect(r.number).toBe('REQ-0001'); expect(r.status).toBe('draft');
    await api('post', `hcm/talent/requisitions/${req}/applications`, { firstName: 'Carla', lastName: 'Lopez', email: 'carla@mail.test' }).expect(409); // not open yet
    await api('post', `hcm/talent/requisitions/${req}/status`, { status: 'open' }).expect(201); await api('post', `hcm/talent/requisitions/${req}/status`, { status: 'open' }).expect(409);
    const carla = (await api('post', `hcm/talent/requisitions/${req}/applications`, { firstName: 'Carla', lastName: 'Lopez', email: 'carla@mail.test', source: 'web' }).expect(201)).body;
    await api('post', `hcm/talent/requisitions/${req}/applications`, { firstName: 'Carla', lastName: 'L', email: 'CARLA@mail.test' }).expect(409);
    const dan = (await api('post', `hcm/talent/requisitions/${req}/applications`, { firstName: 'Dan', lastName: 'Ruiz' }).expect(201)).body;
    await api('post', `hcm/talent/applications/${carla.id}/move`, { stage: 'offer', version: carla.version }).expect(400); // cannot skip stages
    let v = (await api('post', `hcm/talent/applications/${carla.id}/move`, { stage: 'screening', version: carla.version, rating: 4 }).expect(201)).body;
    await api('post', `hcm/talent/applications/${carla.id}/move`, { stage: 'interview', version: carla.version }).expect(409); // stale version
    v = (await api('post', `hcm/talent/applications/${carla.id}/move`, { stage: 'interview', version: v.version }).expect(201)).body;
    v = (await api('post', `hcm/talent/applications/${carla.id}/move`, { stage: 'offer', version: v.version, note: 'Offer sent' }).expect(201)).body; expect(v).toMatchObject({ stage: 'offer', rating: 4 });
    await api('post', `hcm/talent/applications/${carla.id}/move`, { stage: 'hired', version: v.version }).expect(400);
    await api('post', `hcm/talent/applications/${dan.id}/hire`, { hireDate: '2026-03-02', contract, version: dan.version }).expect(400); // no offer
    const rej = (await api('post', `hcm/talent/applications/${dan.id}/move`, { stage: 'rejected', version: dan.version }).expect(201)).body; expect(rej.stage).toBe('rejected');
    const hired = (await api('post', `hcm/talent/applications/${carla.id}/hire`, { hireDate: '2026-03-02', contract, templateId: tpl, version: v.version }).expect(201)).body;
    expect(hired.requisitionFilled).toBe(true);
    const emp = (await api('get', `hcm/employees/${hired.employeeId}`).expect(200)).body; expect(emp).toMatchObject({ first_name: 'Carla', last_name: 'Lopez', hire_date: '2026-03-02' });
    expect((await api('get', `hcm/talent/requisitions`).expect(200)).body[0]).toMatchObject({ status: 'filled', hires: 1, applications: 2 });
    expect((await api('get', `hcm/talent/applications/${carla.id}/history`).expect(200)).body.map((e: { to_stage: string }) => e.to_stage)).toEqual(['applied', 'screening', 'interview', 'offer', 'hired']);
    const tasks = (await api('get', `hcm/talent/onboarding/employees/${hired.employeeId}/tasks`).expect(200)).body; expect(tasks.map((t: { due_date: string }) => t.due_date)).toEqual(['2026-03-02', '2026-03-03', '2026-04-01']);
    await api('post', `hcm/talent/requisitions/${req}/applications`, { firstName: 'Late', lastName: 'One' }).expect(409); // filled
    await api('post', 'hcm/talent/onboarding/start', { employeeId: hired.employeeId, templateId: tpl, startDate: '2026-03-02' }).expect(409);
    await expect(ctx.pool.query(`UPDATE hcm_application_events SET note = 'x'`)).rejects.toThrow(/append-only/);
  });

  it('lets employees complete only their own onboarding tasks', async () => {
    const s = (await api('post', 'hcm/talent/onboarding/start', { employeeId: eva, templateId: tpl, startDate: '2026-01-05' }).expect(201)).body;
    const mine = s.find((t: { assignee_role: string }) => t.assignee_role === 'employee'); const it = s.find((t: { assignee_role: string }) => t.assignee_role === 'it');
    expect((await api('get', 'hcm/talent/onboarding/me', undefined, empTok).expect(200)).body).toHaveLength(1);
    await api('post', `hcm/talent/onboarding/tasks/${it.id}/complete`, {}, empTok).expect(403);
    await api('post', `hcm/talent/onboarding/tasks/${mine.id}/complete`, { status: 'skipped' }, empTok).expect(403);
    await api('post', `hcm/talent/onboarding/tasks/${mine.id}/complete`, {}, empTok).expect(201); await api('post', `hcm/talent/onboarding/tasks/${mine.id}/complete`, {}, empTok).expect(409);
    await api('post', `hcm/talent/onboarding/tasks/${it.id}/complete`, {}).expect(201);
    const sum = (await api('get', 'hcm/talent/onboarding/summary').expect(200)).body.find((x: { employee_id: string }) => x.employee_id === eva); expect(sum).toMatchObject({ total: 3, done: 2, overdue: 1 });
  });

  let cycle: string, evaReview: string;
  it('runs a review cycle: self-assessment, manager review, visibility and goals', async () => {
    await api('post', 'hcm/talent/performance/cycles', { name: 'Bad', startDate: '2026-12-31', endDate: '2026-01-01' }).expect(400);
    cycle = (await api('post', 'hcm/talent/performance/cycles', { name: '2026 annual', startDate: '2026-01-01', endDate: '2026-12-31' }).expect(201)).body.id;
    await api('post', 'hcm/talent/performance/cycles', { name: '2026 ANNUAL', startDate: '2026-01-01', endDate: '2026-12-31' }).expect(409);
    await api('post', `hcm/talent/performance/cycles/${cycle}/open`).expect(201); await api('post', `hcm/talent/performance/cycles/${cycle}/open`).expect(409);
    const all = (await api('get', `hcm/talent/performance/cycles/${cycle}/reviews`).expect(200)).body; expect(all).toHaveLength(3); // Max, Eva, Carla
    evaReview = all.find((r: { employee_id: string }) => r.employee_id === eva).id;
    expect((await api('get', `hcm/talent/performance/cycles/${cycle}/reviews`, undefined, empTok).expect(200)).body).toHaveLength(1);
    expect((await api('get', `hcm/talent/performance/cycles/${cycle}/reviews`, undefined, mgrTok).expect(200)).body).toHaveLength(2); // own + Eva
    await api('post', `hcm/talent/performance/reviews/${evaReview}/manager`, { rating: 4 }, mgrTok).expect(409); // self first
    await api('post', `hcm/talent/performance/reviews/${evaReview}/self`, { rating: 6 }, empTok).expect(400);
    await api('post', `hcm/talent/performance/reviews/${evaReview}/self`, { rating: 3 }, mgrTok).expect(403);
    await api('post', `hcm/talent/performance/reviews/${evaReview}/self`, { rating: 4, comments: 'Good year' }, empTok).expect(201); await api('post', `hcm/talent/performance/reviews/${evaReview}/self`, { rating: 5 }, empTok).expect(409);
    await api('post', `hcm/talent/performance/reviews/${evaReview}/manager`, { rating: 5 }, empTok).expect(403);
    const g1 = (await api('post', 'hcm/talent/performance/goals', { cycleId: cycle, employeeId: eva, title: 'Ship v2', weight: 30 }, empTok).expect(201)).body.id; const g2 = (await api('post', 'hcm/talent/performance/goals', { cycleId: cycle, employeeId: eva, title: 'Mentor', weight: 70 }, mgrTok).expect(201)).body.id;
    await api('post', 'hcm/talent/performance/goals', { cycleId: cycle, employeeId: max, title: 'Nope' }, empTok).expect(403);
    await api('put', `hcm/talent/performance/goals/${g1}`, { progress: 100 }, empTok).expect(200); await api('put', `hcm/talent/performance/goals/${g2}`, { progress: 50 }, mgrTok).expect(200); await api('put', `hcm/talent/performance/goals/${g2}`, { progress: 101 }, mgrTok).expect(400);
    const done = (await api('post', `hcm/talent/performance/reviews/${evaReview}/manager`, { rating: 5, comments: 'Excellent' }, mgrTok).expect(201)).body; expect(done).toMatchObject({ status: 'completed', self_rating: 4, manager_rating: 5, goal_score: 65 });
    await api('post', `hcm/talent/performance/reviews/${evaReview}/manager`, { rating: 3 }, mgrTok).expect(409);
    await expect(ctx.pool.query(`UPDATE hcm_reviews SET manager_rating = 1 WHERE id = $1`, [evaReview])).rejects.toThrow(/cannot change/);
    await api('post', `hcm/talent/performance/cycles/${cycle}/close`).expect(201);
    await api('put', `hcm/talent/performance/goals/${g1}`, { progress: 10 }, empTok).expect(409);
    expect((await api('get', 'hcm/talent/performance/cycles').expect(200)).body[0]).toMatchObject({ status: 'closed', reviews: 3, completed: 1 });
  });

  it('tracks courses, expiry and mandatory-training compliance', async () => {
    const c = (await api('post', 'hcm/talent/training/courses', { code: 'SAFE', name: 'Workplace safety', hours: '2', mandatory: true, validityMonths: 12 }).expect(201)).body;
    await api('post', 'hcm/talent/training/courses', { code: 'safe', name: 'dup' }).expect(409);
    expect((await api('get', 'hcm/talent/training/compliance').expect(200)).body.missing.filter((m: { reason: string }) => m.reason === 'missing')).toHaveLength(3);
    await api('post', 'hcm/talent/training/records', { employeeId: eva, courseId: c.id, completedDate: dayOffset(1) }).expect(400);
    await api('post', 'hcm/talent/training/records', { employeeId: eva, courseId: c.id, completedDate: dayOffset(-400), score: '90' }).expect(201);
    const miss = (await api('get', 'hcm/talent/training/compliance').expect(200)).body.missing; expect(miss.find((m: { employee_id: string }) => m.employee_id === eva)).toMatchObject({ reason: 'expired' });
    const rec = (await api('post', 'hcm/talent/training/records', { employeeId: eva, courseId: c.id, completedDate: dayOffset(-340) }).expect(201)).body; expect(rec.expiresOn > dayOffset(0)).toBe(true);
    const comp = (await api('get', 'hcm/talent/training/compliance?days=60').expect(200)).body;
    expect(comp.missing.find((m: { employee_id: string }) => m.employee_id === eva)).toBeUndefined(); expect(comp.expiring.map((x: { employee_id: string }) => x.employee_id)).toEqual([eva]); // only the latest completion counts
    expect((await api('get', `hcm/talent/training/employees/${eva}/records`).expect(200)).body).toHaveLength(2);
    await expect(ctx.pool.query(`DELETE FROM hcm_training_records`)).rejects.toThrow(/append-only/);
  });

  it('requires permissions, isolates companies and audits changes', async () => {
    await api('get', 'hcm/talent/requisitions', undefined, empTok).expect(403); await api('post', 'hcm/talent/training/courses', { code: 'X', name: 'X' }, empTok).expect(403);
    expect((await api('get', 'hcm/talent/requisitions', undefined, admin, c2).expect(200)).body).toEqual([]); expect((await api('get', `hcm/talent/requisitions/${req}/applications`, undefined, admin, c2).expect(200)).body).toEqual([]);
    await api('post', `hcm/talent/performance/cycles/${cycle}/close`, undefined, admin, c2).expect(409);
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity IN ('hcm_application', 'hcm_review', 'hcm_training_record', 'hcm_onboarding_task')`)).rows[0].n).toBeGreaterThanOrEqual(10);
  });
});
