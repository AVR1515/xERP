import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';

describe('customer portal ordering', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let c1: string, c2: string, admin: string, a: string, b: string, w1: string, svc: string, custA: string, custB: string, soId: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const msg = (r: { body: { error: { message: unknown } } }) => JSON.stringify(r.body.error.message);
  const today = new Date().toISOString().slice(0, 10);
  const login = async (email: string, password: string) => (await http().post('/api/v1/auth/login').send({ email, password }).expect(201)).body.accessToken as string;

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    const prod = async (sku: string, type: string) => (await api('post', 'catalog/products', { sku, name: sku, baseUomId: ea, type }).expect(201)).body.id;
    w1 = await prod('W1', 'goods'); svc = await prod('SVC', 'service');
    const list = (await api('post', 'commercial/price-lists', { code: 'RETAIL', name: 'Retail', kind: 'sales', isDefault: true }).expect(201)).body.id;
    for (const [p, price] of [[w1, '10.00'], [svc, '25.00']] as const) await api('put', `commercial/price-lists/${list}/items`, { productId: p, price }).expect(200);
    const wh = (await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201)).body.id;
    await api('put', 'sales/settings', { defaultWarehouseId: wh }).expect(200);
    const loc = (await ctx.pool.query(`SELECT id FROM inv_locations WHERE code = 'MAIN' AND company_id = $1`, [c1])).rows[0].id;
    await api('post', 'inv/moves', { movementType: 'RECEIPT', date: today, lines: [{ productId: w1, locationId: loc, qty: '20', unitCost: '4' }] }).expect(201);
    custA = (await api('post', 'parties', { code: 'CA', legalName: 'Customer A', isCustomer: true }).expect(201)).body.id;
    custB = (await api('post', 'parties', { code: 'CB', legalName: 'Customer B', isCustomer: true }).expect(201)).body.id;
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'customer_portal', name: 'Customer portal' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['sales.portal.use'] }).expect(200);
    const mk = async (email: string) => {
      const u = (await http().post('/api/v1/iam/users').set(h).send({ email, fullName: email, password: 'Portal-Pass-12345' }).expect(201)).body.id;
      await http().put(`/api/v1/iam/users/${u}/roles`).set(h).send({ roleIds: [role] }).expect(200);
      return u as string;
    };
    const ua = await mk('a@cust.local'), ub = await mk('b@cust.local'); await mk('nolink@cust.local');
    await api('post', 'sales/portal/users', { userId: ua, customerId: custA }).expect(201);
    await api('post', 'sales/portal/users', { userId: ub, customerId: custB }).expect(201);
    a = await login('a@cust.local', 'Portal-Pass-12345'); b = await login('b@cust.local', 'Portal-Pass-12345');
  });
  afterAll(async () => { await ctx.close(); });

  it('shows the linked customer, a priced catalog and hides internal data', async () => {
    expect((await api('get', 'sales/portal/me', undefined, a).expect(200)).body).toMatchObject({ name: 'Customer A' });
    const cat = (await api('get', 'sales/portal/catalog', undefined, a).expect(200)).body;
    expect(cat.map((p: { sku: string; price: string; availability: string }) => [p.sku, Number(p.price), p.availability]).sort()).toEqual([['SVC', 25, 'service'], ['W1', 10, 'in_stock']]);
    expect(JSON.stringify(cat)).not.toMatch(/on_hand|onHand|cost/);
    await api('get', 'sales/orders', undefined, a).expect(403); // internal sales screens are off limits
    await api('get', 'sales/portal/users', undefined, a).expect(403);
    const nolink = await login('nolink@cust.local', 'Portal-Pass-12345');
    await api('get', 'sales/portal/me', undefined, nolink).expect(403);
  });

  it('places an order at company prices: submitted, reserved and idempotent by external reference', async () => {
    const o = (await api('post', 'sales/portal/orders', { externalRef: 'EDI-1001', lines: [{ productId: w1, qty: '5' }, { productId: svc, qty: '2' }] }, a).expect(201)).body;
    soId = o.id;
    expect(o).toMatchObject({ status: 'approved', total: '100.00', customer_po: 'EDI-1001', duplicate: false, submitError: null });
    expect(o.lines.map((l: { sku: string; unit_price: string }) => [l.sku, Number(l.unit_price)]).sort()).toEqual([['SVC', 25], ['W1', 10]]);
    const row = (await ctx.pool.query('SELECT source, salesperson_id, portal_user_id FROM sales_orders WHERE id = $1', [soId])).rows[0];
    expect(row).toMatchObject({ source: 'portal', salesperson_id: null }); expect(row.portal_user_id).toBeTruthy();
    const res = Number((await ctx.pool.query('SELECT COALESCE(sum(qty - fulfilled_qty), 0) AS q FROM inv_reservations WHERE product_id = $1 AND status = $2', [w1, 'active'])).rows[0].q);
    expect(res).toBe(5);
    const again = (await api('post', 'sales/portal/orders', { externalRef: 'EDI-1001', lines: [{ productId: w1, qty: '5' }, { productId: svc, qty: '2' }] }, a).expect(201)).body;
    expect(again).toMatchObject({ id: soId, duplicate: true });
    expect((await ctx.pool.query('SELECT count(*)::int AS n FROM sales_orders WHERE external_ref = $1', ['EDI-1001'])).rows[0].n).toBe(1);
  });

  it('validates the order: no prices from the customer, no repeated products, no unknown products', async () => {
    await api('post', 'sales/portal/orders', { lines: [{ productId: w1, qty: '1', unitPrice: '0.01' }] }, a).expect(201); // unknown field is ignored: the company price applies
    expect(Number((await ctx.pool.query(`SELECT unit_price FROM sales_order_lines l JOIN sales_orders o ON o.id = l.order_id WHERE o.portal_user_id IS NOT NULL AND o.external_ref IS NULL ORDER BY o.created_at DESC LIMIT 1`)).rows[0].unit_price)).toBe(10);
    await api('post', 'sales/portal/orders', { lines: [{ productId: w1, qty: '1' }, { productId: w1, qty: '2' }] }, a).expect(400);
    await api('post', 'sales/portal/orders', { lines: [] }, a).expect(400);
    await api('post', 'sales/portal/orders', { lines: [{ productId: '00000000-0000-4000-8000-000000000000', qty: '1' }] }, a).expect(400);
  });

  it('keeps customers apart', async () => {
    expect((await api('get', 'sales/portal/orders', undefined, b).expect(200)).body).toHaveLength(0);
    await api('get', `sales/portal/orders/${soId}`, undefined, b).expect(404);
    await api('post', `sales/portal/orders/${soId}/cancel`, {}, b).expect(404);
    // the same external reference is free for another customer
    const o = (await api('post', 'sales/portal/orders', { externalRef: 'EDI-1001', lines: [{ productId: svc, qty: '1' }] }, b).expect(201)).body;
    expect(o.duplicate).toBe(false); expect(o.id).not.toBe(soId);
    await api('get', 'sales/portal/orders', undefined, a, c2).expect(403); // other company: not linked there
  });

  it('holds an order that fails the credit check as a draft with the reason, and lets the customer resubmit', async () => {
    await api('put', 'ar/collections/settings', { creditEnforcement: true }).expect(200);
    await api('put', `ar/customers/${custB}/credit`, { creditLimit: '5.00' }).expect(200);
    const o = (await api('post', 'sales/portal/orders', { lines: [{ productId: svc, qty: '1' }] }, b).expect(201)).body;
    expect(o.status).toBe('draft'); expect(o.submitError).toMatch(/credit/i);
    await api('post', `sales/portal/orders/${o.id}/submit`, {}, b).expect(409);
  });

  it('tracks shipments and invoices, and stops cancellation once shipped', async () => {
    await api('put', 'sales/settings', { revenueAccountId: (await api('get', 'gl/accounts').expect(200)).body.find((x: { code: string }) => x.code === '4100').id }).expect(200);
    const ar = (await api('get', 'gl/accounts').expect(200)).body.find((x: { code: string }) => x.code === '1200').id;
    await api('put', 'ar/settings', { controlAccountId: ar }).expect(200);
    const fy = (await api('post', 'gl/fiscal-years', { startYear: new Date().getFullYear() }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('post', 'inv/gl/setup').expect(201);
    const full = (await api('get', `sales/orders/${soId}`).expect(200)).body;
    const dl = (await api('post', 'sales/deliveries', { orderId: soId, carrier: 'UPS', trackingNo: '1Z-77', lines: full.lines.map((l: { id: string; qty: string }) => ({ orderLineId: l.id, qty: l.qty })) }).expect((r) => { if (r.status !== 201) throw new Error(JSON.stringify(r.body)); })).body;
    const inv = (await api('post', `sales/orders/${soId}/invoice`, {}).expect(201)).body;
    await api('post', `ar/documents/${inv.id}/submit`).expect(201); await api('post', `ar/documents/${inv.id}/post`).expect(201);
    const o = (await api('get', `sales/portal/orders/${soId}`, undefined, a).expect(200)).body;
    expect(o.status).toBe('delivered'); expect(o.deliveries[0]).toMatchObject({ number: dl.number, carrier: 'UPS', tracking_no: '1Z-77' });
    expect(o.invoices).toHaveLength(1); expect(Number(o.invoices[0].total)).toBe(100);
    expect(JSON.stringify(o)).not.toMatch(/unit_cost|created_by|salesperson/);
    expect(msg(await api('post', `sales/portal/orders/${soId}/cancel`, {}, a).expect(409))).toMatch(/no longer be cancelled/);
  });

  it('lets a customer cancel an order that has not shipped, releasing the reservation', async () => {
    const o = (await api('post', 'sales/portal/orders', { lines: [{ productId: w1, qty: '3' }] }, a).expect(201)).body;
    const before = Number((await ctx.pool.query(`SELECT COALESCE(sum(qty - fulfilled_qty), 0) AS q FROM inv_reservations WHERE product_id = $1 AND status = 'active'`, [w1])).rows[0].q);
    const c = (await api('post', `sales/portal/orders/${o.id}/cancel`, { reason: 'Ordered by mistake' }, a).expect(201)).body;
    expect(c.status).toBe('cancelled');
    const after = Number((await ctx.pool.query(`SELECT COALESCE(sum(qty - fulfilled_qty), 0) AS q FROM inv_reservations WHERE product_id = $1 AND status = 'active'`, [w1])).rows[0].q);
    expect(after).toBe(before - 3);
  });

  it('links users only to customers of the company', async () => {
    const sup = (await api('post', 'parties', { code: 'SUP', legalName: 'Supplier', isSupplier: true }).expect(201)).body.id;
    const uid = (await api('get', 'iam/users').expect(200)).body.find((u: { email: string }) => u.email === 'a@cust.local').id;
    await api('post', 'sales/portal/users', { userId: uid, customerId: sup }).expect(400);
    expect((await api('get', 'sales/portal/users').expect(200)).body).toHaveLength(2);
    await api('delete', `sales/portal/users/${uid}`).expect(200);
    await api('get', 'sales/portal/me', undefined, a).expect(403);
  });
});
