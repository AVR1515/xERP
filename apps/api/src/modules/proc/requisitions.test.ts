import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { lineAmount, submitErrors, total } from './requisition-rules';

describe('requisition rules', () => {
  it('computes exact half-even amounts and totals', () => {
    expect(lineAmount('3', '0.335')).toBe('1.00'); // 1.005 → half-even
    expect(lineAmount('1.5', '10.10')).toBe('15.15');
    expect(total(['0.10', '0.20'])).toBe('0.30');
  });
  it('requires lines and a future required date', () => {
    expect(submitErrors([], null, '2026-05-01')).toEqual(['Add at least one line']);
    expect(submitErrors([{ description: 'x', qty: '1' }], '2026-04-30', '2026-05-01')).toEqual(['The required date is in the past']);
    expect(submitErrors([{ description: 'x', qty: '1' }], '2026-05-01', '2026-05-01')).toEqual([]);
  });
});

describe('purchase requisitions', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let c1: string, c2: string, admin: string, adminId: string, req1: string, req2: string, ea: string, widget: string, vendor: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'patch', path: string, body?: object, tok = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${tok}`, 'X-Company-Id': co }).send(body);
  const mk = async (lines: object[] = [{ productId: widget, qty: '4', estUnitPrice: '12.50' }], extra: object = {}, tok = req1) => (await api('post', 'proc/requisitions', { justification: 'Restock', lines, ...extra }, tok).expect(201)).body;
  const future = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    adminId = (await http().get('/api/v1/auth/me').set(h).expect(200)).body.id;
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'requester', name: 'requester' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['proc.requisitions.read', 'proc.requisitions.create', 'workflow.requests.submit', 'workflow.requests.read'] }).expect(200);
    const tokens: string[] = [];
    for (const n of ['one', 'two']) {
      const u = (await http().post('/api/v1/iam/users').set(h).send({ email: `${n}@test.local`, fullName: n, password: 'User-Password-123' }).expect(201)).body;
      await http().put(`/api/v1/iam/users/${u.id}/roles`).set(h).send({ roleIds: [role] }).expect(200);
      tokens.push((await http().post('/api/v1/auth/login').send({ email: `${n}@test.local`, password: 'User-Password-123' }).expect(201)).body.accessToken);
    }
    [req1, req2] = tokens as [string, string];
    ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    widget = (await api('post', 'catalog/products', { sku: 'W1', name: 'Widget', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    vendor = (await api('post', 'parties', { code: 'V1', legalName: 'Vendor One', isSupplier: true }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('creates a numbered draft with exact totals, defaulting description and unit from the product', async () => {
    const r = await mk([{ productId: widget, qty: '4', estUnitPrice: '12.50', suggestedVendorId: vendor }, { description: 'Consulting hours', qty: '2.5', estUnitPrice: '33.333' }]);
    expect(r).toMatchObject({ status: 'draft', total: '133.33', currency: 'USD' });
    expect(r.number).toMatch(/^PR-\d{4}-00001$/);
    expect(r.lines[0]).toMatchObject({ description: 'Widget', uom: 'EA', est_amount: '50.00', vendor_name: 'Vendor One' });
    expect(r.lines[1]).toMatchObject({ est_amount: '83.33', product_id: null });
    expect((await mk()).number).toMatch(/00002$/);
    await api('post', 'proc/requisitions', { lines: [{ qty: '1' }] }, req1).expect(400); // neither product nor description
    await api('post', 'proc/requisitions', { lines: [] }, req1).expect(400);
    await api('post', 'proc/requisitions', { lines: [{ productId: widget, qty: '0' }] }, req1).expect(400);
  });

  it('only the requester edits and submits; without a policy the requisition is approved at once', async () => {
    const r = await mk();
    await api('patch', `proc/requisitions/${r.id}`, { justification: 'x', version: r.version }, req2).expect(403);
    await api('post', `proc/requisitions/${r.id}/submit`, undefined, req2).expect(403);
    const edited = (await api('patch', `proc/requisitions/${r.id}`, { lines: [{ productId: widget, qty: '10', estUnitPrice: '2' }], version: r.version }, req1).expect(200)).body;
    expect(edited.total).toBe('20.00');
    await api('patch', `proc/requisitions/${r.id}`, { justification: 'stale', version: r.version }, req1).expect(409);
    const sent = (await api('post', `proc/requisitions/${r.id}/submit`, undefined, req1).expect(201)).body;
    expect(sent.status).toBe('approved'); expect(sent.approved_at).toBeTruthy();
    await api('patch', `proc/requisitions/${r.id}`, { justification: 'late', version: sent.version }, req1).expect(409);
    await api('post', `proc/requisitions/${r.id}/submit`, undefined, req1).expect(409);
    const past = await mk([{ productId: widget, qty: '1' }], { requiredDate: future(-3) });
    expect(JSON.stringify((await api('post', `proc/requisitions/${past.id}/submit`, undefined, req1).expect(400)).body)).toMatch(/past/);
  });

  it('routes large requisitions through approval; rejection returns them for correction and resubmission', async () => {
    await api('post', 'approvals/policies', { entityType: 'proc_requisition', name: 'Over 500', minAmount: '500', steps: [{ name: 'Manager', approverType: 'user', approverId: adminId }] }).expect(201);
    const small = await mk([{ productId: widget, qty: '10', estUnitPrice: '49.99' }]);
    expect((await api('post', `proc/requisitions/${small.id}/submit`, undefined, req1).expect(201)).body.status).toBe('approved');
    const big = await mk([{ productId: widget, qty: '100', estUnitPrice: '20' }]);
    const pending = (await api('post', `proc/requisitions/${big.id}/submit`, undefined, req1).expect(201)).body;
    expect(pending.status).toBe('pending_approval'); expect(pending.approval_id).toBeTruthy();
    await api('patch', `proc/requisitions/${big.id}`, { justification: 'x', version: pending.version }, req1).expect(409);
    await api('post', `approvals/requests/${pending.approval_id}/approve`, { comment: 'ok' }).expect(201);
    expect((await api('get', `proc/requisitions/${big.id}`).expect(200)).body).toMatchObject({ status: 'approved' });

    const other = await mk([{ productId: widget, qty: '100', estUnitPrice: '20' }]);
    const p2 = (await api('post', `proc/requisitions/${other.id}/submit`, undefined, req1).expect(201)).body;
    await api('post', `approvals/requests/${p2.approval_id}/reject`, { comment: 'too much' }).expect(201);
    const rej = (await api('get', `proc/requisitions/${other.id}`).expect(200)).body;
    expect(rej.status).toBe('rejected');
    const fixed = (await api('patch', `proc/requisitions/${other.id}`, { lines: [{ productId: widget, qty: '10', estUnitPrice: '20' }], version: rej.version }, req1).expect(200)).body;
    expect(fixed).toMatchObject({ status: 'draft', total: '200.00' });
    expect((await api('post', `proc/requisitions/${other.id}/submit`, undefined, req1).expect(201)).body.status).toBe('approved');
  });

  it('cancels a pending requisition together with its approval request, and blocks cancelling twice', async () => {
    const big = await mk([{ productId: widget, qty: '100', estUnitPrice: '20' }]);
    const pending = (await api('post', `proc/requisitions/${big.id}/submit`, undefined, req1).expect(201)).body;
    await api('post', `proc/requisitions/${big.id}/cancel`, {}, req2).expect(403);
    expect((await api('post', `proc/requisitions/${big.id}/cancel`, { reason: 'not needed' }, req1).expect(201)).body.status).toBe('cancelled');
    expect((await api('get', `approvals/requests/${pending.approval_id}`).expect(200)).body.status).toBe('cancelled');
    await api('post', `proc/requisitions/${big.id}/cancel`, {}, req1).expect(409);
  });

  it('lists with filters and keeps companies isolated', async () => {
    const mine = (await api('get', 'proc/requisitions?mine=true', undefined, req2).expect(200)).body;
    expect(mine).toHaveLength(0);
    expect((await api('get', 'proc/requisitions?status=cancelled').expect(200)).body).toHaveLength(1);
    expect((await api('get', 'proc/requisitions').expect(200)).body.length).toBeGreaterThan(4);
    expect((await api('get', 'proc/requisitions', undefined, admin, c2).expect(200)).body).toHaveLength(0);
    const r = await mk();
    await api('get', `proc/requisitions/${r.id}`, undefined, admin, c2).expect(404);
    await api('get', 'proc/requisitions', undefined, req2).expect(200);
  });
});
