import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { dayTotalOk, earnedValue, nextWbs, percentComplete, rollup, timeInvoiceLines, withinContract } from './prj-rules';

describe('Project rules', () => {
  it('numbers the WBS', () => {
    expect(nextWbs(null, [])).toBe('1'); expect(nextWbs(null, ['1', '2', '10'])).toBe('11'); expect(nextWbs('1', ['1.1', '1.2'])).toBe('1.3'); expect(nextWbs('2.1', [])).toBe('2.1.1');
  });
  it('rolls hours and progress up the tree and computes completion', () => {
    const t = [{ id: 'a', parentId: null, kind: 'task' as const, plannedHours: '0', progress: 0 }, { id: 'a1', parentId: 'a', kind: 'task' as const, plannedHours: '8', progress: 100 }, { id: 'a2', parentId: 'a', kind: 'task' as const, plannedHours: '4', progress: 50 }, { id: 'b', parentId: null, kind: 'task' as const, plannedHours: '8', progress: 25 }, { id: 'm', parentId: null, kind: 'milestone' as const, plannedHours: '0', progress: 100 }];
    const r = rollup(t); expect(r.get('a')).toEqual({ plannedHours: '12.00', progress: 83 }); expect(r.get('b')).toEqual({ plannedHours: '8.00', progress: 25 }); expect(percentComplete(t)).toBe(60);
    expect(percentComplete([])).toBe(0);
  });
  it('computes earned value, daily limits, invoice lines and contract cap', () => {
    expect(earnedValue('1000.00', 60, '660.00')).toEqual({ earned: '600.00', variance: '-60.00', cpi: '0.91', estimateAtCompletion: '1100.00' }); expect(earnedValue('1000', 50, '0')).toMatchObject({ cpi: null, estimateAtCompletion: null });
    expect(dayTotalOk(['8', '8'], '8')).toBe(true); expect(dayTotalOk(['8', '8'], '8.01')).toBe(false);
    const inv = timeInvoiceLines([{ resourceId: 'r1', resource: 'ANA', hours: '6.00', billRate: '100.00' }, { resourceId: 'r1', resource: 'ANA', hours: '3.50', billRate: '100.00' }, { resourceId: 'r1', resource: 'ANA', hours: '1.00', billRate: '120.00' }], [{ description: 'Licence', amount: '120.00' }]);
    expect(inv.lines.map((l) => `${l.quantity}x${l.unitPrice}=${l.amount}`)).toEqual(['9.50x100.00=950.00', '1.00x120.00=120.00', '1x120.00=120.00']); expect(inv.total).toBe('1190.00');
    expect(withinContract('10000', '4000', '6000')).toBe(true); expect(withinContract('10000', '4000', '6000.01')).toBe(false);
  });
});

describe('Projects API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, c1: string, c2: string, cust: string, rev: string, r1: string, r2: string, proj: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const msg = (r: { body: { error: { message: string } } }) => r.body.error.message;
  const task: Record<string, string> = {};
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'P1', name: 'Prj One' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'P2', name: 'Prj Two' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    rev = (await api('get', 'gl/accounts').expect(200)).body.find((a: { code: string }) => a.code === '4100').id;
    cust = (await api('post', 'parties', { code: 'C1', legalName: 'Client Corp', isCustomer: true }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('manages resources with rates', async () => {
    r1 = (await api('post', 'prj/resources', { code: 'ANA', name: 'Ana', costRate: '40', billRate: '100' }).expect(201)).body.id;
    r2 = (await api('post', 'prj/resources', { code: 'BOB', name: 'Bob', costRate: '60', billRate: '150' }).expect(201)).body.id;
    await api('post', 'prj/resources', { code: 'ANA', name: 'dup' }).expect(409);
    await api('post', 'prj/resources', { code: 'X', name: 'x', employeeId: '019a0000-0000-7000-8000-000000000000' }).expect(400);
    expect((await api('get', 'prj/resources', undefined, admin, c2).expect(200)).body).toEqual([]);
  });
  it('validates projects and builds the WBS', async () => {
    await api('post', 'prj/projects', { name: 'No customer' }).expect(400);
    await api('post', 'prj/projects', { name: 'Fixed no value', customerId: cust, billingType: 'fixed' }).expect(400);
    proj = (await api('post', 'prj/projects', { name: 'Website', customerId: cust, billingType: 'time_materials', budgetHours: '20', budgetCost: '1000', revenueAccountId: rev }).expect(201)).body.id;
    const add = async (key: string, body: object) => { const t = (await api('post', `prj/projects/${proj}/tasks`, body).expect(201)).body; task[key] = t.id; return t; };
    await add('design', { name: 'Design' }); expect((await add('wire', { name: 'Wireframes', parentId: task.design, plannedHours: '8' })).wbs).toBe('1.1'); expect((await add('mock', { name: 'Mockups', parentId: task.design, plannedHours: '4' })).wbs).toBe('1.2');
    expect((await add('build', { name: 'Build', plannedHours: '8' })).wbs).toBe('2'); expect((await add('golive', { name: 'Go-live', kind: 'milestone' })).wbs).toBe('3');
    await api('post', `prj/projects/${proj}/tasks`, { name: 'Child of milestone', parentId: task.golive }).expect(400);
    await api('post', `prj/projects/${proj}/tasks`, { name: 'Hours on milestone', kind: 'milestone', plannedHours: '2' }).expect(400);
    const tree = (await api('get', `prj/projects/${proj}/tasks`).expect(200)).body; expect(tree.map((t: { wbs: string; depth: number }) => `${t.wbs}:${t.depth}`)).toEqual(['1:0', '1.1:1', '1.2:1', '2:0', '3:0']); expect(tree[0]).toMatchObject({ rollupHours: '12.00' });
    await api('put', `prj/tasks/${task.design}`, { progress: 50 }).expect(409); // parent progress comes from children
    await api('get', `prj/projects/${proj}/tasks`, undefined, admin, c2).expect(404);
  });
  it('logs time with rate snapshots, daily limits and an approval flow', async () => {
    const log = (o: object, st = 201) => api('post', 'prj/time', { projectId: proj, workDate: '2026-03-02', ...o }).expect(st);
    expect(msg(await log({ taskId: task.wire, resourceId: r1, hours: '6' }, 409))).toMatch(/active project/);
    await api('put', `prj/projects/${proj}`, { status: 'active' }).expect(200);
    const e1 = (await log({ taskId: task.wire, resourceId: r1, hours: '6', description: 'Layouts' })).body; expect(e1).toMatchObject({ status: 'draft', cost_rate: '40.00', bill_rate: '100.00', billable: true });
    const e2 = (await log({ taskId: task.mock, resourceId: r1, hours: '3', workDate: '2026-03-03' })).body; const e3 = (await log({ taskId: task.build, resourceId: r2, hours: '5' })).body;
    await log({ taskId: task.wire, resourceId: r1, hours: '19' }, 409); // 6 + 19 > 24 on the same day
    await log({ taskId: task.design, resourceId: r1, hours: '1' }, 400); await log({ taskId: task.golive, resourceId: r1, hours: '1' }, 400); await log({ taskId: task.wire, resourceId: r1, hours: '25' }, 400);
    await api('put', `prj/resources/${r1}`, { billRate: '110' }).expect(200); // later changes do not touch logged time
    expect((await api('get', `prj/time?projectId=${proj}&status=draft`).expect(200)).body.find((e: { id: string }) => e.id === e1.id).bill_rate).toBe('100.00');
    await api('put', `prj/resources/${r1}`, { billRate: '100' }).expect(200);
    await api('post', 'prj/time/approve', { ids: [e1.id] }).expect(409); // must be submitted first
    await api('post', 'prj/time/submit', { ids: [e1.id, e2.id, e3.id] }).expect(201);
    await api('post', 'prj/time/reject', { ids: [e2.id] }).expect(400);
    await api('post', 'prj/time/reject', { ids: [e2.id], reason: 'Wrong task' }).expect(201);
    await api('delete', `prj/time/${e1.id}`).expect(409); // submitted entries stay
    await api('post', 'prj/time/approve', { ids: [e1.id, e3.id] }).expect(201);
    await api('post', 'prj/time/submit', { ids: [e2.id] }).expect(201); await api('post', 'prj/time/approve', { ids: [e2.id] }).expect(201);
    await api('post', 'prj/time/approve', { ids: [e2.id] }).expect(409);
    await api('post', 'prj/time/approve', { ids: [e1.id] }, admin, c2).expect(404);
  });
  it('tracks budget, completion and earned value', async () => {
    await api('put', `prj/tasks/${task.wire}`, { status: 'done' }).expect(200); await api('put', `prj/tasks/${task.mock}`, { progress: 50 }).expect(200); await api('put', `prj/tasks/${task.build}`, { progress: 25 }).expect(200);
    const s = (await api('get', `prj/projects/${proj}/summary`).expect(200)).body;
    expect(s).toMatchObject({ percentComplete: 60, plannedHours: '20.00', actualHours: '14.00', pendingHours: '0.00', actualCost: '660.00', earned: '600.00', variance: '-60.00', cpi: '0.91', estimateAtCompletion: '1100.00', billed: '0.00', unbilledTime: '1650.00', hoursVariance: '6.00' });
    expect((await api('get', `prj/projects/${proj}/tasks`).expect(200)).body.find((t: { wbs: string }) => t.wbs === '1')).toMatchObject({ rollupProgress: 83, status: 'todo' });
  });
  it('bills approved time and billable costs into a draft AR invoice', async () => {
    await api('post', `prj/projects/${proj}/costs`, { costDate: '2026-03-04', description: 'Stock photos licence', amount: '120', billable: true }).expect(201);
    await api('post', `prj/projects/${proj}/costs`, { costDate: '2026-03-04', description: 'Internal tooling', amount: '30' }).expect(201); // not billable
    const b = (await api('post', `prj/projects/${proj}/bill-time`, { docDate: '2026-03-31' }).expect(201)).body; expect(b).toMatchObject({ total: '1770.00', entries: 3, costs: 1 });
    const inv = (await api('get', `ar/documents/${b.arDocumentId}`).expect(200)).body; expect(inv).toMatchObject({ customer_id: cust, status: 'draft', kind: 'invoice' }); expect(Number(inv.subtotal)).toBe(1770); expect(inv.lines).toHaveLength(3);
    expect(msg(await api('post', `prj/projects/${proj}/bill-time`, { docDate: '2026-03-31' }).expect(409))).toMatch(/no approved billable time/);
    const s = (await api('get', `prj/projects/${proj}/summary`).expect(200)).body; expect(s).toMatchObject({ billed: '1770.00', unbilledTime: '0.00', actualCost: '810.00' });
    expect((await api('get', `prj/projects/${proj}/invoices`).expect(200)).body).toHaveLength(1);
    expect((await api('get', `prj/time?projectId=${proj}&status=invoiced`).expect(200)).body).toHaveLength(3);
    await api('put', `prj/tasks/${task.wire}`, { name: 'Wireframes v2' }).expect(200);
    await api('delete', `prj/tasks/${task.wire}`).expect(409); await api('delete', `prj/tasks/${task.golive}`).expect(200);
    await api('put', `prj/projects/${proj}`, { billingType: 'fixed' }).expect(409);
  });
  it('closes a project only when no time is pending', async () => {
    const e = (await api('post', 'prj/time', { projectId: proj, taskId: task.build, resourceId: r2, workDate: '2026-03-10', hours: '2' }).expect(201)).body;
    expect(msg(await api('put', `prj/projects/${proj}`, { status: 'completed' }).expect(409))).toMatch(/pending time/);
    await api('delete', `prj/time/${e.id}`).expect(200);
    await api('put', `prj/projects/${proj}`, { status: 'completed' }).expect(200);
    await api('put', `prj/projects/${proj}`, { name: 'Renamed' }).expect(409); await api('post', `prj/projects/${proj}/tasks`, { name: 'late' }).expect(409);
  });
  it('bills fixed-price milestones once and within the contract', async () => {
    const fx = (await api('post', 'prj/projects', { name: 'Fixed build', customerId: cust, billingType: 'fixed', contractValue: '10000', revenueAccountId: rev, status: 'planning' }).expect(201)).body.id;
    await api('post', `prj/projects/${fx}/tasks`, { name: 'No amount', kind: 'milestone' }).expect(400);
    const m1 = (await api('post', `prj/projects/${fx}/tasks`, { name: 'Kick-off', kind: 'milestone', billingAmount: '4000' }).expect(201)).body.id; const m2 = (await api('post', `prj/projects/${fx}/tasks`, { name: 'Delivery', kind: 'milestone', billingAmount: '7000' }).expect(201)).body.id;
    await api('post', `prj/tasks/${m1}/bill-milestone`, { docDate: '2026-04-01' }).expect(409); // not done yet
    await api('put', `prj/tasks/${m1}`, { status: 'done' }).expect(200);
    const b = (await api('post', `prj/tasks/${m1}/bill-milestone`, { docDate: '2026-04-01' }).expect(201)).body; expect(b.total).toBe('4000.00');
    await api('post', `prj/tasks/${m1}/bill-milestone`, { docDate: '2026-04-01' }).expect(409);
    await api('put', `prj/tasks/${m2}`, { status: 'done' }).expect(200);
    expect(msg(await api('post', `prj/tasks/${m2}/bill-milestone`, { docDate: '2026-04-02' }).expect(409))).toMatch(/exceed the contract/);
    await api('post', `prj/projects/${fx}/bill-time`, { docDate: '2026-04-02' }).expect(409);
    const s = (await api('get', `prj/projects/${fx}/summary`).expect(200)).body; expect(s).toMatchObject({ billed: '4000.00', earnedRevenue: '0.00', overBilled: true });
    await api('post', `prj/tasks/${m1}/bill-milestone`, { docDate: '2026-04-01' }, admin, c2).expect(404);
    await http().get('/api/v1/prj/projects').set({ 'X-Company-Id': c1 }).expect(401);
  });
});
