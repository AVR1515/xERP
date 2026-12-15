import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { applyReceipt, fitsScale, signedQty } from './inv-rules';

describe('inventory rules', () => {
  it('signs quantities by movement direction', () => {
    expect(signedQty('in', '5')).toEqual({ qty: '5' });
    expect(signedQty('out', '5')).toEqual({ qty: '-5' });
    expect(signedQty('adjust', '-2.5')).toEqual({ qty: '-2.5' });
    expect(signedQty('in', '-1')).toHaveProperty('error');
    expect(signedQty('out', '0')).toHaveProperty('error');
    expect(signedQty('transfer', '1')).toHaveProperty('error');
  });
  it('limits precision to 6 decimals', () => { expect(fitsScale('1.123456')).toBe(true); expect(fitsScale('1.1234567')).toBe(false); });
  it('applies partial receipts and detects completion', () => {
    const lines = [{ id: 'a', qty: '10', receivedQty: '0' }, { id: 'b', qty: '4', receivedQty: '1' }];
    const p = applyReceipt(lines, new Map([['a', '10']]));
    expect(p.complete).toBe(false);
    expect(p.lines[0]!.receivedQty).toBe('10');
    expect(applyReceipt(lines, new Map([['a', '10'], ['b', '3']])).complete).toBe(true);
    expect(applyReceipt(lines, new Map([['b', '4']])).error).toMatch(/more than/);
  });
});

describe('inventory API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string;
  let widget: string, ea: string, box: string, svc: string;
  let whA: string, whB: string, locA: string, locB: string, locA2: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'patch', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  const onHand = async (productId: string, locationId?: string) => (await api('get', `inv/stock?productId=${productId}${locationId ? `&locationId=${locationId}` : ''}`).expect(200)).body.reduce((a: number, r: { qty: string }) => a + Number(r.qty), 0);

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    box = (await api('post', 'catalog/uoms', { code: 'BOX', name: 'Box', baseUomId: ea, factor: '12' }).expect(201)).body.id;
    widget = (await api('post', 'catalog/products', { sku: 'W-1', name: 'Widget', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    svc = (await api('post', 'catalog/products', { sku: 'S-1', name: 'Consulting', baseUomId: ea, type: 'service' }).expect(201)).body.id;
    whA = (await api('post', 'inv/warehouses', { code: 'mia', name: 'Miami' }).expect(201)).body.id;
    whB = (await api('post', 'inv/warehouses', { code: 'sju', name: 'San Juan' }).expect(201)).body.id;
    const la = (await api('get', `inv/locations?warehouseId=${whA}`).expect(200)).body;
    locA = la[0].id;
    locB = (await api('get', `inv/locations?warehouseId=${whB}`).expect(200)).body[0].id;
    locA2 = (await api('post', 'inv/locations', { warehouseId: whA, parentId: locA, code: 'a-01-01', name: 'Aisle 1 bin 1', kind: 'bin' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('creates warehouses with a default location, upper-cased codes and unique codes', async () => {
    const w = (await api('get', 'inv/warehouses').expect(200)).body.find((x: { id: string }) => x.id === whA);
    expect(w).toMatchObject({ code: 'MIA', location_count: 2, is_transit: false });
    expect(msg(await api('post', 'inv/warehouses', { code: 'MIA', name: 'Dup' }).expect(409))).toMatch(/already exists/);
    expect(msg(await api('post', 'inv/locations', { warehouseId: whA, code: 'A-01-01', name: 'Dup' }).expect(409))).toMatch(/already exists/);
    expect(msg(await api('post', 'inv/locations', { warehouseId: whA, parentId: locB, code: 'X', name: 'x' }).expect(400))).toMatch(/same warehouse/);
  });

  it('seeds system movement types and allows custom ones', async () => {
    const t = (await api('get', 'inv/movement-types').expect(200)).body.map((x: { code: string }) => x.code);
    expect(t).toEqual(expect.arrayContaining(['RECEIPT', 'ISSUE', 'ADJUSTMENT', 'TRANSFER_OUT', 'TRANSFER_IN']));
    const c = (await api('post', 'inv/movement-types', { code: 'scrap', name: 'Scrap', direction: 'out' }).expect(201)).body;
    expect(c).toMatchObject({ code: 'SCRAP', is_system: false });
    await api('patch', `inv/movement-types/${c.id}`, { status: 'inactive' }).expect(200);
    expect(msg(await api('post', 'inv/moves', { movementType: 'SCRAP', date: '2026-01-05', lines: [{ productId: widget, locationId: locA, qty: '1' }] }).expect(400))).toMatch(/inactive/);
  });

  it('posts receipts (converting units), issues and adjustments; refuses negative stock and non-goods', async () => {
    await api('post', 'inv/moves', { movementType: 'RECEIPT', date: '2026-01-05', lines: [{ productId: widget, locationId: locA, qty: '2', uomId: box }] }).expect(201);
    expect(await onHand(widget, locA)).toBe(24);
    await api('post', 'inv/moves', { movementType: 'ISSUE', date: '2026-01-06', lines: [{ productId: widget, locationId: locA, qty: '4' }] }).expect(201);
    expect(await onHand(widget, locA)).toBe(20);
    expect(msg(await api('post', 'inv/moves', { movementType: 'ISSUE', date: '2026-01-06', lines: [{ productId: widget, locationId: locA, qty: '21' }] }).expect(409))).toMatch(/Insufficient stock/);
    expect(await onHand(widget, locA)).toBe(20);
    await api('post', 'inv/moves', { movementType: 'ADJUSTMENT', date: '2026-01-07', memo: 'count', lines: [{ productId: widget, locationId: locA, qty: '-0.5' }] }).expect(201);
    expect(await onHand(widget, locA)).toBe(19.5);
    expect(msg(await api('post', 'inv/moves', { movementType: 'RECEIPT', date: '2026-01-05', lines: [{ productId: svc, locationId: locA, qty: '1' }] }).expect(400))).toMatch(/goods/);
    expect(msg(await api('post', 'inv/moves', { movementType: 'RECEIPT', date: '2026-01-05', lines: [{ productId: widget, locationId: locA, qty: '1.1234567' }] }).expect(400))).toMatch(/decimals|decimal/);
    expect(msg(await api('post', 'inv/moves', { movementType: 'TRANSFER_IN', date: '2026-01-05', lines: [{ productId: widget, locationId: locA, qty: '1' }] }).expect(400))).toMatch(/transfers only/);
  });

  it('rolls back the whole movement when one line fails', async () => {
    const before = await onHand(widget);
    await api('post', 'inv/moves', { movementType: 'ISSUE', date: '2026-01-08', lines: [{ productId: widget, locationId: locA, qty: '1' }, { productId: widget, locationId: locA2, qty: '1' }] }).expect(409);
    expect(await onHand(widget)).toBe(before);
  });

  it('allows negative stock only in warehouses that opt in', async () => {
    await api('patch', `inv/warehouses/${whB}`, { allowNegative: true, version: 1 }).expect(200);
    await api('post', 'inv/moves', { movementType: 'ISSUE', date: '2026-01-09', lines: [{ productId: widget, locationId: locB, qty: '2' }] }).expect(201);
    expect(await onHand(widget, locB)).toBe(-2);
    await api('post', 'inv/moves', { movementType: 'ADJUSTMENT', date: '2026-01-09', lines: [{ productId: widget, locationId: locB, qty: '2' }] }).expect(201);
    expect(msg(await api('patch', `inv/warehouses/${whB}`, { name: 'x', version: 1 }).expect(409))).toMatch(/changed by someone else/);
  });

  it('keeps the ledger append-only and consistent with levels', async () => {
    const moves = (await api('get', `inv/moves?productId=${widget}`).expect(200)).body as { qty: string }[];
    const sum = moves.reduce((a, m) => a + Number(m.qty), 0);
    expect(sum).toBe(await onHand(widget));
    await expect(ctx.pool.query('UPDATE inv_stock_moves SET qty = 1')).rejects.toThrow(/append-only/);
    await expect(ctx.pool.query('DELETE FROM inv_stock_moves')).rejects.toThrow(/append-only/);
  });

  it('runs a transfer: draft → ship (stock in transit) → partial receive → receive', async () => {
    const t = (await api('post', 'inv/transfers', { fromWarehouseId: whA, toWarehouseId: whB, memo: 'Restock', lines: [{ productId: widget, qty: '10' }] }).expect(201)).body;
    expect(t).toMatchObject({ status: 'draft', from_warehouse: 'MIA', to_warehouse: 'SJU' });
    expect(t.number).toMatch(/^TRF-\d{4}-000001$/);
    expect(await onHand(widget, locA)).toBe(19.5);
    await api('post', `inv/transfers/${t.id}/ship`, { date: '2026-02-01' }).expect(201);
    expect(await onHand(widget, locA)).toBe(9.5);
    const transit = (await api('get', 'inv/stock?productId=' + widget).expect(200)).body.find((r: { is_transit: boolean }) => r.is_transit);
    expect(Number(transit.qty)).toBe(10);
    expect(msg(await api('post', `inv/transfers/${t.id}/ship`).expect(409))).toMatch(/expected draft/);
    expect(msg(await api('post', `inv/transfers/${t.id}/receive`, { lines: [{ lineId: t.lines[0].id, qty: '11' }] }).expect(400))).toMatch(/more than/);
    const part = (await api('post', `inv/transfers/${t.id}/receive`, { lines: [{ lineId: t.lines[0].id, qty: '6' }] }).expect(201)).body;
    expect(part.status).toBe('in_transit');
    expect(await onHand(widget, locB)).toBe(6);
    const done = (await api('post', `inv/transfers/${t.id}/receive`).expect(201)).body;
    expect(done.status).toBe('received');
    expect(await onHand(widget, locB)).toBe(10);
    const sum = (await api('get', 'inv/stock/summary').expect(200)).body.find((r: { sku: string }) => r.sku === 'W-1');
    expect(sum.byWarehouse.TRANSIT).toBeUndefined();
    expect(Number(sum.total)).toBe(19.5);
    await api('post', `inv/transfers/${t.id}/cancel`).expect(409);
  });

  it('cancels drafts, and returns the unreceived stock when cancelling in transit', async () => {
    const d = (await api('post', 'inv/transfers', { fromWarehouseId: whA, toWarehouseId: whB, lines: [{ productId: widget, qty: '1' }] }).expect(201)).body;
    expect((await api('post', `inv/transfers/${d.id}/cancel`).expect(201)).body.status).toBe('cancelled');
    const t = (await api('post', 'inv/transfers', { fromWarehouseId: whA, toWarehouseId: whB, lines: [{ productId: widget, qty: '4', fromLocationId: locA }] }).expect(201)).body;
    await api('post', `inv/transfers/${t.id}/ship`).expect(201);
    expect(await onHand(widget, locA)).toBe(5.5);
    expect((await api('post', `inv/transfers/${t.id}/cancel`).expect(201)).body.status).toBe('cancelled');
    expect(await onHand(widget, locA)).toBe(9.5);
  });

  it('validates transfers and refuses an insufficient source', async () => {
    expect(msg(await api('post', 'inv/transfers', { fromWarehouseId: whA, toWarehouseId: whA, lines: [{ productId: widget, qty: '1' }] }).expect(400))).toMatch(/must differ/);
    expect(msg(await api('post', 'inv/transfers', { fromWarehouseId: whA, toWarehouseId: whB, lines: [{ productId: widget, qty: '1', toLocationId: locA }] }).expect(400))).toMatch(/does not belong/);
    const t = (await api('post', 'inv/transfers', { fromWarehouseId: whA, toWarehouseId: whB, lines: [{ productId: widget, qty: '500' }] }).expect(201)).body;
    expect(msg(await api('post', `inv/transfers/${t.id}/ship`).expect(409))).toMatch(/Insufficient stock/);
    expect((await api('get', `inv/transfers/${t.id}`).expect(200)).body.status).toBe('draft');
  });

  it('refuses to deactivate warehouses or locations that hold stock and protects the transit warehouse', async () => {
    expect(msg(await api('patch', `inv/locations/${locA}`, { status: 'inactive', version: 1 }).expect(409))).toMatch(/holds stock/);
    const tw = (await api('get', 'inv/warehouses').expect(200)).body.find((w: { is_transit: boolean }) => w.is_transit);
    expect(msg(await api('patch', `inv/warehouses/${tw.id}`, { name: 'x', version: tw.version }).expect(400))).toMatch(/managed by the system/);
    expect(msg(await api('post', 'inv/moves', { movementType: 'RECEIPT', date: '2026-01-05', lines: [{ productId: widget, locationId: (await api('get', `inv/locations?warehouseId=${tw.id}`)).body[0].id, qty: '1' }] }).expect(400))).toMatch(/transfers/);
  });

  it('isolates data per company', async () => {
    expect((await api('get', 'inv/warehouses', undefined, c2).expect(200)).body).toHaveLength(0);
    expect((await api('get', 'inv/stock', undefined, c2).expect(200)).body).toHaveLength(0);
    await api('post', 'inv/moves', { movementType: 'RECEIPT', date: '2026-01-05', lines: [{ productId: widget, locationId: locA, qty: '1' }] }, c2).expect(404);
    await api('get', `inv/transfers`, undefined, c2).expect(200);
  });
});
