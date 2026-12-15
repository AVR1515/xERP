import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { ApprovalsService, type Decision } from './approvals.service';

const PW = 'User-Password-123';
const REC = (n: number) => `0190a1b2-0000-7000-8000-${String(n).padStart(12, '0')}`;

describe('approval workflows', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let svc: ApprovalsService;
  let c1: string;
  let c2: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  let roleManagers: string;
  const http = () => request(app.getHttpServer());
  const as = (who: string, c = c1) => ({ Authorization: `Bearer ${tok[who]}`, 'X-Company-Id': c });
  const decisions: Decision[] = [];

  async function makeUser(name: string, perms: string[], roleCode = name) {
    const h = { Authorization: `Bearer ${tok.admin}` };
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: roleCode, name: roleCode }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: perms }).expect(200);
    const u = (await http().post('/api/v1/iam/users').set(h).send({ email: `${name}@test.local`, fullName: name, password: PW }).expect(201)).body;
    await http().put(`/api/v1/iam/users/${u.id}/roles`).set(h).send({ roleIds: [role] }).expect(200);
    tok[name] = (await http().post('/api/v1/auth/login').send({ email: `${name}@test.local`, password: PW }).expect(201)).body.accessToken;
    id[name] = u.id;
    return role as string;
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    svc = app.get(ApprovalsService);
    svc.onDecision((d) => { decisions.push(d); });
    tok.admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${tok.admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    const base = ['workflow.requests.submit', 'workflow.requests.read'];
    await makeUser('requester', base);
    roleManagers = await makeUser('mgr1', base, 'managers');
    await makeUser('mgr2', base, 'managers2');
    await http().put(`/api/v1/iam/users/${id.mgr2}/roles`).set(h).send({ roleIds: [roleManagers] }).expect(200); // mgr2 holds the "managers" role only
    await makeUser('director', base);
    await makeUser('backup', base);
    await makeUser('outsider', base);
    await http().put(`/api/v1/iam/users/${id.outsider}/roles`).set(h).send({ assignments: [{ roleId: roleManagers, companyId: c2 }] }).expect(200);
  });
  afterAll(async () => { await ctx.close(); });

  it('configures amount-based policies and validates them', async () => {
    const steps = [{ name: 'Manager', approverType: 'role', approverId: roleManagers }, { name: 'Director', approverType: 'user', approverId: id.director }];
    await http().post('/api/v1/approvals/policies').set(as('admin')).send({ entityType: 'purchase_order', name: 'Large', minAmount: '1000', steps }).expect(201);
    await http().post('/api/v1/approvals/policies').set(as('admin')).send({ entityType: 'purchase_order', name: 'Small', maxAmount: '999.9999', steps: [steps[0]] }).expect(201);
    await http().post('/api/v1/approvals/policies').set(as('admin')).send({ entityType: 'purchase_order', name: 'Bad', steps: [] }).expect(400);
    await http().post('/api/v1/approvals/policies').set(as('admin')).send({ entityType: 'purchase_order', name: 'Ghost', steps: [{ name: 'x', approverType: 'user', approverId: REC(99) }] }).expect(400);
    await http().post('/api/v1/approvals/policies').set(as('admin')).send({ entityType: 'purchase_order', name: 'Esc', minAmount: '5', maxAmount: '1', steps }).expect(400);
    expect((await http().get('/api/v1/approvals/policies?entityType=purchase_order').set(as('admin')).expect(200)).body).toHaveLength(2);
    await http().post('/api/v1/approvals/policies').set(as('requester')).send({ entityType: 'x1', name: 'n', steps }).expect(403);
  });

  it('routes a large request through both steps and reports the outcome', async () => {
    const req = (await http().post('/api/v1/approvals/requests').set(as('requester')).send({ entityType: 'purchase_order', entityId: REC(1), amount: '2500.50', summary: 'PO-1' }).expect(201)).body;
    expect(req.steps.map((s: { status: string }) => s.status)).toEqual(['pending', 'waiting']);
    await http().post('/api/v1/approvals/requests').set(as('requester')).send({ entityType: 'purchase_order', entityId: REC(1), amount: '2500' }).expect(409); // already open
    await http().post(`/api/v1/approvals/requests/${req.id}/approve`).set(as('requester')).send({}).expect(403); // cannot self-approve
    await http().post(`/api/v1/approvals/requests/${req.id}/approve`).set(as('backup')).send({}).expect(403); // not an approver
    await http().post(`/api/v1/approvals/requests/${req.id}/approve`).set(as('outsider')).send({}).expect(403); // role held only in another company
    await http().post(`/api/v1/approvals/requests/${req.id}/approve`).set(as('director')).send({}).expect(403); // director is step 2
    expect((await http().get('/api/v1/approvals/inbox').set(as('mgr2')).expect(200)).body.map((x: { id: string }) => x.id)).toEqual([req.id]); // role holder sees it
    expect((await http().get('/api/v1/approvals/inbox').set(as('director')).expect(200)).body).toEqual([]);
    const mid = (await http().post(`/api/v1/approvals/requests/${req.id}/approve`).set(as('mgr2')).send({ comment: 'ok' }).expect(201)).body;
    expect(mid.status).toBe('pending');
    expect(mid.current_step).toBe(2);
    expect((await http().get('/api/v1/approvals/inbox').set(as('director')).expect(200)).body).toHaveLength(1);
    const done = (await http().post(`/api/v1/approvals/requests/${req.id}/approve`).set(as('director')).send({}).expect(201)).body;
    expect(done.status).toBe('approved');
    expect(done.history.map((h: { action: string }) => h.action)).toEqual(['submitted', 'approved', 'approved']);
    await http().post(`/api/v1/approvals/requests/${req.id}/approve`).set(as('director')).send({}).expect(409);
    expect(decisions.at(-1)).toMatchObject({ entityId: REC(1), status: 'approved' });
    // requester was notified, approver was asked
    expect((await http().get('/api/v1/notifications').set(as('requester')).expect(200)).body.items[0].type).toBe('approval.approved');
    expect((await http().get('/api/v1/notifications').set(as('mgr1')).expect(200)).body.items[0].type).toBe('approval.requested');
  });

  it('applies the small-amount policy, supports rejection with a mandatory reason, and cancel', async () => {
    const small = (await http().post('/api/v1/approvals/requests').set(as('requester')).send({ entityType: 'purchase_order', entityId: REC(2), amount: '10' }).expect(201)).body;
    expect(small.steps).toHaveLength(1);
    await http().post(`/api/v1/approvals/requests/${small.id}/reject`).set(as('mgr1')).send({}).expect(400);
    const rej = (await http().post(`/api/v1/approvals/requests/${small.id}/reject`).set(as('mgr1')).send({ comment: 'Over budget' }).expect(201)).body;
    expect(rej.status).toBe('rejected');
    expect(decisions.at(-1)).toMatchObject({ entityId: REC(2), status: 'rejected' });
    // resubmission after rejection is allowed
    const again = (await http().post('/api/v1/approvals/requests').set(as('requester')).send({ entityType: 'purchase_order', entityId: REC(2), amount: '10' }).expect(201)).body;
    await http().post(`/api/v1/approvals/requests/${again.id}/cancel`).set(as('mgr1')).send({}).expect(403);
    expect((await http().post(`/api/v1/approvals/requests/${again.id}/cancel`).set(as('requester')).send({}).expect(201)).body.status).toBe('cancelled');
    expect((await http().get(`/api/v1/approvals/records/purchase_order/${REC(2)}`).set(as('admin')).expect(200)).body).toHaveLength(2);
    await http().post('/api/v1/approvals/requests').set(as('requester')).send({ entityType: 'unknown_thing', entityId: REC(3) }).expect(409); // no policy
    await http().get(`/api/v1/approvals/requests/${again.id}`).set(as('admin', c2)).expect(404); // other company
  });

  it('lets a delegate act while the delegation is active, and not after it is revoked', async () => {
    const h = { Authorization: `Bearer ${tok.mgr1}`, 'X-Company-Id': c1 };
    const d = (await http().post('/api/v1/approvals/delegations').set(h).send({ toUser: id.backup, startsOn: '2020-01-01', endsOn: '2999-12-31' }).expect(201)).body;
    await http().post('/api/v1/approvals/delegations').set(h).send({ toUser: id.mgr1, startsOn: '2020-01-01', endsOn: '2021-01-01' }).expect(400);
    await http().post('/api/v1/approvals/delegations').set(h).send({ toUser: id.backup, startsOn: '2022-01-01', endsOn: '2021-01-01' }).expect(400);
    // the request is addressed to the role; mgr1 is a holder, backup acts as mgr1's delegate
    const r = (await http().post('/api/v1/approvals/requests').set(as('requester')).send({ entityType: 'purchase_order', entityId: REC(4), amount: '5' }).expect(201)).body;
    expect((await http().get('/api/v1/approvals/inbox').set(as('backup')).expect(200)).body).toHaveLength(1);
    await http().delete(`/api/v1/approvals/delegations/${d.id}`).set(as('backup')).expect(404); // only the delegator revokes
    await http().delete(`/api/v1/approvals/delegations/${d.id}`).set(h).expect(200);
    await http().post(`/api/v1/approvals/requests/${r.id}/approve`).set(as('backup')).send({}).expect(403);
    await http().post(`/api/v1/approvals/requests/${r.id}/approve`).set(as('mgr1')).send({}).expect(201);
  });

  it('escalates overdue steps once and lets the escalation target decide', async () => {
    const h = { Authorization: `Bearer ${tok.admin}` };
    await http().post('/api/v1/approvals/policies').set(h).set('X-Company-Id', c1).send({
      entityType: 'expense', name: 'Expense', steps: [{ name: 'Manager', approverType: 'user', approverId: id.mgr1, escalateAfterHours: 24, escalateToUser: id.director }],
    }).expect(201);
    const r = (await http().post('/api/v1/approvals/requests').set(as('requester')).send({ entityType: 'expense', entityId: REC(5), amount: '40' }).expect(201)).body;
    expect(await svc.escalateOverdue()).toBe(0); // not due yet
    await http().post(`/api/v1/approvals/requests/${r.id}/approve`).set(as('director')).send({}).expect(403);
    await ctx.pool.query("UPDATE wf_request_steps SET due_at = now() - interval '1 minute' WHERE request_id = $1", [r.id]);
    expect(await svc.escalateOverdue()).toBe(1);
    expect(await svc.escalateOverdue()).toBe(0); // only once
    expect((await http().get(`/api/v1/approvals/requests/${r.id}`).set(as('admin')).expect(200)).body.history.map((x: { action: string }) => x.action)).toContain('escalated');
    expect((await http().get('/api/v1/notifications').set(as('director')).expect(200)).body.items[0].type).toBe('approval.escalated');
    expect((await http().post(`/api/v1/approvals/requests/${r.id}/approve`).set(as('director')).send({}).expect(201)).body.status).toBe('approved');
  });
});
