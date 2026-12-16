import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { type DiscountRule, commission, lineAmount, netPrice, pickDiscount, promiseDate, tierErrors } from './sales-rules';

const rule = (o: Partial<DiscountRule>): DiscountRule => ({ id: 'r', percent: '5', productId: null, customerId: null, minQty: '0', validFrom: null, validTo: null, active: true, ...o });

describe('sales rules', () => {
  it('picks the best applicable discount and never stacks', () => {
    const rules = [rule({ id: 'a', percent: '5' }), rule({ id: 'b', percent: '10', minQty: '10' }), rule({ id: 'c', percent: '20', productId: 'p2' }), rule({ id: 'd', percent: '30', customerId: 'other' }), rule({ id: 'e', percent: '40', active: false }), rule({ id: 'f', percent: '12', validTo: '2020-01-01' })];
    const ctx = { productId: 'p1', customerId: 'c1', qty: '12', date: '2026-05-01' };
    expect(pickDiscount(rules, ctx)).toEqual({ ruleId: 'b', percent: '10' });
    expect(pickDiscount(rules, { ...ctx, qty: '5' })).toEqual({ ruleId: 'a', percent: '5' });
    expect(pickDiscount(rules, { ...ctx, productId: 'p2' })).toEqual({ ruleId: 'c', percent: '20' });
    expect(pickDiscount([rule({ validFrom: '2027-01-01' })], ctx)).toBeNull();
  });
  it('computes net prices and amounts with exact half-even rounding', () => {
    expect(netPrice('10', '12.5')).toBe('8.75');
    expect(netPrice('9.99', '15')).toBe('8.4915');
    expect(lineAmount('3', '0.335')).toBe('1.00'); // 1.005 → half-even
    expect(lineAmount('1.5', '8.4915')).toBe('12.74');
  });
  it('promises today from stock, otherwise the arrival that covers the quantity', () => {
    const inc = [{ date: '2026-07-10', qty: '5' }, { date: '2026-06-20', qty: '10' }];
    expect(promiseDate('8', inc, '8', '2026-06-01')).toEqual({ date: '2026-06-01', fromStock: true, shortfall: '0' });
    expect(promiseDate('8', inc, '15', '2026-06-01')).toEqual({ date: '2026-06-20', fromStock: false, shortfall: '7' });
    expect(promiseDate('8', inc, '22', '2026-06-01')).toEqual({ date: '2026-07-10', fromStock: false, shortfall: '14' });
    expect(promiseDate('8', inc, '30', '2026-06-01')).toEqual({ date: null, fromStock: false, shortfall: '7' });
    expect(promiseDate('0', [{ date: '2026-05-01', qty: '5' }], '5', '2026-06-01').date).toBe('2026-06-01'); // late supply is not promised in the past
    expect(promiseDate('-3', [], '1', '2026-06-01').date).toBeNull();
  });
  it('computes flat and marginal tiered commissions', () => {
    expect(commission({ kind: 'flat', rate: '0.025', tiers: [] }, '1000')).toBe('25.00');
    const tiered = { kind: 'tiered' as const, rate: '0', tiers: [{ upTo: '1000', rate: '0.01' }, { upTo: '5000', rate: '0.02' }, { upTo: null, rate: '0.03' }] };
    expect(commission(tiered, '500')).toBe('5.00');
    expect(commission(tiered, '2500')).toBe('40.00'); // 10 + 1500 × 2 %
    expect(commission(tiered, '6000')).toBe('120.00'); // 10 + 80 + 1000 × 3 %
    expect(commission(tiered, '0')).toBe('0.00');
    expect(tierErrors([{ upTo: '5', rate: '0.1' }, { upTo: '3', rate: '0.1' }])).toEqual(['Tier ceilings must increase']);
    expect(tierErrors([{ upTo: null, rate: '0.1' }, { upTo: '3', rate: '0.1' }])).toContain('Only the last tier can be open-ended');
    expect(tierErrors([])).toEqual(['Add at least one tier']);
  });
});

describe('quotations, orders, availability and commissions', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let c1: string, c2: string, admin: string, rep: string, repId: string, adminId: string;
  let w1: string, svc: string, noPrice: string, wh: string, cu1: string, cu2: string, vendor: string, supplier: string;
  const http = () => request(app.getHttpServer());
  const call = (m: 'get' | 'post' | 'put' | 'patch', path: string, tok: string, body?: object, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${tok}`, 'X-Company-Id': co }).send(body);
  const api = (m: 'get' | 'post' | 'put' | 'patch', path: string, body?: object, co = c1) => call(m, path, admin, body, co);
  const asRep = (m: 'get' | 'post' | 'put' | 'patch', path: string, body?: object) => call(m, path, rep, body);
  const msg = (b: { error: { message: unknown } }) => JSON.stringify(b.error.message);
  const today = new Date().toISOString().slice(0, 10);
  const future = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  const avail = async () => Number((await api('post', 'sales/availability', { productId: w1, qty: '1' }).expect(201)).body.available);
  const order = async (lines: object[], customerId = cu1, tok = rep) => (await call('post', 'sales/orders', tok, { customerId, warehouseId: wh, lines }).expect(201)).body;

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    adminId = (await http().get('/api/v1/auth/me').set(h).expect(200)).body.id;
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'rep', name: 'rep' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['sales.quotes.read', 'sales.quotes.manage', 'sales.orders.read', 'sales.orders.manage', 'workflow.requests.submit', 'workflow.requests.read'] }).expect(200);
    const u = (await http().post('/api/v1/iam/users').set(h).send({ email: 'rep@test.local', fullName: 'Rep', password: 'User-Password-123' }).expect(201)).body;
    repId = u.id;
    await http().put(`/api/v1/iam/users/${u.id}/roles`).set(h).send({ roleIds: [role] }).expect(200);
    rep = (await http().post('/api/v1/auth/login').send({ email: 'rep@test.local', password: 'User-Password-123' }).expect(201)).body.accessToken;
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    const prod = async (sku: string, type: string) => (await api('post', 'catalog/products', { sku, name: sku, baseUomId: ea, type }).expect(201)).body.id;
    w1 = await prod('W1', 'goods'); svc = await prod('SVC', 'service'); noPrice = await prod('NOPRICE', 'goods');
    await api('put', `inv/valuation/${w1}`, { method: 'fifo' }).expect(200);
    const list = (await api('post', 'commercial/price-lists', { code: 'RETAIL', name: 'Retail', kind: 'sales', isDefault: true }).expect(201)).body.id;
    await api('put', `commercial/price-lists/${list}/items`, { productId: w1, price: '10.00' }).expect(200);
    await api('put', `commercial/price-lists/${list}/items`, { productId: svc, price: '100.00' }).expect(200);
    wh = (await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201)).body.id;
    const loc = (await ctx.pool.query(`SELECT id FROM inv_locations WHERE code = 'MAIN' AND company_id = $1`, [c1])).rows[0].id;
    await api('post', 'inv/moves', { movementType: 'RECEIPT', date: today, lines: [{ productId: w1, locationId: loc, qty: '20', unitCost: '2' }] }).expect(201);
    cu1 = (await api('post', 'parties', { code: 'CU1', legalName: 'Customer One', isCustomer: true }).expect(201)).body.id;
    cu2 = (await api('post', 'parties', { code: 'CU2', legalName: 'Customer Two', isCustomer: true }).expect(201)).body.id;
    supplier = (await api('post', 'parties', { code: 'SU1', legalName: 'Supplier', isSupplier: true }).expect(201)).body.id;
    vendor = supplier;
  });
  afterAll(async () => { await ctx.close(); });

  it('configures discount rules and the discount limit', async () => {
    expect((await api('get', 'sales/settings').expect(200)).body).toMatchObject({ maxDiscountPct: '100', quoteValidityDays: 30 });
    await api('put', 'sales/settings', { maxDiscountPct: '101' }).expect(400);
    await api('put', 'sales/settings', { maxDiscountPct: '15', quoteValidityDays: 14 }).expect(200);
    await api('post', 'sales/discount-rules', { name: 'x', percent: '0' }).expect(400);
    await api('post', 'sales/discount-rules', { name: 'x', percent: '5', validFrom: '2026-02-01', validTo: '2026-01-01' }).expect(400);
    await api('post', 'sales/discount-rules', { name: 'x', percent: '5', productId: '00000000-0000-4000-8000-000000000000' }).expect(400);
    await api('post', 'sales/discount-rules', { name: 'Everyone 5 %', percent: '5' }).expect(201);
    await api('post', 'sales/discount-rules', { name: 'CU1 volume', percent: '10', customerId: cu1, productId: w1, minQty: '10' }).expect(201);
    expect((await api('get', 'sales/discount-rules').expect(200)).body).toHaveLength(2);
    await call('get', 'sales/discount-rules', rep).expect(403);
    await call('put', 'sales/settings', rep, { maxDiscountPct: '90' }).expect(403);
  });

  it('prices quotation lines from the price list with the best discount, and enforces the discount limit', async () => {
    const q = (await asRep('post', 'sales/quotes', { customerId: cu1, lines: [{ productId: w1, qty: '12' }, { productId: svc, qty: '5' }] }).expect(201)).body;
    expect(q.number).toMatch(/^SQ-\d{4}-\d{5}$/); expect(q.status).toBe('draft'); expect(q.salesperson_id).toBe(repId);
    expect(q.lines[0]).toMatchObject({ sku: 'W1', list_price: '10.000000', discount_pct: '10.0000', unit_price: '9.000000', amount: '108.00' });
    expect(q.lines[1]).toMatchObject({ sku: 'SVC', discount_pct: '5.0000', unit_price: '95.000000', amount: '475.00' });
    expect(q).toMatchObject({ subtotal: '620.00', discount_total: '37.00', total: '583.00' });
    const validity = (Date.parse(q.valid_until) - Date.parse(q.quote_date)) / 86400000;
    expect(validity).toBe(14);
    expect(msg((await asRep('post', 'sales/quotes', { customerId: cu1, lines: [{ productId: w1, qty: '1', discountPct: '20' }] }).expect(403)).body)).toMatch(/limit/);
    expect((await api('post', 'sales/quotes', { customerId: cu1, lines: [{ productId: w1, qty: '1', discountPct: '20' }] }).expect(201)).body.lines[0].unit_price).toBe('8.000000'); // override permission
    expect(msg((await asRep('post', 'sales/quotes', { customerId: cu1, lines: [{ productId: noPrice, qty: '1' }] }).expect(400)).body)).toMatch(/No sales price/);
    expect((await asRep('post', 'sales/quotes', { customerId: cu1, lines: [{ productId: noPrice, qty: '2', unitPrice: '7.5', discountPct: '0' }] }).expect(201)).body.total).toBe('15.00');
    expect((await asRep('post', 'sales/quotes', { customerId: cu1, lines: [{ description: 'Freight', qty: '1', unitPrice: '40' }] }).expect(201)).body.lines[0].discount_pct).toBe('5.0000');
    await asRep('post', 'sales/quotes', { customerId: vendor, lines: [{ productId: w1, qty: '1' }] }).expect(400); // not a customer
    await asRep('post', 'sales/quotes', { customerId: cu1, lines: [] }).expect(400);
    await asRep('post', 'sales/quotes', { customerId: cu1, lines: [{ description: 'No price', qty: '1' }] }).expect(400);
  });

  it('runs a quotation through send → accept → conversion to an order at the quoted prices', async () => {
    const q = (await asRep('post', 'sales/quotes', { customerId: cu1, notes: 'Spring', lines: [{ productId: w1, qty: '12' }] }).expect(201)).body;
    await asRep('post', `sales/quotes/${q.id}/accept`).expect(409); // not sent
    await asRep('post', `sales/quotes/${q.id}/convert`).expect(409); // not accepted
    const edited = (await asRep('patch', `sales/quotes/${q.id}`, { version: q.version, lines: [{ productId: w1, qty: '20' }] }).expect(200)).body;
    expect(edited.total).toBe('180.00'); // 20 × 9.00
    await asRep('patch', `sales/quotes/${q.id}`, { version: q.version, notes: 'stale' }).expect(409);
    await asRep('post', `sales/quotes/${q.id}/send`).expect(201);
    await asRep('patch', `sales/quotes/${q.id}`, { version: edited.version + 1, notes: 'late' }).expect(409); // sent quotes are frozen
    await asRep('post', `sales/quotes/${q.id}/accept`).expect(201);
    // a discount rule change after acceptance must not alter the quoted prices
    await api('post', 'sales/discount-rules', { name: 'Better later', percent: '12', customerId: cu1, productId: w1 }).expect(201);
    const o = (await asRep('post', `sales/quotes/${q.id}/convert`).expect(201)).body;
    expect(o).toMatchObject({ status: 'draft', quote_id: q.id, total: '180.00', notes: 'Spring' });
    expect(o.lines[0]).toMatchObject({ list_price: '10.000000', discount_pct: '10.0000', unit_price: '9.000000' });
    expect((await asRep('get', `sales/quotes/${q.id}`).expect(200)).body).toMatchObject({ status: 'converted', order_id: o.id });
    await asRep('post', `sales/quotes/${q.id}/convert`).expect(409);
    await asRep('post', `sales/quotes/${q.id}/cancel`).expect(409);
    // expired quotations cannot be sent
    const old = (await asRep('post', 'sales/quotes', { customerId: cu1, quoteDate: '2020-01-01', validUntil: '2020-02-01', lines: [{ productId: w1, qty: '1' }] }).expect(201)).body;
    expect(msg((await asRep('post', `sales/quotes/${old.id}/send`).expect(409)).body)).toMatch(/expired/);
    expect((await asRep('get', 'sales/quotes?status=draft').expect(200)).body.find((x: { id: string }) => x.id === old.id).is_expired).toBe(true);
    await asRep('post', 'sales/quotes', { customerId: cu1, quoteDate: '2026-05-01', validUntil: '2026-04-01', lines: [{ productId: w1, qty: '1' }] }).expect(400);
    const rej = (await asRep('post', 'sales/quotes', { customerId: cu1, lines: [{ productId: w1, qty: '1' }] }).expect(201)).body;
    await asRep('post', `sales/quotes/${rej.id}/send`).expect(201); await asRep('post', `sales/quotes/${rej.id}/reject`).expect(201);
    await asRep('post', `sales/quotes/${rej.id}/send`).expect(409);
  });

  it('promises dates from stock and open purchase orders, reserves stock on approval and releases it on cancellation', async () => {
    expect(await avail()).toBe(20);
    const o1 = await order([{ productId: w1, qty: '15' }]);
    expect(o1.lines[0].promised_date.slice(0, 10)).toBe(today); expect(o1.promised_date.slice(0, 10)).toBe(today);
    const a1 = (await asRep('post', `sales/orders/${o1.id}/submit`).expect(201)).body;
    expect(a1.status).toBe('approved'); expect(Number(a1.lines[0].reserved_qty)).toBe(15); expect(a1.lines[0].reservation_id).toBeTruthy();
    expect(await avail()).toBe(5);
    const o2 = await order([{ productId: w1, qty: '10' }]);
    expect(o2.lines[0].promised_date).toBeNull(); expect(o2.promised_date).toBeNull(); // 5 available, nothing inbound
    const a2 = (await asRep('post', `sales/orders/${o2.id}/submit`).expect(201)).body;
    expect(Number(a2.lines[0].reserved_qty)).toBe(5); // partial reservation; the rest is a backorder
    expect(await avail()).toBe(0);
    // inbound purchase order gives a promise date
    const po = (await api('post', 'proc/purchase-orders', { vendorId: supplier, warehouseId: wh, expectedDate: future, lines: [{ productId: w1, qty: '25', unitPrice: '2' }] }).expect(201)).body;
    await api('post', `proc/purchase-orders/${po.id}/submit`).expect(201);
    const p20 = (await api('post', 'sales/availability', { productId: w1, qty: '20' }).expect(201)).body;
    expect(p20).toMatchObject({ available: '0', promisedDate: future, fromStock: false, shortfall: '20' }); expect(p20.incoming).toHaveLength(1);
    expect((await api('post', 'sales/availability', { productId: w1, qty: '30' }).expect(201)).body).toMatchObject({ promisedDate: null, shortfall: '5' });
    expect((await api('post', 'sales/availability', { productId: svc, qty: '3' }).expect(201)).body).toMatchObject({ promisedDate: today, available: null });
    const o3 = await order([{ productId: w1, qty: '10' }]);
    expect(o3.lines[0].promised_date.slice(0, 10)).toBe(future); expect(o3.promised_date.slice(0, 10)).toBe(future);
    await api('post', 'sales/availability', { productId: w1, qty: '0' }).expect(400);
    // cancelling releases the reservation
    const c1o = (await asRep('post', `sales/orders/${o1.id}/cancel`, { reason: 'Customer withdrew' }).expect(201)).body;
    expect(c1o.status).toBe('cancelled'); expect(Number(c1o.lines[0].reserved_qty)).toBe(0);
    expect(await avail()).toBe(15);
    await asRep('post', `sales/orders/${o1.id}/cancel`, {}).expect(409);
    await asRep('post', `sales/orders/${o1.id}/submit`).expect(409);
  });

  it('applies customer credit checks, with an override permission', async () => {
    await api('put', `ar/customers/${cu2}/credit`, { creditLimit: '100' }).expect(200);
    const big = await order([{ productId: svc, qty: '2' }], cu2); // 2 × 95 = 190 > 100
    expect(msg((await asRep('post', `sales/orders/${big.id}/submit`).expect(409)).body)).toMatch(/Credit limit exceeded/);
    expect((await api('post', `sales/orders/${big.id}/submit`).expect(201)).body.status).toBe('approved'); // admin may override
    await api('put', `ar/customers/${cu1}/credit`, { onHold: true, holdReason: 'Past due' }).expect(200);
    const held = await order([{ productId: svc, qty: '1' }]);
    expect(msg((await asRep('post', `sales/orders/${held.id}/submit`).expect(409)).body)).toMatch(/credit hold/);
    await api('put', `ar/customers/${cu1}/credit`, { onHold: false }).expect(200);
    expect((await asRep('post', `sales/orders/${held.id}/submit`).expect(201)).body.status).toBe('approved');
  });

  it('sends large orders through approval; rejected orders can be corrected and resubmitted', async () => {
    await api('post', 'approvals/policies', { entityType: 'sales_order', name: 'Over 1000', minAmount: '1000', steps: [{ name: 'Manager', approverType: 'user', approverId: adminId }] }).expect(201);
    const big = await order([{ productId: svc, qty: '20' }]); // 1,805.00
    const pending = (await asRep('post', `sales/orders/${big.id}/submit`).expect(201)).body;
    expect(pending.status).toBe('pending_approval'); expect(pending.approval_id).toBeTruthy();
    await asRep('patch', `sales/orders/${big.id}`, { version: pending.version, notes: 'x' }).expect(409);
    await api('post', `approvals/requests/${pending.approval_id}/reject`, { comment: 'Discount too deep' }).expect(201);
    const rejected = (await asRep('get', `sales/orders/${big.id}`).expect(200)).body;
    expect(rejected.status).toBe('rejected');
    const fixed = (await asRep('patch', `sales/orders/${big.id}`, { version: rejected.version, lines: [{ productId: svc, qty: '20', discountPct: '0' }] }).expect(200)).body;
    expect(fixed).toMatchObject({ status: 'draft', total: '2000.00' });
    const again = (await asRep('post', `sales/orders/${big.id}/submit`).expect(201)).body;
    await api('post', `approvals/requests/${again.approval_id}/approve`, { comment: 'ok' }).expect(201);
    expect((await asRep('get', `sales/orders/${big.id}`).expect(200)).body.status).toBe('approved');
    const small = await order([{ productId: svc, qty: '1' }]);
    expect((await asRep('post', `sales/orders/${small.id}/submit`).expect(201)).body.status).toBe('approved'); // under the policy threshold
  });

  it('calculates commissions for the salesperson from approved orders', async () => {
    await api('post', 'sales/commission-plans', { name: 'Bad', kind: 'tiered', tiers: [{ upTo: '100', rate: '0.1' }, { upTo: '50', rate: '0.1' }] }).expect(400);
    await api('post', 'sales/commission-plans', { name: 'Flat', kind: 'flat' }).expect(400);
    const flat = (await api('post', 'sales/commission-plans', { name: 'Flat 2%', kind: 'flat', rate: '0.02' }).expect(201)).body;
    await api('post', 'sales/commission-plans', { name: 'flat 2%', kind: 'flat', rate: '0.02' }).expect(409);
    await api('put', `sales/commission-assignments/${repId}`, { planId: '00000000-0000-4000-8000-000000000000' }).expect(400);
    await api('put', `sales/commission-assignments/${repId}`, { planId: flat.id }).expect(200);
    const st = (await api('get', `sales/commissions?from=2000-01-01&to=2100-01-01`).expect(200)).body;
    const mine = st.lines.find((l: { email: string }) => l.email === 'rep@test.local');
    const expected = (await ctx.pool.query(`SELECT COALESCE(sum(total), 0) AS t, count(*)::int AS n FROM sales_orders WHERE salesperson_id = $1 AND status IN ('approved', 'partially_delivered', 'delivered', 'closed')`, [repId])).rows[0];
    expect(Number(mine.base)).toBeGreaterThan(0); expect(Number(mine.base)).toBe(Number(expected.t)); expect(mine.orders).toBe(expected.n);
    expect(mine.commission).toBe((Number(mine.base) * 0.02).toFixed(2)); expect(mine.planName).toBe('Flat 2%');
    // cancelled orders earn nothing and a tiered plan applies marginally
    const tiered = (await api('post', 'sales/commission-plans', { name: 'Tiered', kind: 'tiered', tiers: [{ upTo: '1000', rate: '0.01' }, { upTo: null, rate: '0.05' }] }).expect(201)).body;
    await api('put', `sales/commission-assignments/${repId}`, { planId: tiered.id }).expect(200);
    const st2 = (await api('get', `sales/commissions?from=2000-01-01&to=2100-01-01`).expect(200)).body.lines.find((l: { email: string }) => l.email === 'rep@test.local');
    expect(st2.commission).toBe((10 + (Number(st2.base) - 1000) * 0.05).toFixed(2));
    expect((await api('get', 'sales/commission-assignments').expect(200)).body).toHaveLength(1);
    await api('put', `sales/commission-assignments/${repId}`, { planId: null }).expect(200);
    expect((await api('get', 'sales/commission-assignments').expect(200)).body).toHaveLength(0);
    await asRep('get', 'sales/commissions?from=2000-01-01&to=2100-01-01').expect(403);
    await api('get', 'sales/commissions?from=bad&to=2100-01-01').expect(400);
  });

  it('keeps companies apart and filters lists', async () => {
    expect((await api('get', 'sales/orders', undefined, c2).expect(200)).body).toHaveLength(0);
    expect((await api('get', 'sales/quotes', undefined, c2).expect(200)).body).toHaveLength(0);
    const any = (await api('get', 'sales/orders').expect(200)).body[0];
    await api('get', `sales/orders/${any.id}`, undefined, c2).expect(404);
    await api('post', 'sales/orders', { customerId: cu1, lines: [{ productId: w1, qty: '1' }] }, c2).expect(400);
    expect((await api('get', `sales/orders?status=cancelled`).expect(200)).body.every((o: { status: string }) => o.status === 'cancelled')).toBe(true);
    expect((await api('get', `sales/orders?customerId=${cu2}`).expect(200)).body.every((o: { customer_id: string }) => o.customer_id === cu2)).toBe(true);
  });
});
