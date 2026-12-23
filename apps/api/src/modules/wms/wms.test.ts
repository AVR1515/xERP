import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { allocatePicks, scanOk, suggestPutaway, type Bin } from './wms-rules';

const bins = (...b: [string, string, string][]): Bin[] => b.map(([locationId, code, qty]) => ({ locationId, code, qty }));

describe('WMS rules', () => {
  it('allocates whole lines to one bin when possible and walks bins in code order', () => {
    const stock = new Map([['p1', bins(['b3', 'A-03', '10'], ['b1', 'A-01', '4'], ['b2', 'A-02', '6'])]]);
    const r = allocatePicks([{ lineId: 'l1', orderId: 'o1', productId: 'p1', qty: '6' }, { lineId: 'l2', orderId: 'o2', productId: 'p1', qty: '9' }], stock);
    expect(r.picks.map((p) => `${p.lineId}:${p.locationId}:${p.qty}`)).toEqual(['l1:b2:6', 'l2:b3:9']); // first bin that covers the line; bins are consumed
    expect(r.short).toEqual([]);
  });
  it('splits across the largest bins, never promises a unit twice and reports shortages', () => {
    const stock = new Map([['p1', bins(['b1', 'A-01', '4'], ['b2', 'A-02', '6'])]]);
    const r = allocatePicks([{ lineId: 'l1', orderId: 'o1', productId: 'p1', qty: '8' }, { lineId: 'l2', orderId: 'o1', productId: 'p1', qty: '5' }, { lineId: 'l3', orderId: 'o1', productId: 'px', qty: '1' }], stock);
    expect(r.picks.map((p) => `${p.lineId}:${p.locationId}:${p.qty}`)).toEqual(['l1:b1:2', 'l2:b1:2', 'l1:b2:6']); // l1 takes the largest bin first; l2 gets what is left
    expect(r.short).toEqual([{ lineId: 'l2', productId: 'p1', qty: '3' }, { lineId: 'l3', productId: 'px', qty: '1' }]);
  });
  it('suggests putaway bins by product rule, generic rule and where the item already lives, respecting capacity', () => {
    const rules = [{ locationId: 'gen', productId: null, priority: 1, maxQty: null }, { locationId: 'fast', productId: 'p1', priority: 5, maxQty: '100' }, { locationId: 'bulk', productId: 'p1', priority: 9, maxQty: '1000' }];
    const s = suggestPutaway(rules, 'p1', '30', new Map([['fast', '80'], ['bulk', '10']]), ['old', 'bulk']);
    expect(s).toEqual([{ locationId: 'bulk', reason: 'rule', room: '990' }, { locationId: 'gen', reason: 'generic_rule', room: null }, { locationId: 'old', reason: 'existing', room: null }]); // "fast" has only 20 left
  });
  it('accepts matching scans and manual entry only', () => {
    expect(scanOk(undefined, ['A-01'])).toBe(true); expect(scanOk('', ['A-01'])).toBe(true); expect(scanOk(' a-01 ', ['A-01'])).toBe(true); expect(scanOk('A-02', ['A-01', null])).toBe(false);
  });
});

describe('WMS API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, c1: string, c2: string, wh: string, rec: string, stage: string, binA: string, binB: string, p1: string, p2: string, so1: string, so2: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const today = new Date().toISOString().slice(0, 10);
  const qty = async (product: string, loc: string) => Number(((await api('get', `inv/stock?productId=${product}`).expect(200)).body.find((s: { location_id: string }) => s.location_id === loc)?.qty) ?? 0);
  let wave: { id: string; status: string; tasks: { id: string; sku: string; from_code: string; qty: string; order_number: string; order_id: string }[] };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'W1', name: 'Wms One' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'W2', name: 'Wms Two' }).expect(201)).body.id;
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    p1 = (await api('post', 'catalog/products', { sku: 'BOLT', name: 'Bolt', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    p2 = (await api('post', 'catalog/products', { sku: 'NUT', name: 'Nut', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    wh = (await api('post', 'inv/warehouses', { code: 'MAIN', name: 'Main' }).expect(201)).body.id;
    rec = (await api('get', `inv/locations?warehouseId=${wh}`).expect(200)).body[0].id;
    const loc = async (code: string) => (await api('post', 'inv/locations', { warehouseId: wh, code, name: code }).expect(201)).body.id;
    stage = await loc('STAGE'); binA = await loc('A-01'); binB = await loc('B-01');
    await api('post', 'inv/moves', { movementType: 'RECEIPT', date: today, lines: [{ productId: p1, locationId: rec, qty: '40', unitCost: '1' }, { productId: p2, locationId: binB, qty: '30', unitCost: '1' }] }).expect(201);
    await api('post', `catalog/products/${p1}/barcodes`, { code: '0123456789012', symbology: 'ean13' }).expect(201);
    const cust = (await api('post', 'parties', { code: 'C1', legalName: 'Customer', isCustomer: true }).expect(201)).body.id;
    const mk = async (lines: object[]) => { const o = (await api('post', 'sales/orders', { customerId: cust, warehouseId: wh, lines }).expect(201)).body; await api('post', `sales/orders/${o.id}/submit`).expect(201); return o.id as string; };
    so1 = await mk([{ productId: p1, qty: '15', unitPrice: '5' }, { productId: p2, qty: '10', unitPrice: '5' }]); so2 = await mk([{ productId: p1, qty: '10', unitPrice: '5' }]);
  });
  afterAll(async () => { await ctx.close(); });

  it('configures staging and putaway rules, scans codes and puts stock away', async () => {
    await api('post', 'wms/waves', { warehouseId: wh, orderIds: [so1] }).expect(409); // no staging location yet
    await api('put', 'wms/settings', { warehouseId: wh, stagingLocationId: '019a0000-0000-7000-8000-000000000000' }).expect(400);
    expect((await api('put', 'wms/settings', { warehouseId: wh, stagingLocationId: stage }).expect(200)).body[0]).toMatchObject({ staging_code: 'STAGE' });
    const rule = (await api('post', 'wms/putaway-rules', { warehouseId: wh, productId: p1, locationId: binA, priority: 1, maxQty: '100' }).expect(201)).body; expect(rule).toMatchObject({ sku: 'BOLT', location_code: 'A-01' });
    expect((await api('get', `wms/putaway/suggest?warehouseId=${wh}&productId=${p1}&qty=40`).expect(200)).body).toMatchObject([{ code: 'A-01', reason: 'rule' }, { code: 'MAIN', reason: 'existing' }].slice(0, 1).concat([{ code: 'MAIN', reason: 'existing' }]).map((x) => expect.objectContaining(x)));
    expect((await api('get', 'wms/scan?code=0123456789012').expect(200)).body).toMatchObject({ kind: 'product', sku: 'BOLT' });
    expect((await api('get', 'wms/scan?code=a-01').expect(200)).body).toMatchObject({ kind: 'location', code: 'A-01' });
    await api('get', 'wms/scan?code=nothing-here').expect(404);
    await api('post', 'wms/putaway', { productId: p1, fromLocationId: rec, toLocationId: binA, qty: '40', scanLocation: 'B-01' }).expect(400); // scanned the wrong bin
    await api('post', 'wms/putaway', { productId: p1, fromLocationId: rec, toLocationId: binA, qty: '40', scanLocation: 'A-01' }).expect(201);
    expect(await qty(p1, binA)).toBe(40); expect(await qty(p1, rec)).toBe(0);
    await api('post', 'wms/putaway', { productId: p1, fromLocationId: binA, toLocationId: binA, qty: '1' }).expect(400);
    await api('delete', `wms/putaway-rules/${rule.id}`).expect(200); await api('delete', `wms/putaway-rules/${rule.id}`).expect(404);
    expect((await api('get', 'wms/putaway-rules', undefined, admin, c2).expect(200)).body).toEqual([]);
  });

  it('builds a wave with a walking-order route and rejects orders that are not ready', async () => {
    await api('post', 'wms/waves', { warehouseId: wh, orderIds: ['019a0000-0000-7000-8000-000000000000'] }).expect(400);
    wave = (await api('post', 'wms/waves', { warehouseId: wh, orderIds: [so1, so2] }).expect(201)).body;
    expect(wave.status).toBe('open');
    expect(wave.tasks.map((t) => `${t.from_code}:${t.sku}:${Number(t.qty)}`)).toEqual(['A-01:BOLT:15', 'A-01:BOLT:10', 'B-01:NUT:10']);
    await api('post', 'wms/waves', { warehouseId: wh, orderIds: [so1, so2] }).expect(409); // already planned in an open wave
    await api('get', `wms/waves/${wave.id}`, undefined, admin, c2).expect(404);
  });

  it('confirms picks with scan checks, moving stock to staging, and handles short picks', async () => {
    const [t1, t2, t3] = wave.tasks;
    await api('post', `wms/tasks/${t1!.id}/pick`, { qty: '15', scanLocation: 'B-01' }).expect(400); // wrong bin
    await api('post', `wms/tasks/${t1!.id}/pick`, { qty: '15', scanProduct: 'NUT' }).expect(400); // wrong product
    await api('post', `wms/tasks/${t1!.id}/pick`, { qty: '99' }).expect(400);
    await api('post', `wms/tasks/${t1!.id}/pick`, { qty: '15', scanLocation: 'A-01', scanProduct: '0123456789012' }).expect(201);
    expect(await qty(p1, binA)).toBe(25); expect(await qty(p1, stage)).toBe(15);
    await api('post', `wms/tasks/${t1!.id}/pick`, { qty: '1' }).expect(409); // already closed
    await api('post', `wms/tasks/${t2!.id}/pick`, { qty: '10', scanLocation: 'A-01' }).expect(201);
    const w = (await api('post', `wms/tasks/${t3!.id}/pick`, { qty: '8', scanLocation: 'B-01', scanProduct: 'NUT' }).expect(201)).body; // 2 not found: short pick
    expect(w.status).toBe('picked'); expect(w.tasks.map((t: { status: string }) => t.status)).toEqual(['done', 'done', 'short']);
    expect(await qty(p2, stage)).toBe(8); expect(await qty(p2, binB)).toBe(22);
    await api('post', `wms/waves/${wave.id}/cancel`).expect(201); // nothing packed yet, but picks are closed so only pending tasks cancel
  });
  it('packs per order and closes the wave when everything picked is packed', async () => {
    const wv = (await api('get', `wms/waves/${wave.id}`).expect(200)).body; expect(wv.status).toBe('cancelled');
    await api('post', `wms/waves/${wave.id}/pack`, { orderId: so1, lines: [{ taskId: wave.tasks[0]!.id, qty: '1' }] }).expect(409); // closed wave
    // a fresh wave for the remaining quantity of order 1's nuts (2 short + none picked elsewhere)
    const w2 = (await api('post', 'wms/waves', { warehouseId: wh, orderIds: [so2] }).expect(201)).body; expect(w2.tasks).toHaveLength(1);
    await api('post', `wms/tasks/${w2.tasks[0].id}/pick`, { qty: '10' }).expect(201);
    await api('post', `wms/waves/${w2.id}/pack`, { orderId: so2, lines: [{ taskId: w2.tasks[0].id, qty: '20' }] }).expect(409); // more than picked
    await api('post', `wms/waves/${w2.id}/pack`, { orderId: so1, lines: [{ taskId: w2.tasks[0].id, qty: '1' }] }).expect(400); // other order
    const half = (await api('post', `wms/waves/${w2.id}/pack`, { orderId: so2, lines: [{ taskId: w2.tasks[0].id, qty: '6' }], weightKg: '2.5' }).expect(201)).body;
    expect(half.status).toBe('picked'); expect(half.packages[0]).toMatchObject({ weight_kg: '2.500' }); expect(half.packages[0].number).toMatch(/^PK-\d{5}$/);
    const done = (await api('post', `wms/waves/${w2.id}/pack`, { orderId: so2, lines: [{ taskId: w2.tasks[0].id, qty: '4' }] }).expect(201)).body;
    expect(done.status).toBe('packed'); expect(done.packages).toHaveLength(2);
    await api('post', `wms/waves/${w2.id}/cancel`).expect(409);
  });
  it('reports statistics and protects the log', async () => {
    const s = (await api('get', 'wms/stats?days=7').expect(200)).body; expect(s).toMatchObject({ picks: 4, putaways: 1, shortPicks: 1, openTasks: 0 }); expect(Number(s.unitsPicked)).toBe(43);
    await expect(ctx.pool.query('DELETE FROM wms_moves')).rejects.toThrow(/append-only/);
    expect((await api('get', 'wms/stats', undefined, admin, c2).expect(200)).body).toMatchObject({ picks: 0, scanRate: null });
    await http().get('/api/v1/wms/waves').set({ 'X-Company-Id': c1 }).expect(401);
  });
});
