import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { expiryFor, fefoAllocate, lotBlock } from './inv-rules';

describe('lot rules', () => {
  it('derives expiry from manufacturing date and shelf life', () => {
    expect(expiryFor('2027-01-01', '2026-01-01', 30)).toBe('2027-01-01');
    expect(expiryFor(null, '2026-01-15', 30)).toBe('2026-02-14');
    expect(expiryFor(null, null, 30)).toBeNull();
  });
  it('blocks quarantined and expired lots', () => {
    expect(lotBlock('active', '2026-06-01', '2026-05-31')).toBeNull();
    expect(lotBlock('active', '2026-06-01', '2026-06-01')).toBeNull();
    expect(lotBlock('active', '2026-06-01', '2026-06-02')).toMatch(/expired/);
    expect(lotBlock('quarantine', null, '2026-01-01')).toMatch(/quarantine/);
  });
  it('allocates first-expired-first-out, lots without expiry last', () => {
    const r = fefoAllocate([
      { lotId: 'c', locationId: 'x', qty: '10', expiry: null },
      { lotId: 'b', locationId: 'x', qty: '4', expiry: '2026-09-01' },
      { lotId: 'a', locationId: 'x', qty: '3', expiry: '2026-03-01' },
    ], '8');
    expect(r.allocations).toEqual([{ lotId: 'a', locationId: 'x', qty: '3' }, { lotId: 'b', locationId: 'x', qty: '4' }, { lotId: 'c', locationId: 'x', qty: '1' }]);
    expect(fefoAllocate([{ lotId: 'a', locationId: 'x', qty: '3', expiry: null }], '5')).toMatchObject({ shortfall: '2' });
  });
});

describe('lots, serials and traceability API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, admin: string, ea: string, milk: string, laptop: string, plain: string;
  let wh1: string, wh2: string, loc1: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'patch' | 'put', path: string, body?: object) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c1 }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  const move = (type: string, date: string, line: object, expect_ = 201) => api('post', 'inv/moves', { movementType: type, date, lines: [{ productId: milk, locationId: loc1, ...line }] }).expect(expect_);

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    c1 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    const prod = async (sku: string) => (await api('post', 'catalog/products', { sku, name: sku, baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    milk = await prod('MILK'); laptop = await prod('LAPTOP'); plain = await prod('PLAIN');
    wh1 = (await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201)).body.id;
    wh2 = (await api('post', 'inv/warehouses', { code: 'W2', name: 'Two' }).expect(201)).body.id;
    loc1 = (await api('get', `inv/locations?warehouseId=${wh1}`)).body[0].id;

    await api('put', `inv/tracking/${milk}`, { tracking: 'lot', requiresExpiry: true, shelfLifeDays: 14 }).expect(200);
    await api('put', `inv/tracking/${laptop}`, { tracking: 'serial' }).expect(200);
  });
  afterAll(async () => { await ctx.close(); });

  it('enforces lot and expiry rules on receipts; reuses an existing lot', async () => {
    expect(msg(await move('RECEIPT', '2026-03-01', { qty: '10' }, 400))).toMatch(/lot is required/i);
    expect(msg(await move('RECEIPT', '2026-03-01', { qty: '10', lotNo: 'L1' }, 400))).toMatch(/expiry date is required/);
    await move('RECEIPT', '2026-03-01', { qty: '10', lotNo: 'L1', expiryDate: '2026-03-20' });
    await move('RECEIPT', '2026-03-02', { qty: '5', lotNo: 'l1' });
    await move('RECEIPT', '2026-03-02', { qty: '20', lotNo: 'L2', mfgDate: '2026-03-05' });
    const lots = (await api('get', 'inv/lots').expect(200)).body;
    expect(lots.map((l: { lot_no: string; on_hand: string; expiry_date: string }) => [l.lot_no, Number(l.on_hand), String(l.expiry_date).slice(0, 10)])).toEqual([['L2', 20, '2026-03-19'], ['L1', 15, '2026-03-20']]);
    expect(msg(await api('post', 'inv/moves', { movementType: 'RECEIPT', date: '2026-03-01', lines: [{ productId: plain, locationId: loc1, qty: '1', lotNo: 'X' }] }).expect(400))).toMatch(/not lot or serial tracked/);
  });

  it('blocks issuing expired or quarantined lots but allows writing them off', async () => {
    expect(msg(await move('ISSUE', '2026-03-25', { qty: '1', lotNo: 'L1' }, 409))).toMatch(/expired on 2026-03-20/);
    await move('ISSUE', '2026-03-10', { qty: '3', lotNo: 'L1' });
    const l2 = (await api('get', 'inv/lots').expect(200)).body.find((l: { lot_no: string }) => l.lot_no === 'L2');
    await api('patch', `inv/lots/${l2.id}`, { status: 'quarantine' }).expect(200);
    expect(msg(await move('ISSUE', '2026-03-10', { qty: '1', lotNo: 'L2' }, 409))).toMatch(/quarantine/);
    await move('ADJUSTMENT', '2026-03-10', { qty: '-2', lotNo: 'L2' });
    expect(msg(await move('ISSUE', '2026-03-10', { qty: '1', lotNo: 'NOPE' }, 404))).toMatch(/Lot not found/);
    await api('patch', `inv/lots/${l2.id}`, { status: 'active' }).expect(200);
  });

  it('suggests picks first-expired-first-out and lists expiring lots', async () => {
    const p = (await api('get', `inv/pick-suggestions?productId=${milk}&qty=25&date=2026-03-10`).expect(200)).body;
    expect(p.allocations.map((a: { lotNo: string; qty: string }) => [a.lotNo, a.qty])).toEqual([['L2', '18'], ['L1', '7']]);
    expect((await api('get', `inv/pick-suggestions?productId=${milk}&qty=100&date=2026-03-10`).expect(200)).body.shortfall).toBe('70');
    const late = (await api('get', `inv/pick-suggestions?productId=${milk}&qty=5&date=2026-03-20`).expect(200)).body;
    expect(late.allocations.map((a: { lotNo: string }) => a.lotNo)).toEqual(['L1']);
    expect((await api('get', 'inv/lots?expiringWithinDays=0').expect(200)).body.length).toBe(2) // expired relative to today counts as expiring;
  });

  it('carries lots through transfers and traces them forward and backward', async () => {
    const t = (await api('post', 'inv/transfers', { fromWarehouseId: wh1, toWarehouseId: wh2, lines: [{ productId: milk, qty: '4', lotNo: 'L1' }] }).expect(201)).body;
    expect(msg(await api('post', 'inv/transfers', { fromWarehouseId: wh1, toWarehouseId: wh2, lines: [{ productId: milk, qty: '4' }] }).expect(400))).toMatch(/lot is required/i);
    await api('post', `inv/transfers/${t.id}/ship`, { date: '2026-03-12' }).expect(201);
    await api('post', `inv/transfers/${t.id}/receive`, {}).expect(201);
    const l1 = (await api('get', 'inv/lots').expect(200)).body.find((l: { lot_no: string }) => l.lot_no === 'L1');
    const tr = (await api('get', `inv/lots/${l1.id}/trace`).expect(200)).body;
    expect(tr.stock.map((s: { warehouse_code: string; qty: string }) => [s.warehouse_code, Number(s.qty)]).sort()).toEqual([['W1', 8], ['W2', 4]]);
    expect(tr.receivedFrom.map((m: { qty: string }) => Number(m.qty))).toEqual([10, 5]);
    expect(tr.moves.filter((m: { movement_type: string }) => m.movement_type === 'TRANSFER_IN').length).toBe(2);
    expect(tr.sentTo.length).toBe(1);
    expect(Number(tr.lot.on_hand)).toBe(12);
  });

  it('tracks serial numbers through receipt, issue, return and transfer', async () => {
    const sm = (type: string, qty: string, serials: string[], date = '2026-04-01', ex = 201) => api('post', 'inv/moves', { movementType: type, date, lines: [{ productId: laptop, locationId: loc1, qty, serials }] }).expect(ex);
    expect(msg(await sm('RECEIPT', '2', ['SN1'], '2026-04-01', 400))).toMatch(/Expected 2 serial/);
    expect(msg(await sm('RECEIPT', '2', ['SN1', 'sn1'], '2026-04-01', 400))).toMatch(/Duplicate/);
    expect(msg(await api('post', 'inv/moves', { movementType: 'RECEIPT', date: '2026-04-01', lines: [{ productId: laptop, locationId: loc1, qty: '1' }] }).expect(400))).toMatch(/Expected 1 serial/);
    await sm('RECEIPT', '3', ['SN1', 'SN2', 'SN3']);
    expect(msg(await sm('RECEIPT', '1', ['sn2'], '2026-04-01', 409))).toMatch(/already in stock/);
    await sm('ISSUE', '1', ['SN1'], '2026-04-05');
    expect(msg(await sm('ISSUE', '1', ['SN1'], '2026-04-06', 409))).toMatch(/not in stock/);
    expect(msg(await sm('ISSUE', '1', ['SN9'], '2026-04-06', 404))).toMatch(/not found/);
    await sm('RECEIPT', '1', ['SN1'], '2026-04-10'); // customer return re-enters stock
    const t = (await api('post', 'inv/transfers', { fromWarehouseId: wh1, toWarehouseId: wh2, lines: [{ productId: laptop, qty: '2', serials: ['SN2', 'SN3'] }] }).expect(201)).body;
    expect(msg(await api('post', 'inv/transfers', { fromWarehouseId: wh1, toWarehouseId: wh2, lines: [{ productId: laptop, qty: '1', serials: ['SN9'] }] }).expect(400))).toMatch(/in stock at the source/);
    await api('post', `inv/transfers/${t.id}/ship`).expect(201);
    expect(msg(await api('post', `inv/transfers/${t.id}/receive`, { lines: [{ lineId: t.lines[0].id, qty: '1' }] }).expect(400))).toMatch(/in full/);
    await api('post', `inv/transfers/${t.id}/receive`, {}).expect(201);
    const h = (await api('get', `inv/serials/trace?productId=${laptop}&serialNo=sn2`).expect(200)).body;
    expect(h.serial).toMatchObject({ serial_no: 'SN2', status: 'in_stock', location_code: 'MAIN' });
    expect(h.moves.map((m: { movement_type: string }) => m.movement_type)).toEqual(['RECEIPT', 'TRANSFER_OUT', 'TRANSFER_IN', 'TRANSFER_OUT', 'TRANSFER_IN']);
    const sn1 = (await api('get', `inv/serials/trace?productId=${laptop}&serialNo=SN1`).expect(200)).body;
    expect(sn1.moves.map((m: { movement_type: string }) => m.movement_type)).toEqual(['RECEIPT', 'ISSUE', 'RECEIPT']);
    await api('get', `inv/serials/trace?productId=${laptop}&serialNo=NOPE`).expect(404);
  });

  it('refuses to change tracking while stock exists', async () => {
    expect(msg(await api('put', `inv/tracking/${milk}`, { tracking: 'none' }).expect(409))).toMatch(/stock on hand/);
    await api('put', `inv/tracking/${plain}`, { tracking: 'lot' }).expect(200);
    expect((await api('get', 'inv/tracking').expect(200)).body.map((x: { sku: string }) => x.sku)).toEqual(['LAPTOP', 'MILK', 'PLAIN']);
  });
});
