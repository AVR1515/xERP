import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { available, classifyAbc, cycleDue, variance } from './counts-rules';

describe('count rules', () => {
  it('classifies ABC by cumulative value', () => {
    const c = classifyAbc([{ id: 'a', value: '800' }, { id: 'b', value: '120' }, { id: 'c', value: '50' }, { id: 'd', value: '20' }, { id: 'e', value: '10' }, { id: 'z', value: '0' }]);
    expect([...'abcdez'].map((k) => c.get(k))).toEqual(['A', 'B', 'B', 'C', 'C', 'C']);
  });
  it('decides when a cycle count is due', () => {
    expect(cycleDue('A', null, '2026-06-01')).toEqual({ due: true, daysSince: null });
    expect(cycleDue('A', '2026-05-01', '2026-05-31')).toEqual({ due: true, daysSince: 30 });
    expect(cycleDue('A', '2026-05-02', '2026-05-31')).toEqual({ due: false, daysSince: 29 });
    expect(cycleDue('C', '2026-01-01', '2026-06-01').due).toBe(false);
  });
  it('computes variance and availability', () => {
    expect(variance('50', '47')).toBe('-3'); expect(variance('50', null)).toBeNull(); expect(available('70', '30')).toBe('40');
  });
});

describe('availability, reservations and counts API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, admin: string, ea: string;
  let P: string, Q: string, LOT: string, SER: string, w1: string, w2: string, l1: string, l2: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c1 }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  const mv = (type: string, productId: string, locationId: string, qty: string, extra: object = {}, st = 201) => api('post', 'inv/moves', { movementType: type, date: '2026-06-01', lines: [{ productId, locationId, qty, ...extra }] }).expect(st);
  const avail = async (productId: string, wh: string) => (await api('get', `inv/availability?productId=${productId}&warehouseId=${wh}`).expect(200)).body[0];

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    c1 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    const prod = async (sku: string) => (await api('post', 'catalog/products', { sku, name: sku, baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    P = await prod('P'); Q = await prod('Q'); LOT = await prod('LOT'); SER = await prod('SER');
    w1 = (await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201)).body.id;
    w2 = (await api('post', 'inv/warehouses', { code: 'W2', name: 'Two' }).expect(201)).body.id;
    l1 = (await api('get', `inv/locations?warehouseId=${w1}`)).body[0].id; l2 = (await api('get', `inv/locations?warehouseId=${w2}`)).body[0].id;
    await api('put', `inv/tracking/${LOT}`, { tracking: 'lot' }).expect(200);
    await api('put', `inv/tracking/${SER}`, { tracking: 'serial' }).expect(200);
    await mv('RECEIPT', P, l1, '100', { unitCost: '2' }); await mv('RECEIPT', P, l2, '50', { unitCost: '2' });
    await mv('RECEIPT', Q, l2, '10', { unitCost: '50' });
    await mv('RECEIPT', LOT, l1, '10', { unitCost: '1', lotNo: 'L1' });
    await mv('RECEIPT', SER, l2, '2', { unitCost: '300', serials: ['S1', 'S2'] });
  });
  afterAll(async () => { await ctx.close(); });

  it('reports on hand, reserved and available per warehouse', async () => {
    expect(await avail(P, w1)).toMatchObject({ on_hand: '100', reserved: '0', available: '100' });
    const all = (await api('get', 'inv/availability').expect(200)).body;
    expect(all.length).toBeGreaterThanOrEqual(5);
  });

  it('reserves stock, refuses over-promising and protects reserved stock from issues and transfers', async () => {
    const r = (await api('post', 'inv/reservations', { productId: P, warehouseId: w1, qty: '30', sourceType: 'sales_order', reference: 'SO-1' }).expect(201)).body;
    expect(r).toMatchObject({ status: 'active', remaining: '30.000000' });
    expect(await avail(P, w1)).toMatchObject({ reserved: '30', available: '70' });
    expect(msg(await api('post', 'inv/reservations', { productId: P, warehouseId: w1, qty: '80' }).expect(409))).toMatch(/Only 70 available/);
    expect(msg(await mv('ISSUE', P, l1, '80', {}, 409))).toMatch(/unreserved/);
    const t = (await api('post', 'inv/transfers', { fromWarehouseId: w1, toWarehouseId: w2, lines: [{ productId: P, qty: '80' }] }).expect(201)).body;
    expect(msg(await api('post', `inv/transfers/${t.id}/ship`).expect(409))).toMatch(/unreserved/);
    await api('post', `inv/transfers/${t.id}/cancel`).expect(201);
    await mv('ISSUE', P, l1, '70');
    expect(await avail(P, w1)).toMatchObject({ on_hand: '30', available: '0' });
    // fulfilling consumes the reservation, so the issue is allowed
    const f = (await api('post', `inv/reservations/${r.id}/fulfill`, { locationId: l1, qty: '10', date: '2026-06-02' }).expect(201)).body;
    expect(f.reservation).toMatchObject({ status: 'active', fulfilled_qty: '10.000000' });
    expect(await avail(P, w1)).toMatchObject({ on_hand: '20', reserved: '20', available: '0' });
    expect(msg(await api('post', `inv/reservations/${r.id}/fulfill`, { locationId: l2, date: '2026-06-02' }).expect(400))).toMatch(/warehouse/);
    expect((await api('post', `inv/reservations/${r.id}/release`, { qty: '5' }).expect(201)).body).toMatchObject({ status: 'active', remaining: '15.000000' });
    expect((await api('post', `inv/reservations/${r.id}/fulfill`, { locationId: l1, date: '2026-06-03' }).expect(201)).body.reservation.status).toBe('fulfilled');
    expect(await avail(P, w1)).toMatchObject({ on_hand: '5', reserved: '0', available: '5' });
    expect(msg(await api('post', `inv/reservations/${r.id}/release`).expect(409))).toMatch(/fulfilled/);
  });

  it('ignores expired reservations and never promises quarantined or expired lots', async () => {
    const e = (await api('post', 'inv/reservations', { productId: Q, warehouseId: w2, qty: '4', expiresOn: '2020-01-01' }).expect(201)).body;
    expect(await avail(Q, w2)).toMatchObject({ reserved: '0', available: '10' });
    expect((await api('post', 'inv/reservations/expire').expect(201)).body).toEqual({ expired: 1 });
    expect((await api('get', `inv/reservations?status=expired&productId=${Q}`).expect(200)).body[0].id).toBe(e.id);
    const lot = (await api('get', `inv/lots?productId=${LOT}`)).body[0];
    await api('post', 'inv/reservations', { productId: LOT, warehouseId: w1, qty: '3', lotId: lot.id }).expect(201);
    await ctx.pool.query(`UPDATE inv_lots SET status = 'quarantine' WHERE id = $1`, [lot.id]);
    expect(await avail(LOT, w1)).toMatchObject({ on_hand: '10', quarantined_or_expired: '10', available: '-3' });
    expect(msg(await api('post', 'inv/reservations', { productId: LOT, warehouseId: w1, qty: '1' }).expect(409))).toMatch(/Only -3 available|Only .* available/);
    await ctx.pool.query(`UPDATE inv_lots SET status = 'active' WHERE id = $1`, [lot.id]);
  });

  it('runs a physical count: snapshot, variance valuation, found stock and posting that preserves later movements', async () => {
    const k = (await api('post', 'inv/counts', { kind: 'full', warehouseId: w2, memo: 'Year-end' }).expect(201)).body;
    expect(k.number).toMatch(/^CNT-\d{4}-00001$/);
    expect(k.lines.map((l: { sku: string }) => l.sku)).toEqual(['P', 'Q']); // serial-tracked stock is excluded
    const lp = k.lines.find((l: { sku: string }) => l.sku === 'P'), lq = k.lines.find((l: { sku: string }) => l.sku === 'Q');
    await mv('ISSUE', P, l2, '5'); // movement while counting
    const e = (await api('put', `inv/counts/${k.id}/lines`, { lines: [{ lineId: lp.id, countedQty: '47' }] }).expect(200)).body;
    const ln = e.lines.find((l: { sku: string }) => l.sku === 'P');
    expect(ln).toMatchObject({ variance: '-3', variance_value: '-6.00' });
    expect(msg(await api('post', `inv/counts/${k.id}/post`, {}).expect(409))).toMatch(/not been counted/);
    await api('put', `inv/counts/${k.id}/lines`, { lines: [{ lineId: lq.id, countedQty: '10' }] }).expect(200);
    const withFound = (await api('post', `inv/counts/${k.id}/lines`, { productId: LOT, locationId: l2, lotId: (await api('get', `inv/lots?productId=${LOT}`)).body[0].id, countedQty: '4' }).expect(201)).body;
    expect(withFound.lines.find((l: { sku: string }) => l.sku === 'LOT')).toMatchObject({ system_qty: '0.000000', variance: '4' });
    expect(msg(await api('post', `inv/counts/${k.id}/lines`, { productId: SER, locationId: l2, countedQty: '1' }).expect(400))).toMatch(/Serial-tracked/);
    const posted = (await api('post', `inv/counts/${k.id}/post`, {}).expect(201)).body;
    expect(posted.status).toBe('posted');
    // system 50 at snapshot, 5 issued meanwhile, counted 47 → -3 adjustment: 50 - 5 - 3 = 42
    expect((await avail(P, w2)).on_hand).toBe('42');
    expect((await avail(LOT, w2)).on_hand).toBe('4');
    const adj = (await api('get', `inv/valuation/entries?productId=${P}`).expect(200)).body.find((x: { kind: string }) => x.kind === 'adjust_out');
    expect(adj).toMatchObject({ value: '-6.00' });
    expect(posted.lines.filter((l: { adjustment_move_id: string | null }) => l.adjustment_move_id).length).toBe(2);
    expect(msg(await api('post', `inv/counts/${k.id}/post`, {}).expect(409))).toMatch(/is posted/);
  });

  it('hides system quantities on blind counts and lets uncounted lines be skipped', async () => {
    const k = (await api('post', 'inv/counts', { kind: 'cycle', warehouseId: w2, productIds: [P], blind: true }).expect(201)).body;
    expect(k.lines[0]).toMatchObject({ system_qty: null, variance: null });
    expect((await api('post', `inv/counts/${k.id}/post`, { skipUncounted: true }).expect(201)).body.status).toBe('posted');
    const k2 = (await api('post', 'inv/counts', { kind: 'cycle', warehouseId: w2, productIds: [P] }).expect(201)).body;
    expect((await api('post', `inv/counts/${k2.id}/cancel`).expect(201)).body.status).toBe('cancelled');
    expect(msg(await api('post', 'inv/counts', { kind: 'cycle', warehouseId: w2 }).expect(400))).toMatch(/products to count/);
    expect(msg(await api('post', 'inv/counts', { kind: 'full', warehouseId: w1, locationId: l2 }).expect(400))).toMatch(/does not belong/);
  });

  it('suggests cycle counts by ABC class and due date', async () => {
    const R = (await api('post', 'catalog/products', { sku: 'R', name: 'R', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    await mv('RECEIPT', R, l2, '3', { unitCost: '1' });
    const s = (await api('get', `inv/counts/cycle-suggestions?warehouseId=${w2}`).expect(200)).body;
    const by = Object.fromEntries(s.map((x: { sku: string }) => [x.sku, x]));
    expect(by.Q).toMatchObject({ abc: 'A', due: false, days_since: 0 });
    expect(by.P).toMatchObject({ due: false });
    expect(by.R).toMatchObject({ abc: 'C', due: true, last_counted: null });
    expect(by.SER).toBeUndefined();
    expect(s[0].sku).toBe('R'); // due items come first
  });
});
