import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { allocateProportional, fifoConsume, issueValue, splitLanded } from './valuation-rules';

describe('valuation rules', () => {
  it('consumes FIFO layers, pro-rating partials and releasing exact value on full consumption', () => {
    const r = fifoConsume([{ id: 'a', remaining: '10', value: '50.00' }, { id: 'b', remaining: '10', value: '70.00' }], '12');
    expect(r).toEqual({ used: [{ id: 'a', qty: '10', value: '50.00' }, { id: 'b', qty: '2', value: '14.00' }], total: '64.00', shortfall: '0' });
    expect(fifoConsume([{ id: 'a', remaining: '3', value: '10.00' }], '5')).toMatchObject({ shortfall: '2' });
    expect(fifoConsume([{ id: 'a', remaining: '3', value: '10.00' }], '1').total).toBe('3.33');
  });
  it('allocates proportionally and always sums exactly', () => {
    const p = allocateProportional('100.00', ['1', '1', '1']);
    expect(p.reduce((a, b) => a + Number(b), 0)).toBeCloseTo(100, 2);
    expect(allocateProportional('10.00', ['3', '1'])).toEqual(['7.50', '2.50']);
    expect(() => allocateProportional('10', ['0', '0'])).toThrow();
  });
  it('splits landed cost between stock on hand and consumed units', () => {
    expect(splitLanded('50.00', '10', '10')).toEqual({ inventory: '50.00', expensed: '0.00' });
    expect(splitLanded('50.00', '10', '5')).toEqual({ inventory: '25.00', expensed: '25.00' });
    expect(splitLanded('50.00', '10', '0')).toEqual({ inventory: '0.00', expensed: '50.00' });
  });
  it('values issues under average and standard costing, plugging the last unit', () => {
    expect(issueValue('avg', '5', { qty: '20', value: '120.00' }, null)).toBe('30.00');
    expect(issueValue('avg', '20', { qty: '20', value: '120.01' }, null)).toBe('120.01');
    expect(issueValue('standard', '4', { qty: '10', value: '60.00' }, '6')).toBe('24.00');
  });
});

describe('inventory valuation API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, admin: string, ea: string, box: string;
  let fifo: string, avg: string, std: string, lc: string, wh2: string, loc: string, loc2: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c1 }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  const mv = (type: string, date: string, productId: string, qty: string, extra: object = {}, st = 201) => api('post', 'inv/moves', { movementType: type, date, lines: [{ productId, locationId: loc, qty, ...extra }] }).expect(st);
  const pos = async (productId: string) => { const r = (await api('get', 'inv/valuation').expect(200)).body.items.find((x: { product_id: string }) => x.product_id === productId); return r ? { qty: Number(r.qty), value: Number(r.value) } : { qty: 0, value: 0 }; };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    c1 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    box = (await api('post', 'catalog/uoms', { code: 'BOX', name: 'Box', baseUomId: ea, factor: '10' }).expect(201)).body.id;
    const prod = async (sku: string) => (await api('post', 'catalog/products', { sku, name: sku, baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    fifo = await prod('FIFO'); avg = await prod('AVG'); std = await prod('STD'); lc = await prod('LC');
    const w1 = (await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201)).body.id;
    wh2 = (await api('post', 'inv/warehouses', { code: 'W2', name: 'Two' }).expect(201)).body.id;
    loc = (await api('get', `inv/locations?warehouseId=${w1}`)).body[0].id;
    loc2 = (await api('get', `inv/locations?warehouseId=${wh2}`)).body[0].id;
    await api('put', `inv/valuation/${fifo}`, { method: 'fifo' }).expect(200);
    await api('put', `inv/valuation/${std}`, { method: 'standard', standardCost: '6' }).expect(200);
    await api('put', `inv/valuation/${lc}`, { method: 'fifo' }).expect(200);
  });
  afterAll(async () => { await ctx.close(); });

  it('FIFO issues oldest layers first', async () => {
    await mv('RECEIPT', '2026-01-01', fifo, '10', { unitCost: '5' });
    await mv('RECEIPT', '2026-01-05', fifo, '10', { unitCost: '7' });
    expect(await pos(fifo)).toEqual({ qty: 20, value: 120 });
    await mv('ISSUE', '2026-01-10', fifo, '12');
    expect(await pos(fifo)).toEqual({ qty: 8, value: 56 });
    const e = (await api('get', `inv/valuation/entries?productId=${fifo}`).expect(200)).body;
    expect(e[0]).toMatchObject({ kind: 'issue', value: '-64.00' });
    const layers = (await api('get', `inv/valuation/${fifo}/layers`).expect(200)).body;
    expect(layers.map((l: { qty_remaining: string; value_remaining: string }) => [Number(l.qty_remaining), Number(l.value_remaining)])).toEqual([[8, 56]]);
  });

  it('moving average recomputes on receipts and releases exact value when emptied', async () => {
    await mv('RECEIPT', '2026-01-01', avg, '10', { unitCost: '5' });
    await mv('RECEIPT', '2026-01-02', avg, '10', { unitCost: '7' });
    await mv('ISSUE', '2026-01-03', avg, '5');
    expect(await pos(avg)).toEqual({ qty: 15, value: 90 });
    await mv('RECEIPT', '2026-01-04', avg, '5', { unitCost: '10' });
    expect(await pos(avg)).toEqual({ qty: 20, value: 140 });
    await mv('ISSUE', '2026-01-05', avg, '20');
    expect(await pos(avg)).toEqual({ qty: 0, value: 0 });
  });

  it('converts the unit cost when receiving in another unit and defaults a missing cost to the last cost', async () => {
    await mv('RECEIPT', '2026-02-01', avg, '2', { unitCost: '30', uomId: box }); // 2 boxes = 20 units at 3.00
    expect(await pos(avg)).toEqual({ qty: 20, value: 60 });
    await mv('RECEIPT', '2026-02-02', avg, '10'); // no cost: uses the current average 3.00
    expect(await pos(avg)).toEqual({ qty: 30, value: 90 });
    await mv('ISSUE', '2026-02-03', avg, '30');
  });

  it('standard costing keeps stock at standard and books purchase price variance', async () => {
    await mv('RECEIPT', '2026-03-01', std, '10', { unitCost: '7' });
    expect(await pos(std)).toEqual({ qty: 10, value: 60 });
    expect((await api('get', `inv/valuation/entries?productId=${std}`).expect(200)).body[0]).toMatchObject({ kind: 'receipt', value: '60.00', variance: '10.00' });
    await mv('ISSUE', '2026-03-02', std, '4');
    expect(await pos(std)).toEqual({ qty: 6, value: 36 });
    expect(msg(await api('put', `inv/valuation/${std}`, { method: 'standard', standardCost: '9' }).expect(409))).toMatch(/revaluation/);
    const r = (await api('post', `inv/valuation/${std}/revalue`, { date: '2026-03-10', newStandardCost: '8', memo: 'annual update' }).expect(201)).body;
    expect(r).toMatchObject({ delta: '12.00', newValue: '48.00' });
    expect(await pos(std)).toEqual({ qty: 6, value: 48 });
    expect((await api('get', `inv/valuation/${std}`).expect(200)).body.standard).toBe('8');
    await api('post', `inv/valuation/${std}/revalue`, { date: '2026-03-10', valueAdjustment: '5' }).expect(400);
  });

  it('revalues FIFO stock by spreading an adjustment over the remaining layers', async () => {
    await api('post', `inv/valuation/${fifo}/revalue`, { date: '2026-03-11', valueAdjustment: '-6' }).expect(201);
    expect(await pos(fifo)).toEqual({ qty: 8, value: 50 });
    expect(msg(await api('post', `inv/valuation/${fifo}/revalue`, { date: '2026-03-11', valueAdjustment: '-500' }).expect(409))).toMatch(/negative/);
    await api('post', `inv/valuation/${fifo}/revalue`, { date: '2026-03-11', newStandardCost: '1' }).expect(400);
  });

  it('allocates landed cost: capitalises what is on hand and expenses what was already sold', async () => {
    const a = (await mv('RECEIPT', '2026-04-01', lc, '10', { unitCost: '5' })).body.moveIds[0];
    const b = (await mv('RECEIPT', '2026-04-02', lc, '10', { unitCost: '5' })).body.moveIds[0];
    await mv('ISSUE', '2026-04-03', lc, '5'); // from the first receipt
    expect(await pos(lc)).toEqual({ qty: 15, value: 75 });
    const l = (await api('post', 'inv/landed-costs', { date: '2026-04-05', basis: 'qty', memo: 'Ocean freight', charges: [{ description: 'Freight', amount: '80.00' }, { description: 'Duty', amount: '20.00' }], moveIds: [a, b] }).expect(201)).body;
    expect(l.number).toMatch(/^LC-\d{4}-00001$/);
    expect(l.targets.map((t: { allocated: string; inventory_part: string; expensed_part: string }) => [t.allocated, t.inventory_part, t.expensed_part])).toEqual([['50.00', '25.00', '25.00'], ['50.00', '50.00', '0.00']]);
    expect(await pos(lc)).toEqual({ qty: 15, value: 150 });
    const e = (await api('get', `inv/valuation/entries?productId=${lc}`).expect(200)).body.filter((x: { kind: string }) => x.kind === 'landed');
    expect(e.map((x: { value: string; variance: string }) => [x.value, x.variance]).sort()).toEqual([['25.00', '25.00'], ['50.00', '0.00']]);
    // every remaining unit now carries 10.00 (5.00 cost + 5.00 landed): 10 units release 100
    await mv('ISSUE', '2026-04-06', lc, '10');
    expect((await api('get', `inv/valuation/entries?productId=${lc}`).expect(200)).body[0]).toMatchObject({ kind: 'issue', value: '-100.00' });
    expect(msg(await api('post', 'inv/landed-costs', { date: '2026-04-05', basis: 'qty', charges: [{ description: 'x', amount: '1.00' }], moveIds: [ctx.pool ? '018f0000-0000-7000-8000-000000000000' : ''] }).expect(400))).toMatch(/costed receipt/);
  });

  it('keeps the valuation consistent with stock levels and does not cost transfers', async () => {
    await mv('RECEIPT', '2026-05-01', avg, '10', { unitCost: '4' });
    const before = await pos(avg);
    const t = (await api('post', 'inv/transfers', { fromWarehouseId: (await api('get', 'inv/warehouses')).body.find((w: { code: string }) => w.code === 'W1').id, toWarehouseId: wh2, lines: [{ productId: avg, qty: '6' }] }).expect(201)).body;
    await api('post', `inv/transfers/${t.id}/ship`).expect(201);
    await api('post', `inv/transfers/${t.id}/receive`, {}).expect(201);
    expect(await pos(avg)).toEqual(before);
    expect(msg(await mv('ISSUE', '2026-05-02', avg, '11', {}, 409))).toMatch(/Insufficient stock/);
    // invariant: valued quantity equals the sum of stock levels for every product
    const rows = (await ctx.pool.query(`SELECT p.product_id, p.qty AS valued, COALESCE((SELECT sum(qty) FROM inv_stock_levels l WHERE l.product_id = p.product_id), 0) AS physical, p.value,
      COALESCE((SELECT sum(value) FROM inv_cost_entries e WHERE e.product_id = p.product_id), 0) AS ledger FROM inv_valuation_positions p`)).rows;
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) { expect(Number(r.valued)).toBe(Number(r.physical)); expect(Number(r.value)).toBe(Number(r.ledger)); }
    void loc2;
  });

  it('protects the costing method and the append-only sub-ledger', async () => {
    expect(msg(await api('put', `inv/valuation/${avg}`, { method: 'fifo' }).expect(409))).toMatch(/while the product has stock/);
    expect(msg(await api('put', `inv/valuation/${fifo}`, { method: 'standard' }).expect(400))).toMatch(/standard cost is required|standardCost|Expected|required/i);
    await expect(ctx.pool.query('UPDATE inv_cost_entries SET value = 0')).rejects.toThrow(/append-only/);
    await expect(ctx.pool.query('DELETE FROM inv_cost_entries')).rejects.toThrow(/append-only/);
  });
});
