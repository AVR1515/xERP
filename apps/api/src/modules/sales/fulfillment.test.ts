import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { deliveryStatus, invoicingStatus } from './sales-rules';

describe('delivery and invoicing status rules', () => {
  it('derives the order status from delivered quantities', () => {
    expect(deliveryStatus([{ qty: '5', deliveredQty: '0' }])).toBe('approved');
    expect(deliveryStatus([{ qty: '5', deliveredQty: '2' }, { qty: '3', deliveredQty: '3' }])).toBe('partially_delivered');
    expect(deliveryStatus([{ qty: '5', deliveredQty: '5' }, { qty: '3', deliveredQty: '3' }])).toBe('delivered');
    expect(deliveryStatus([])).toBe('approved');
  });
  it('derives billing progress', () => {
    expect(invoicingStatus([{ qty: '5', invoicedQty: '0' }])).toBe('none');
    expect(invoicingStatus([{ qty: '5', invoicedQty: '5' }, { qty: '3', invoicedQty: '1' }])).toBe('partial');
    expect(invoicingStatus([{ qty: '5', invoicedQty: '5' }, { qty: '3', invoicedQty: '3' }])).toBe('full');
  });
});

describe('deliveries, invoicing from orders, customer returns and credit notes', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let c1: string, c2: string, admin: string, w1: string, ser: string, svc: string, cu: string, wh: string, loc: string, rev: string, cogs: string, ar: string;
  let so: { id: string; lines: { id: string; sku: string }[] };
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': co }).send(body);
  const msg = (b: { error: { message: unknown } }) => JSON.stringify(b.error.message);
  const today = new Date().toISOString().slice(0, 10);
  const lineId = (sku: string) => so.lines.find((l) => l.sku === sku)!.id;
  const order = async () => (await api('get', `sales/orders/${so.id}`).expect(200)).body;
  const bal = async (account: string, debitPositive = true) => Number((await ctx.pool.query(`SELECT COALESCE(sum(l.debit_base - l.credit_base), 0) AS b FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE l.account_id = $1 AND j.status = 'posted'`, [account])).rows[0].b) * (debitPositive ? 1 : -1);
  const onHand = async (p: string) => Number((await ctx.pool.query('SELECT COALESCE(sum(qty), 0) AS q FROM inv_stock_levels WHERE product_id = $1', [p])).rows[0].q);
  const post = async (docId: string) => { await api('post', `ar/documents/${docId}/submit`).expect(201); return (await api('post', `ar/documents/${docId}/post`).expect(201)).body; };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    const accts = (await api('get', 'gl/accounts').expect(200)).body as { id: string; code: string }[];
    rev = accts.find((a) => a.code === '4100')!.id; ar = accts.find((a) => a.code === '1200')!.id;
    await api('put', 'ar/settings', { controlAccountId: ar }).expect(200);
    const fy = (await api('post', 'gl/fiscal-years', { startYear: new Date().getFullYear() }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('post', 'inv/gl/setup').expect(201);
    const s = (await api('get', 'inv/gl/settings').expect(200)).body; cogs = s.cogsAccountId;
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    const prod = async (sku: string, type: string) => (await api('post', 'catalog/products', { sku, name: sku, baseUomId: ea, type }).expect(201)).body.id;
    w1 = await prod('W1', 'goods'); ser = await prod('SER', 'goods'); svc = await prod('SVC', 'service');
    await api('put', `inv/tracking/${ser}`, { tracking: 'serial' }).expect(200);
    for (const p of [w1, ser]) await api('put', `inv/valuation/${p}`, { method: 'fifo' }).expect(200);
    const list = (await api('post', 'commercial/price-lists', { code: 'RETAIL', name: 'Retail', kind: 'sales', isDefault: true }).expect(201)).body.id;
    for (const [p, price] of [[w1, '10.00'], [ser, '50.00'], [svc, '100.00']] as const) await api('put', `commercial/price-lists/${list}/items`, { productId: p, price }).expect(200);
    wh = (await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201)).body.id;
    loc = (await ctx.pool.query(`SELECT id FROM inv_locations WHERE code = 'MAIN' AND company_id = $1`, [c1])).rows[0].id;
    await api('post', 'inv/moves', { movementType: 'RECEIPT', date: today, lines: [{ productId: w1, locationId: loc, qty: '30', unitCost: '2' }] }).expect(201);
    await api('post', 'inv/moves', { movementType: 'RECEIPT', date: today, lines: [{ productId: ser, locationId: loc, qty: '2', unitCost: '10', serials: ['S-1', 'S-2'] }] }).expect(201);
    cu = (await api('post', 'parties', { code: 'CU1', legalName: 'Customer One', isCustomer: true }).expect(201)).body.id;
    const d = (await api('post', 'sales/orders', { customerId: cu, warehouseId: wh, customerPo: 'PO-77', lines: [{ productId: w1, qty: '10' }, { productId: svc, qty: '1' }, { productId: ser, qty: '2' }] }).expect(201)).body;
    so = d;
  });
  afterAll(async () => { await ctx.close(); });

  it('only ships approved orders, and refuses over-delivery and missing serials', async () => {
    await api('post', 'sales/deliveries', { orderId: so.id, lines: [{ orderLineId: lineId('W1'), qty: '1' }] }).expect(409); // still a draft
    await api('post', `sales/orders/${so.id}/submit`).expect(201);
    await api('post', 'sales/deliveries', { orderId: so.id, lines: [{ orderLineId: lineId('W1'), qty: '11' }] }).expect(400);
    await api('post', 'sales/deliveries', { orderId: so.id, lines: [{ orderLineId: lineId('SER'), qty: '2' }] }).expect(400); // serials required
    await api('post', 'sales/deliveries', { orderId: so.id, lines: [{ orderLineId: '00000000-0000-4000-8000-000000000000', qty: '1' }] }).expect(400);
    await api('post', 'sales/deliveries', { orderId: so.id, lines: [] }).expect(400);
    expect(await onHand(w1)).toBe(30); // failed attempts left nothing behind
  });

  it('delivers part of an order: stock out at cost, reservation consumed, cost of sales posted, ledger reconciled', async () => {
    const dl = (await api('post', 'sales/deliveries', { orderId: so.id, carrier: 'UPS', trackingNo: '1Z999', lines: [{ orderLineId: lineId('W1'), qty: '4' }] }).expect(201)).body;
    expect(dl.number).toMatch(/^DL-\d{4}-\d{6}$/); expect(dl.lines[0]).toMatchObject({ sku: 'W1', location_code: 'MAIN', unit_cost: '2.000000' });
    expect(await onHand(w1)).toBe(26);
    const o = await order();
    expect(o.status).toBe('partially_delivered');
    expect(o.lines.find((l: { sku: string }) => l.sku === 'W1')).toMatchObject({ delivered_qty: '4.000000', open_qty: '6.000000' });
    expect(Number(o.lines.find((l: { sku: string }) => l.sku === 'W1').reserved_qty)).toBe(6);
    const av = (await api('post', 'sales/availability', { productId: w1, qty: '1' }).expect(201)).body;
    expect(Number(av.available)).toBe(20); // 26 on hand − 6 still reserved
    expect(await bal(cogs)).toBe(8);
    expect((await api('get', 'inv/gl/reconciliation').expect(200)).body).toMatchObject({ reconciled: true, difference: '0.00' });
    expect((await api('get', `sales/deliveries?orderId=${so.id}`).expect(200)).body).toHaveLength(1);
  });

  it('invoices only what was delivered, once, at the order prices; the AR invoice posts to revenue', async () => {
    expect(msg((await api('post', `sales/orders/${so.id}/invoice`, {}).expect(400)).body)).toMatch(/revenue account/);
    await api('put', 'sales/settings', { revenueAccountId: ar }).expect(400); // must be a revenue account
    await api('put', 'sales/settings', { revenueAccountId: rev }).expect(200);
    await api('post', `sales/orders/${so.id}/invoice`, { lines: [{ orderLineId: lineId('W1'), qty: '5' }] }).expect(400); // only 4 delivered
    const inv = (await api('post', `sales/orders/${so.id}/invoice`, {}).expect(201)).body;
    expect(inv).toMatchObject({ kind: 'invoice', status: 'draft', total: '40.000000' });
    expect(inv.po_number).toBe('PO-77');
    expect(msg((await api('post', `sales/orders/${so.id}/invoice`, {}).expect(409)).body)).toMatch(/Nothing is delivered/);
    expect((await order()).invoicing_status).toBe('partial');
    const posted = await post(inv.id);
    expect(posted.status).toBe('posted');
    expect(await bal(rev, false)).toBe(40); expect(await bal(ar)).toBe(40);
    expect((await api('get', `sales/orders/${so.id}/invoices`).expect(200)).body).toHaveLength(1);
    // a deleted draft frees the quantity again
    await api('post', 'sales/deliveries', { orderId: so.id, lines: [{ orderLineId: lineId('W1'), qty: '2' }] }).expect(201);
    const d2 = (await api('post', `sales/orders/${so.id}/invoice`, {}).expect(201)).body;
    expect(d2.total).toBe('20.000000');
    await api('delete', `ar/documents/${d2.id}`).expect(200);
    await post((await api('post', `sales/orders/${so.id}/invoice`, {}).expect(201)).body.id);
  });

  it('completes the order with serial items and services, and bills the rest', async () => {
    const dl = (await api('post', 'sales/deliveries', { orderId: so.id, lines: [{ orderLineId: lineId('W1'), qty: '4' }, { orderLineId: lineId('SVC'), qty: '1' }, { orderLineId: lineId('SER'), qty: '2', serials: ['S-1', 'S-2'] }] }).expect((r) => { if (r.status !== 201) throw new Error(JSON.stringify(r.body)); })).body;
    expect(dl.lines.find((l: { sku: string | null }) => l.sku === 'SER').serials).toEqual(['S-1', 'S-2']);
    expect(dl.lines.find((l: { sku: string | null }) => l.sku === 'SVC').move_id).toBeNull(); // services move no stock
    expect((await order()).status).toBe('delivered');
    expect(await onHand(w1)).toBe(20); expect(await onHand(ser)).toBe(0);
    await api('post', 'sales/deliveries', { orderId: so.id, lines: [{ orderLineId: lineId('W1'), qty: '1' }] }).expect(409); // delivered orders take no more shipments
    expect(Number((await api('post', 'sales/availability', { productId: w1, qty: '1' }).expect(201)).body.available)).toBe(20); // nothing left reserved
    const inv = (await api('post', `sales/orders/${so.id}/invoice`, {}).expect(201)).body;
    expect(Number(inv.total)).toBe(4 * 10 + 100 + 100); // 4 more W1 + the service + 2 serial units
    await post(inv.id);
    expect((await order()).invoicing_status).toBe('full');
    expect(await bal(cogs)).toBe(40); // 10 × 2 + 2 × 10
    expect((await api('get', 'inv/gl/reconciliation').expect(200)).body).toMatchObject({ reconciled: true, difference: '0.00' });
  });

  it('takes goods back at their original cost, reopens the order and credits the customer once', async () => {
    const dls = (await api('get', `sales/deliveries?orderId=${so.id}`).expect(200)).body;
    const first = (await api('get', `sales/deliveries/${[...dls].sort((a: { number: string }, b: { number: string }) => a.number.localeCompare(b.number))[0].id}`).expect(200)).body;
    const w1Line = first.lines[0].id;
    await api('post', 'sales/returns', { deliveryId: first.id, reason: 'Damaged', lines: [{ deliveryLineId: w1Line, qty: '5' }] }).expect(400); // only 4 on that delivery
    await api('post', 'sales/returns', { deliveryId: first.id, reason: '', lines: [{ deliveryLineId: w1Line, qty: '1' }] }).expect(400);
    const ret = (await api('post', 'sales/returns', { deliveryId: first.id, reason: 'Damaged in transit', lines: [{ deliveryLineId: w1Line, qty: '2' }] }).expect(201)).body;
    expect(ret.number).toMatch(/^RT-\d{4}-\d{5}$/); expect(ret.lines[0]).toMatchObject({ sku: 'W1', qty: '2.000000' });
    expect(await onHand(w1)).toBe(22);
    const o = await order();
    expect(o.status).toBe('partially_delivered');
    expect(o.lines.find((l: { sku: string }) => l.sku === 'W1')).toMatchObject({ delivered_qty: '8.000000', open_qty: '2.000000' });
    expect(await bal(cogs)).toBe(36); // returned stock reverses 2 × 2 of cost of sales
    expect((await api('get', 'inv/gl/reconciliation').expect(200)).body).toMatchObject({ reconciled: true, difference: '0.00' });
    // a serial item returns with its serial and its own cost
    const last = (await api('get', `sales/deliveries/${[...dls].sort((a: { number: string }, b: { number: string }) => a.number.localeCompare(b.number))[2].id}`).expect(200)).body;
    const serLine = last.lines.find((l: { sku: string | null }) => l.sku === 'SER').id;
    await api('post', 'sales/returns', { deliveryId: last.id, reason: 'Defective', lines: [{ deliveryLineId: serLine, qty: '1' }] }).expect(400); // serial needed
    await api('post', 'sales/returns', { deliveryId: last.id, reason: 'Defective', lines: [{ deliveryLineId: serLine, qty: '1', serials: ['S-1'] }] }).expect(201);
    expect(await onHand(ser)).toBe(1); expect(await bal(cogs)).toBe(26);
    // credit note for the first return: 2 × 10, linked to the order, only once
    const cn = (await api('post', `sales/returns/${ret.id}/credit-note`, {}).expect(201)).body;
    expect(cn).toMatchObject({ kind: 'credit_note', status: 'draft', total: '20.000000' });
    expect(msg((await api('post', `sales/returns/${ret.id}/credit-note`, {}).expect(409)).body)).toMatch(/already/);
    expect((await api('get', `sales/returns/${ret.id}`).expect(200)).body.credit_note_id).toBe(cn.id);
    const w1After = (await order()).lines.find((l: { sku: string }) => l.sku === 'W1');
    expect(Number(w1After.invoiced_qty)).toBe(8); // 10 invoiced − 2 credited
    await post(cn.id);
    expect(await bal(rev, false)).toBe(40 + 20 + 40 + 100 + 100 - 20);
    expect((await api('get', `sales/orders/${so.id}/invoices`).expect(200)).body.map((x: { kind: string }) => x.kind).sort()).toEqual(['credit_note', 'invoice', 'invoice', 'invoice']);
    // a non-restocked return changes no stock
    const before = await onHand(w1);
    await api('post', 'sales/returns', { deliveryId: first.id, reason: 'Scrap at customer', restock: false, lines: [{ deliveryLineId: w1Line, qty: '1' }] }).expect(201);
    expect(await onHand(w1)).toBe(before);
    expect((await api('get', `sales/returns?orderId=${so.id}`).expect(200)).body).toHaveLength(3);
  });

  it('keeps companies apart', async () => {
    expect((await api('get', 'sales/deliveries', undefined, c2).expect(200)).body).toHaveLength(0);
    const any = (await api('get', 'sales/deliveries').expect(200)).body[0];
    await api('get', `sales/deliveries/${any.id}`, undefined, c2).expect(404);
    await api('post', 'sales/deliveries', { orderId: so.id, lines: [{ orderLineId: lineId('W1'), qty: '1' }] }, c2).expect(404);
    await api('post', `sales/orders/${so.id}/invoice`, {}, c2).expect(404);
  });
});
