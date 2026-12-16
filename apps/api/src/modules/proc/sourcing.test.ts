import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { compare, receiptStatus, releaseErrors } from './proc-rules';

describe('sourcing rules', () => {
  it('compares bids line by line and finds the cheapest complete bidder', () => {
    const c = compare([{ id: 'l1', qty: '10' }, { id: 'l2', qty: '5' }], [
      { id: 'q1', vendorId: 'v1', lines: [{ rfqLineId: 'l1', unitPrice: '10', leadTimeDays: 5 }, { rfqLineId: 'l2', unitPrice: '20', leadTimeDays: null }] },
      { id: 'q2', vendorId: 'v2', lines: [{ rfqLineId: 'l1', unitPrice: '9', leadTimeDays: null }] },
      { id: 'q3', vendorId: 'v3', lines: [{ rfqLineId: 'l1', unitPrice: '10', leadTimeDays: null }, { rfqLineId: 'l2', unitPrice: '18', leadTimeDays: null }] },
    ]);
    expect(c.lines[0]!.lowestUnitPrice).toBe('9.000000');
    expect(c.lines[0]!.bids.filter((b) => b.lowest).map((b) => b.vendorId)).toEqual(['v2']);
    expect(c.lines[1]!.bids.filter((b) => b.lowest).map((b) => b.vendorId)).toEqual(['v3']);
    expect(c.vendors.map((v) => [v.total, v.coversAll])).toEqual([['200.00', true], ['90.00', false], ['190.00', true]]);
    expect(c.cheapestComplete).toBe('q3');
    expect(compare([{ id: 'l1', qty: '1' }], []).cheapestComplete).toBeNull();
  });
  it('validates agreement releases', () => {
    const a = { status: 'active', startDate: '2026-01-01', endDate: '2026-12-31', totalLimit: '1000.00', releasedAmount: '900.00' };
    const l = { productId: 'p', unitPrice: '5.00', maxQty: '100', releasedQty: '90' };
    expect(releaseErrors(a, l, '5', '5', '25.00', '2026-06-01')).toEqual([]);
    expect(releaseErrors(a, l, '20', '5.5', '110.00', '2026-06-01').length).toBe(3);
    expect(releaseErrors({ ...a, status: 'draft' }, l, '1', '5', '5', '2027-01-01')).toEqual(['The agreement is not active', 'The order date is outside the agreement period']);
    expect(releaseErrors(a, undefined, '1', '5', '5', '2026-06-01')).toEqual(['The product is not covered by the agreement']);
  });
  it('derives the order status from receipts', () => {
    expect(receiptStatus([{ qty: '5', receivedQty: '0' }])).toBe('approved');
    expect(receiptStatus([{ qty: '5', receivedQty: '2' }, { qty: '1', receivedQty: '0' }])).toBe('partially_received');
    expect(receiptStatus([{ qty: '5', receivedQty: '5' }, { qty: '1', receivedQty: '1' }])).toBe('received');
  });
});

describe('RFQs, purchase orders and blanket agreements', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let c1: string, c2: string, admin: string, buyer: string, adminId: string, ea: string, pa: string, pb: string, v1: string, v2: string, v3: string, vNon: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'patch', path: string, body?: object, co = c1, tok = admin) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${tok}`, 'X-Company-Id': co }).send(body);
  const msg = (b: { error: { message: unknown } }) => JSON.stringify(b.error.message);
  const future = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
  const approvedReq = async (lines: object[]) => {
    const r = (await api('post', 'proc/requisitions', { lines }).expect(201)).body;
    return (await api('post', `proc/requisitions/${r.id}/submit`).expect(201)).body;
  };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    adminId = (await http().get('/api/v1/auth/me').set({ Authorization: `Bearer ${admin}` }).expect(200)).body.id;
    c1 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    pa = (await api('post', 'catalog/products', { sku: 'PA', name: 'Part A', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    pb = (await api('post', 'catalog/products', { sku: 'PB', name: 'Part B', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    const sup = async (code: string) => (await api('post', 'parties', { code, legalName: `Vendor ${code}`, isSupplier: true }).expect(201)).body.id;
    const h = { Authorization: `Bearer ${admin}` };
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'buyer', name: 'buyer' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['proc.orders.read', 'proc.orders.manage', 'workflow.requests.submit', 'workflow.requests.read'] }).expect(200);
    const u = (await http().post('/api/v1/iam/users').set(h).send({ email: 'buyer@test.local', fullName: 'Buyer', password: 'User-Password-123' }).expect(201)).body;
    await http().put(`/api/v1/iam/users/${u.id}/roles`).set(h).send({ roleIds: [role] }).expect(200);
    buyer = (await http().post('/api/v1/auth/login').send({ email: 'buyer@test.local', password: 'User-Password-123' }).expect(201)).body.accessToken;
    v1 = await sup('V1'); v2 = await sup('V2'); v3 = await sup('V3');
    vNon = (await api('post', 'parties', { code: 'C1', legalName: 'Just a customer', isCustomer: true }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('sources an approved requisition: RFQ → quotes → comparison → split award into draft purchase orders', async () => {
    const req = await approvedReq([{ productId: pa, qty: '10', estUnitPrice: '12' }, { productId: pb, qty: '5', estUnitPrice: '22' }]);
    const draftReq = (await api('post', 'proc/requisitions', { lines: [{ productId: pa, qty: '1' }] }).expect(201)).body;
    await api('post', 'proc/rfqs', { title: 'x', requisitionId: draftReq.id, vendorIds: [v1] }).expect(400); // not approved
    await api('post', 'proc/rfqs', { title: 'x', vendorIds: [vNon], lines: [{ productId: pa, qty: '1' }] }).expect(400); // not a supplier
    const rfq = (await api('post', 'proc/rfqs', { title: 'Parts Q1', requisitionId: req.id, vendorIds: [v1, v2, v3] }).expect(201)).body;
    expect(rfq.number).toMatch(/^RFQ-\d{4}-00001$/);
    expect(rfq.lines).toHaveLength(2); expect(rfq.vendors).toHaveLength(3); expect(rfq.status).toBe('draft');
    await api('post', `proc/rfqs/${rfq.id}/quotes`, { vendorId: v1, lines: [{ rfqLineId: rfq.lines[0].id, unitPrice: '10' }] }).expect(409); // not sent yet
    await api('post', `proc/rfqs/${rfq.id}/send`).expect(201);
    const [l1, l2] = [rfq.lines[0].id, rfq.lines[1].id];
    await api('post', `proc/rfqs/${rfq.id}/quotes`, { vendorId: vNon, lines: [{ rfqLineId: l1, unitPrice: '10' }] }).expect(400); // not invited
    await api('post', `proc/rfqs/${rfq.id}/quotes`, { vendorId: v1, lines: [{ rfqLineId: l1, unitPrice: '10' }, { rfqLineId: l2, unitPrice: '20' }], leadTimeDays: 7 }).expect(201);
    await api('post', `proc/rfqs/${rfq.id}/quotes`, { vendorId: v2, lines: [{ rfqLineId: l1, unitPrice: '9' }] }).expect(201);
    await api('post', `proc/rfqs/${rfq.id}/quotes`, { vendorId: v3, lines: [{ rfqLineId: l1, unitPrice: '10.5' }, { rfqLineId: l2, unitPrice: '18' }] }).expect(201);
    // a vendor can revise its bid
    await api('post', `proc/rfqs/${rfq.id}/quotes`, { vendorId: v1, lines: [{ rfqLineId: l1, unitPrice: '10' }, { rfqLineId: l2, unitPrice: '19.5' }] }).expect(201);

    const cmp = (await api('get', `proc/rfqs/${rfq.id}/comparison`).expect(200)).body;
    expect(cmp.lines[0].lowestUnitPrice).toBe('9.000000');
    expect(cmp.vendors.find((v: { vendorId: string }) => v.vendorId === v1)).toMatchObject({ total: '197.50', coversAll: true });
    expect(cmp.vendors.find((v: { vendorId: string }) => v.vendorId === v3)).toMatchObject({ total: '195.00', coversAll: true });
    expect(cmp.cheapestComplete).toBe(cmp.rfq.quotes.find((q: { vendor_id: string }) => q.vendor_id === v3).id);

    const q2 = cmp.rfq.quotes.find((q: { vendor_id: string }) => q.vendor_id === v2).id;
    const q3 = cmp.rfq.quotes.find((q: { vendor_id: string }) => q.vendor_id === v3).id;
    await api('post', `proc/rfqs/${rfq.id}/award`, { awards: [{ rfqLineId: l2, quoteId: q2 }] }).expect(400); // v2 did not price line 2
    const won = (await api('post', `proc/rfqs/${rfq.id}/award`, { awards: [{ rfqLineId: l1, quoteId: q2 }, { rfqLineId: l2, quoteId: q3 }] }).expect(201)).body;
    expect(won.orders).toHaveLength(2);
    const byVendor = Object.fromEntries(won.orders.map((o: { vendor_id: string }) => [o.vendor_id, o]));
    expect(byVendor[v2]).toMatchObject({ status: 'draft', total: '90.00', rfq_id: rfq.id });
    expect(byVendor[v3]).toMatchObject({ total: '90.00' });
    expect(byVendor[v2].lines[0]).toMatchObject({ qty: '10.000000', unit_price: '9.000000', sku: 'PA' });
    expect(won.rfq.status).toBe('awarded');
    expect(won.rfq.quotes.map((q: { status: string }) => q.status).sort()).toEqual(['awarded', 'awarded', 'rejected']);
    // the requisition is now fully ordered
    expect((await api('get', `proc/requisitions/${req.id}`).expect(200)).body).toMatchObject({ status: 'ordered' });
    await api('post', `proc/rfqs/${rfq.id}/award`, { awards: [{ rfqLineId: l1, quoteId: q2 }] }).expect(409);
    await api('post', `proc/rfqs/${rfq.id}/cancel`).expect(409);
    // cancelling one order gives its quantity back to the requisition
    await api('post', `proc/purchase-orders/${byVendor[v2].id}/cancel`, { reason: 'vendor withdrew' }).expect(201);
    const back = (await api('get', `proc/requisitions/${req.id}`).expect(200)).body;
    expect(back.status).toBe('approved'); expect(Number(back.lines[0].ordered_qty)).toBe(0); expect(Number(back.lines[1].ordered_qty)).toBe(5);
    // …and a new RFQ only covers what is still unordered
    const again = (await api('post', 'proc/rfqs', { title: 'Re-source A', requisitionId: req.id, vendorIds: [v1] }).expect(201)).body;
    expect(again.lines).toHaveLength(1); expect(again.lines[0]).toMatchObject({ sku: 'PA', qty: '10.000000' });
    expect((await api('post', `proc/rfqs/${again.id}/cancel`).expect(201)).body.status).toBe('cancelled');
  });

  it('orders: manual draft, approval policy, requisition limits, open orders and closing', async () => {
    await api('post', 'proc/purchase-orders', { vendorId: v1, lines: [{ productId: pa, qty: '1' }] }).expect(400); // no price
    await api('post', 'proc/purchase-orders', { vendorId: vNon, lines: [{ productId: pa, qty: '1', unitPrice: '1' }] }).expect(400);
    const req = await approvedReq([{ productId: pa, qty: '10', estUnitPrice: '12' }]);
    const rl = (await api('get', `proc/requisitions/${req.id}`).expect(200)).body.lines[0].id;
    const draftReq = (await api('post', 'proc/requisitions', { lines: [{ productId: pa, qty: '1' }] }).expect(201)).body;
    const dl = (await api('get', `proc/requisitions/${draftReq.id}`).expect(200)).body.lines[0].id;
    await api('post', 'proc/purchase-orders', { vendorId: v1, lines: [{ productId: pa, qty: '1', unitPrice: '1', requisitionLineId: dl }] }).expect(400); // requisition not approved
    await api('post', 'proc/purchase-orders', { vendorId: v1, lines: [{ productId: pa, qty: '11', unitPrice: '12', requisitionLineId: rl }] }).expect(400); // more than requested

    const po = (await api('post', 'proc/purchase-orders', { vendorId: v1, expectedDate: future(10), lines: [{ productId: pa, qty: '6', unitPrice: '12.345', requisitionLineId: rl }, { description: 'Freight', qty: '1', unitPrice: '50' }] }).expect(201)).body;
    expect(po).toMatchObject({ status: 'draft', total: '124.07', currency: 'USD' }); // 6 × 12.345 = 74.07 (half-even) + 50
    await api('post', 'proc/purchase-orders', { vendorId: v1, lines: [{ productId: pa, qty: '5', unitPrice: '12', requisitionLineId: rl }] }).expect(400); // 6 + 5 > 10
    const edited = (await api('patch', `proc/purchase-orders/${po.id}`, { lines: [{ productId: pa, qty: '10', unitPrice: '12', requisitionLineId: rl }], version: po.version }).expect(200)).body;
    expect(edited.total).toBe('120.00');
    expect((await api('get', `proc/requisitions/${req.id}`).expect(200)).body.status).toBe('ordered');
    await api('patch', `proc/purchase-orders/${po.id}`, { notes: 'stale', version: po.version }).expect(409);

    await api('post', 'approvals/policies', { entityType: 'proc_purchase_order', name: 'Over 100', minAmount: '100', steps: [{ name: 'Buyer lead', approverType: 'user', approverId: adminId }] }).expect(201);
    const sent = (await api('post', `proc/purchase-orders/${po.id}/submit`, undefined, c1, buyer).expect(201)).body;
    expect(sent.status).toBe('pending_approval');
    await api('patch', `proc/purchase-orders/${po.id}`, { notes: 'x', version: sent.version }).expect(409);
    await api('post', `approvals/requests/${sent.approval_id}/reject`, { comment: 'check price' }).expect(201);
    const rej = (await api('get', `proc/purchase-orders/${po.id}`).expect(200)).body;
    expect(rej.status).toBe('rejected');
    const fixed = (await api('patch', `proc/purchase-orders/${po.id}`, { notes: 'price confirmed', version: rej.version }).expect(200)).body;
    expect(fixed.status).toBe('draft');
    const again = (await api('post', `proc/purchase-orders/${po.id}/submit`, undefined, c1, buyer).expect(201)).body;
    await api('post', `approvals/requests/${again.approval_id}/approve`, { comment: 'ok' }).expect(201);
    expect((await api('get', `proc/purchase-orders/${po.id}`).expect(200)).body.status).toBe('approved');

    const open = (await api('get', 'proc/purchase-orders/open').expect(200)).body;
    expect(open.find((l: { po_id: string }) => l.po_id === po.id)).toMatchObject({ outstanding_qty: '10.000000', outstanding_amount: '120.00' });
    expect((await api('get', `proc/purchase-orders/open?vendorId=${v2}`).expect(200)).body).toHaveLength(0);
    const small = (await api('post', 'proc/purchase-orders', { vendorId: v2, lines: [{ description: 'Small', qty: '1', unitPrice: '40' }] }).expect(201)).body;
    expect((await api('post', `proc/purchase-orders/${small.id}/submit`).expect(201)).body.status).toBe('approved'); // under the threshold
    expect((await api('post', `proc/purchase-orders/${small.id}/close`).expect(201)).body.status).toBe('closed');
    expect((await api('get', 'proc/purchase-orders/open').expect(200)).body.some((l: { po_id: string }) => l.po_id === small.id)).toBe(false);
    await api('post', `proc/purchase-orders/${small.id}/cancel`, {}).expect(409);
    expect((await api('get', 'proc/purchase-orders?status=approved').expect(200)).body.length).toBeGreaterThanOrEqual(1);
  });

  it('blanket agreements: releases at the agreed price within period, quantity and amount limits', async () => {
    await api('post', 'proc/agreements', { vendorId: v1, startDate: '2026-02-01', endDate: '2026-01-01', lines: [{ productId: pa, unitPrice: '5' }] }).expect(400);
    await api('post', 'proc/agreements', { vendorId: v1, startDate: '2026-01-01', endDate: '2026-12-31', lines: [{ productId: pa, unitPrice: '5' }, { productId: pa, unitPrice: '6' }] }).expect(400);
    const a = (await api('post', 'proc/agreements', { vendorId: v1, startDate: '2020-01-01', endDate: future(300), totalLimit: '500.00', lines: [{ productId: pa, unitPrice: '5', maxQty: '60' }, { productId: pb, unitPrice: '8' }] }).expect(201)).body;
    expect(a.number).toMatch(/^BPA-\d{4}-0001$/); expect(a.status).toBe('draft');
    const rel = (lines: object[], vendorId = v1) => api('post', 'proc/purchase-orders', { vendorId, agreementId: a.id, lines });
    expect(msg((await rel([{ productId: pa, qty: '10' }]).expect(400)).body)).toMatch(/not active/);
    await api('post', `proc/agreements/${a.id}/activate`).expect(201);
    await api('post', `proc/agreements/${a.id}/activate`).expect(409);
    await rel([{ productId: pa, qty: '10' }], v2).expect(400); // other vendor
    expect(msg((await rel([{ productId: pa, qty: '10', unitPrice: '5.5' }]).expect(400)).body)).toMatch(/agreed price/);
    expect(msg((await rel([{ description: 'Freight', qty: '1', unitPrice: '5' }]).expect(400)).body)).toMatch(/not covered|Unknown|product/);

    const r1 = (await rel([{ productId: pa, qty: '40' }]).expect(201)).body; // price defaults to the agreed 5.00
    expect(r1).toMatchObject({ total: '200.00', agreement_number: a.number }); expect(r1.lines[0].unit_price).toBe('5.000000');
    expect(msg((await rel([{ productId: pa, qty: '21' }]).expect(400)).body)).toMatch(/agreed quantity/); // 40 + 21 > 60
    const r2 = (await rel([{ productId: pa, qty: '20' }, { productId: pb, qty: '15' }]).expect(201)).body; // 100 + 120
    expect(r2.total).toBe('220.00');
    let cur = (await api('get', `proc/agreements/${a.id}`).expect(200)).body;
    expect(cur).toMatchObject({ released_amount: '420.00', remaining_amount: '80.00' });
    expect(cur.lines[0]).toMatchObject({ sku: 'PA', released_qty: '60.000000', remaining_qty: '0.000000' });
    expect(cur.releases).toHaveLength(2);
    expect(msg((await rel([{ productId: pb, qty: '11' }]).expect(400)).body)).toMatch(/agreement limit/); // 420 + 88 > 500
    await rel([{ productId: pb, qty: '10' }]).expect(201); // exactly 500
    // cancelling a release frees its allowance
    await api('post', `proc/purchase-orders/${r1.id}/cancel`, {}).expect(201);
    cur = (await api('get', `proc/agreements/${a.id}`).expect(200)).body;
    expect(cur.released_amount).toBe('300.00'); expect(cur.lines[0].released_qty).toBe('20.000000');
    // editing a release re-checks against the agreement
    await api('patch', `proc/purchase-orders/${r2.id}`, { lines: [{ productId: pa, qty: '50' }], version: r2.version }).expect(200);
    expect(msg((await api('patch', `proc/purchase-orders/${r2.id}`, { lines: [{ productId: pa, qty: '70' }], version: r2.version + 1 }).expect(400)).body)).toMatch(/agreed quantity/);
    cur = (await api('get', `proc/agreements/${a.id}`).expect(200)).body;
    expect(cur.lines[0].released_qty).toBe('50.000000'); // the failed edit left everything as it was

    await api('post', `proc/agreements/${a.id}/close`).expect(201);
    expect(msg((await rel([{ productId: pb, qty: '1' }]).expect(400)).body)).toMatch(/not active/);
    const old = (await api('post', 'proc/agreements', { vendorId: v3, startDate: '2020-01-01', endDate: '2020-12-31', lines: [{ productId: pa, unitPrice: '1' }] }).expect(201)).body;
    await api('post', `proc/agreements/${old.id}/activate`).expect(201);
    expect((await api('get', `proc/agreements/${old.id}`).expect(200)).body.effective_status).toBe('expired');
    expect(msg((await api('post', 'proc/purchase-orders', { vendorId: v3, agreementId: old.id, lines: [{ productId: pa, qty: '1' }] }).expect(400)).body)).toMatch(/outside the agreement period/);
  });

  it('keeps companies isolated', async () => {
    expect((await api('get', 'proc/rfqs', undefined, c2).expect(200)).body).toHaveLength(0);
    expect((await api('get', 'proc/purchase-orders', undefined, c2).expect(200)).body).toHaveLength(0);
    expect((await api('get', 'proc/agreements', undefined, c2).expect(200)).body).toHaveLength(0);
    const list = (await api('get', 'proc/purchase-orders').expect(200)).body;
    await api('get', `proc/purchase-orders/${list[0].id}`, undefined, c2).expect(404);
    await api('post', 'proc/purchase-orders', { vendorId: v1, lines: [{ description: 'x', qty: '1', unitPrice: '1' }] }, c2).expect(400); // vendor belongs to c1
  });
});
