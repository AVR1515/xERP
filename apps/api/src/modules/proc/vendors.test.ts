import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { computeScore } from './vendor-rules';

describe('vendor score rules', () => {
  it('weights the available components and rescales when some are missing', () => {
    expect(computeScore({ onTimePct: 100, fillPct: 100, returnPct: 0, priceVarPct: 0, ratingAvg: 5 })).toMatchObject({ score: 100, grade: 'A' });
    expect(computeScore({ onTimePct: 50, fillPct: 100, returnPct: 20, priceVarPct: null, ratingAvg: null })).toMatchObject({ score: 50, grade: 'D', components: { delivery: 50, fill: 100, quality: 0, price: null, rating: null } });
    expect(computeScore({ onTimePct: null, fillPct: null, returnPct: null, priceVarPct: null, ratingAvg: null })).toEqual({ score: null, grade: null, components: { delivery: null, fill: null, quality: null, price: null, rating: null } });
  });
  it('maps scores to grades and clamps components', () => {
    expect(computeScore({ onTimePct: 80, fillPct: null, returnPct: null, priceVarPct: null, ratingAvg: null }).grade).toBe('B');
    expect(computeScore({ onTimePct: 65, fillPct: null, returnPct: null, priceVarPct: null, ratingAvg: null }).grade).toBe('C');
    expect(computeScore({ onTimePct: null, fillPct: null, returnPct: 50, priceVarPct: 50, ratingAvg: 1 })).toMatchObject({ score: 0, grade: 'D' });
  });
});

describe('vendor evaluation and supplier portal', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let c1: string, c2: string, admin: string, vA: string, vB: string, prod: string, tokA: string, tokB: string, tokNone: string, uA: string, uB: string;
  const http = () => request(app.getHttpServer());
  const call = (m: 'get' | 'post' | 'put' | 'delete', path: string, tok: string, body?: object, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${tok}`, 'X-Company-Id': co }).send(body);
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, co = c1) => call(m, path, admin, body, co);
  const msg = (b: { error: { message: unknown } }) => JSON.stringify(b.error.message);
  const future = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const win = 'from=2000-01-01&to=2100-01-01';

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    const fy = (await api('post', 'gl/fiscal-years', { startYear: new Date().getFullYear() }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('post', 'inv/gl/setup').expect(201);
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    prod = (await api('post', 'catalog/products', { sku: 'W1', name: 'Widget', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    await api('put', `inv/valuation/${prod}`, { method: 'fifo' }).expect(200);
    await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201);
    vA = (await api('post', 'parties', { code: 'VA', legalName: 'Vendor A', isSupplier: true }).expect(201)).body.id;
    vB = (await api('post', 'parties', { code: 'VB', legalName: 'Vendor B', isSupplier: true }).expect(201)).body.id;
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'portal', name: 'portal' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['proc.portal.use'] }).expect(200);
    const mk = async (n: string) => {
      const u = (await http().post('/api/v1/iam/users').set(h).send({ email: `${n}@test.local`, fullName: n, password: 'User-Password-123' }).expect(201)).body;
      await http().put(`/api/v1/iam/users/${u.id}/roles`).set(h).send({ roleIds: [role] }).expect(200);
      return { id: u.id as string, tok: (await http().post('/api/v1/auth/login').send({ email: `${n}@test.local`, password: 'User-Password-123' }).expect(201)).body.accessToken as string };
    };
    const a = await mk('pa'), b = await mk('pb'), n = await mk('pn');
    uA = a.id; uB = b.id; tokA = a.tok; tokB = b.tok; tokNone = n.tok;
  });
  afterAll(async () => { await ctx.close(); });

  it('links users to suppliers; unlinked or unprivileged accounts get nothing', async () => {
    await call('get', 'proc/portal/me', tokA).expect(403); // not linked yet
    await api('post', 'proc/portal/users', { userId: uA, vendorId: '00000000-0000-4000-8000-000000000000' }).expect(400);
    await api('post', 'proc/portal/users', { userId: uA, vendorId: vA }).expect(201);
    await api('post', 'proc/portal/users', { userId: uB, vendorId: vB }).expect(201);
    expect((await call('get', 'proc/portal/me', tokA).expect(200)).body).toMatchObject({ vendorId: vA, name: 'Vendor A' });
    await call('get', 'proc/portal/me', tokNone).expect(403);
    await call('get', 'proc/portal/users', tokA).expect(403); // portal users cannot administer
    await call('get', 'proc/vendors/scorecards', tokA).expect(403);
    await call('get', 'proc/purchase-orders', tokA).expect(403);
    expect((await api('get', 'proc/portal/users').expect(200)).body).toHaveLength(2);
    await call('get', 'proc/portal/me', tokA, undefined, c2).expect(403); // linked in another company only
  });

  it('shows each supplier only the RFQs it was invited to and hides competing bids', async () => {
    const both = (await api('post', 'proc/rfqs', { title: 'Widgets', vendorIds: [vA, vB], lines: [{ description: 'Widget', qty: '10' }] }).expect(201)).body;
    const onlyB = (await api('post', 'proc/rfqs', { title: 'Secret', vendorIds: [vB], lines: [{ description: 'Gadget', qty: '1' }] }).expect(201)).body;
    expect((await call('get', 'proc/portal/rfqs', tokA).expect(200)).body).toHaveLength(0); // drafts are invisible
    await api('post', `proc/rfqs/${both.id}/send`).expect(201); await api('post', `proc/rfqs/${onlyB.id}/send`).expect(201);
    expect((await call('get', 'proc/portal/rfqs', tokA).expect(200)).body.map((r: { id: string }) => r.id)).toEqual([both.id]);
    await call('get', `proc/portal/rfqs/${onlyB.id}`, tokA).expect(404);
    const line = (await call('get', `proc/portal/rfqs/${both.id}`, tokA).expect(200)).body.lines[0].id;
    await call('post', `proc/portal/rfqs/${both.id}/quote`, tokA, { lines: [{ rfqLineId: line, unitPrice: 'abc' }] }).expect(400);
    await call('post', `proc/portal/rfqs/${onlyB.id}/quote`, tokA, { lines: [{ rfqLineId: line, unitPrice: '5' }] }).expect(404);
    const a = (await call('post', `proc/portal/rfqs/${both.id}/quote`, tokA, { leadTimeDays: 7, lines: [{ rfqLineId: line, unitPrice: '5' }] }).expect(201)).body;
    expect(a.quote).toMatchObject({ total: '50.00' }); expect(a.quote.lines).toHaveLength(1);
    await call('post', `proc/portal/rfqs/${both.id}/quote`, tokB, { lines: [{ rfqLineId: line, unitPrice: '4.5' }] }).expect(201);
    const bView = (await call('get', `proc/portal/rfqs/${both.id}`, tokB).expect(200)).body;
    expect(bView.quote.total).toBe('45.00'); expect(JSON.stringify(bView)).not.toContain('Vendor A');
    expect((await api('get', `proc/rfqs/${both.id}/comparison`).expect(200)).body.vendors).toHaveLength(2); // buyers still compare both bids
  });

  it('lists approved orders for the supplier only and records an acknowledgement', async () => {
    const wh = (await api('get', 'inv/warehouses').expect(200)).body[0].id;
    const draft = (await api('post', 'proc/purchase-orders', { vendorId: vA, warehouseId: wh, orderDate: '2026-01-05', expectedDate: '2026-01-10', lines: [{ productId: prod, qty: '10', unitPrice: '5' }] }).expect(201)).body;
    expect((await call('get', 'proc/portal/orders', tokA).expect(200)).body).toHaveLength(0); // draft orders are not shown
    const po = (await api('post', `proc/purchase-orders/${draft.id}/submit`).expect(201)).body;
    const list = (await call('get', 'proc/portal/orders', tokA).expect(200)).body;
    expect(list).toHaveLength(1); expect(list[0]).toMatchObject({ id: po.id, ack_status: null });
    await call('get', `proc/portal/orders/${po.id}`, tokB).expect(404);
    await call('post', `proc/portal/orders/${po.id}/acknowledge`, tokA, { status: 'rejected' }).expect(400); // reason required
    await call('post', `proc/portal/orders/${po.id}/acknowledge`, tokB, { status: 'accepted' }).expect(404);
    const ack = (await call('post', `proc/portal/orders/${po.id}/acknowledge`, tokA, { status: 'accepted', promisedDate: '2026-01-12', note: 'Ships Monday' }).expect(201)).body;
    expect(ack).toMatchObject({ ack_status: 'accepted', ack_note: 'Ships Monday' }); expect(ack.lines).toHaveLength(1);
    expect((await call('get', 'proc/portal/invoices', tokA).expect(200)).body).toEqual([]);
    expect((await call('get', 'proc/portal/orders', tokB).expect(200)).body).toHaveLength(0);
  });

  it('scores a vendor from deliveries, fill rate and returns, adds ratings, and ranks vendors', async () => {
    const wh = (await api('get', 'inv/warehouses').expect(200)).body[0].id;
    const po1 = (await call('get', 'proc/portal/orders', tokA).expect(200)).body[0].id;
    const l1 = (await call('get', `proc/portal/orders/${po1}`, tokA).expect(200)).body.lines[0].id;
    await api('post', 'proc/receipts', { poId: po1, lines: [{ poLineId: l1, qty: '10' }] }).expect(201); // due 2026-01-10, received today: late
    const d2 = (await api('post', 'proc/purchase-orders', { vendorId: vA, warehouseId: wh, expectedDate: future, lines: [{ productId: prod, qty: '10', unitPrice: '5' }] }).expect(201)).body;
    const po2 = (await api('post', `proc/purchase-orders/${d2.id}/submit`).expect(201)).body;
    const r2 = (await api('post', 'proc/receipts', { poId: po2.id, lines: [{ poLineId: po2.lines[0].id, qty: '5' }] }).expect(201)).body; // on time
    const rl = (await api('get', `proc/receipts/${r2.id}`).expect(200)).body.lines[0].id;
    await api('post', 'proc/returns', { receiptId: r2.id, reason: 'Damaged', lines: [{ receiptLineId: rl, qty: '3' }] }).expect(201);
    const s = (await api('get', `proc/vendors/${vA}/scorecard?${win}`).expect(200)).body;
    expect(s.metrics).toMatchObject({ onTimePct: 50, fillPct: 100, returnPct: 20, priceVarPct: null, ratingAvg: null });
    expect(s).toMatchObject({ score: 50, grade: 'D', orders: 2, returns: 1, name: 'Vendor A', spend: '100.00' });
    await api('post', `proc/vendors/${vA}/ratings`, { quality: 6, delivery: 5, price: 5, service: 5 }).expect(400);
    await api('post', `proc/vendors/${vA}/ratings`, { quality: 0, delivery: 5, price: 5, service: 5 }).expect(400);
    await api('post', `proc/vendors/${vA}/ratings`, { quality: 5, delivery: 5, price: 5, service: 5, comment: 'Great communication' }).expect(201);
    await api('post', `proc/vendors/${vB}/ratings`, { quality: 3, delivery: 3, price: 3, service: 3 }).expect(201);
    expect((await api('get', `proc/vendors/${vA}/ratings`).expect(200)).body).toHaveLength(1);
    const s2 = (await api('get', `proc/vendors/${vA}/scorecard?${win}`).expect(200)).body;
    expect(s2.metrics.ratingAvg).toBe(5); expect(s2.score).toBe(58.8);
    const rank = (await api('get', `proc/vendors/scorecards?${win}`).expect(200)).body;
    expect(rank.map((r: { name: string; score: number }) => [r.name, r.score])).toEqual([['Vendor A', 58.8], ['Vendor B', 50]]);
    await api('get', `proc/vendors/${vA}/scorecard?from=bad`).expect(400);
    await api('get', `proc/vendors/${vA}/scorecard`, undefined, c2).expect(404);
    expect(msg((await api('post', `proc/vendors/${vA}/ratings`, { quality: 5, delivery: 5, price: 5, service: 5 }, c2).expect(404)).body)).toMatch(/Vendor not found/);
  });

  it('unlinking cuts access', async () => {
    await api('delete', `proc/portal/users/${uA}`).expect(200);
    await call('get', 'proc/portal/orders', tokA).expect(403);
    await api('delete', `proc/portal/users/${uA}`).expect(404);
  });
});
