import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { addDays, laborCost, nextDue, reliability } from './mnt-rules';

describe('maintenance rules', () => {
  it('repeats plans from the day the work was done and prices labor', () => {
    expect(nextDue('2030-01-31', 30)).toBe('2030-03-02'); expect(addDays('2030-12-31', 1)).toBe('2031-01-01');
    expect(laborCost(90, '40')).toBe('60.00'); expect(laborCost(20, '45')).toBe('15.00'); expect(laborCost(0, '45')).toBe('0.00');
  });
  it('computes availability, MTTR and MTBF', () => {
    expect(reliability(10, [])).toEqual({ failures: 0, downtimeMinutes: 0, availability: '100.00', mttrMinutes: null, mtbfHours: null });
    const r = reliability(10, [{ downtimeMinutes: 120 }, { downtimeMinutes: 60 }]); // 14,400 min period
    expect(r).toEqual({ failures: 2, downtimeMinutes: 180, availability: '98.75', mttrMinutes: '90.0', mtbfHours: '118.5' }); // (14400−180)/2/60
  });
});

describe('maintenance API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, c1: string, c2: string, asset: string, planId: string, part: string, loc: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'M1', name: 'Maint One' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'M2', name: 'Maint Two' }).expect(201)).body.id;
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    part = (await api('post', 'catalog/products', { sku: 'BELT', name: 'Drive belt', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    const wh = (await api('post', 'inv/warehouses', { code: 'MAIN', name: 'Main' }).expect(201)).body.id;
    loc = (await api('get', `inv/locations?warehouseId=${wh}`).expect(200)).body[0].id;
    await api('post', 'inv/moves', { movementType: 'RECEIPT', date: today, lines: [{ productId: part, locationId: loc, qty: '10', unitCost: '25' }] }).expect(201);
  });
  afterAll(async () => { await ctx.close(); });

  it('registers equipment per company', async () => {
    const wc = (await api('post', 'mfg/work-centers', { code: 'PRS', name: 'Press line' }).expect(201)).body.id;
    asset = (await api('post', 'mnt/assets', { code: 'PRESS-1', name: 'Hydraulic press', workCenterId: wc, serialNo: 'SN-77', laborRateHour: '40' }).expect(201)).body.id;
    await api('post', 'mnt/assets', { code: 'press-1', name: 'Dup' }).expect(409);
    await api('post', 'mnt/assets', { code: 'X', name: 'X', workCenterId: '019a0000-0000-7000-8000-000000000000' }).expect(400);
    expect((await api('get', 'mnt/assets').expect(200)).body).toMatchObject([{ code: 'PRESS-1', work_center: 'PRS', down: false, open_orders: 0 }]);
    expect((await api('get', 'mnt/assets', undefined, admin, c2).expect(200)).body).toEqual([]);
  });

  it('generates preventive work orders from plans and reschedules from the day the work was done', async () => {
    planId = (await api('post', 'mnt/plans', { assetId: asset, name: 'Monthly lubrication', instructions: 'Grease all fittings', intervalDays: 30, firstDue: today }).expect(201)).body.id;
    await api('post', 'mnt/plans', { assetId: asset, name: 'x', intervalDays: 0, firstDue: today }).expect(400);
    const g = (await api('post', 'mnt/plans/generate', {}).expect(201)).body; expect(g.generated).toBe(1);
    expect((await api('post', 'mnt/plans/generate', {}).expect(201)).body.generated).toBe(0); // already has an open order
    const o = (await api('get', `mnt/orders/${g.orderIds[0]}`).expect(200)).body; expect(o).toMatchObject({ number: 'MT-00001', kind: 'preventive', status: 'open', title: 'Monthly lubrication' });
    await api('post', `mnt/orders/${o.id}/start`).expect(201); await api('post', `mnt/orders/${o.id}/start`).expect(409);
    const done = (await api('post', `mnt/orders/${o.id}/complete`, { resolution: 'Done', laborMinutes: 90 }).expect(201)).body;
    expect(done).toMatchObject({ status: 'completed', labor_cost: '60.00' });
    const p = (await api('get', 'mnt/plans').expect(200)).body[0]; expect(p).toMatchObject({ last_done: today, next_due: addDays(today, 30) });
    expect((await api('post', 'mnt/plans/generate', { leadDays: 30 }).expect(201)).body.generated).toBe(1); // due within the lead time
    await api('patch', `mnt/plans/${planId}`, { active: false }).expect(200);
    await api('post', 'mnt/plans/generate', { leadDays: 365 }).expect(201); // inactive plans are skipped, so nothing new
    expect((await api('get', 'mnt/orders?status=open').expect(200)).body).toHaveLength(1);
  });

  it('handles a breakdown: stops the asset, issues spare parts from stock and records downtime', async () => {
    const o = (await api('post', 'mnt/orders', { assetId: asset, kind: 'corrective', title: 'Hydraulic leak', stopped: true }).expect(201)).body;
    expect(o).toMatchObject({ priority: 'high', stopped: true });
    expect((await api('get', 'mnt/assets').expect(200)).body[0].down).toBe(true);
    await api('post', `mnt/orders/${o.id}/parts`, { productId: part, locationId: loc, quantity: '100' }).expect(409); // not enough stock
    const w = (await api('post', `mnt/orders/${o.id}/parts`, { productId: part, locationId: loc, quantity: '2' }).expect(201)).body;
    expect(w).toMatchObject({ status: 'in_progress', parts_cost: '50.00' }); expect(w.parts).toMatchObject([{ sku: 'BELT', quantity: '2.000000', cost: '50.00' }]);
    expect(Number((await api('get', `inv/stock?productId=${part}`).expect(200)).body[0].qty)).toBe(8);
    await api('post', `mnt/orders/${o.id}/cancel`).expect(409); // work already started
    await api('post', `mnt/orders/${o.id}/complete`, { resolution: 'Replaced seal', laborMinutes: 120, downtimeMinutes: 180 }).expect(201);
    const final = (await api('get', `mnt/orders/${o.id}`).expect(200)).body; expect(final).toMatchObject({ labor_cost: '80.00', parts_cost: '50.00', downtime_minutes: 180 });
    expect((await api('get', 'mnt/assets').expect(200)).body[0].down).toBe(false);
    await api('post', `mnt/orders/${o.id}/parts`, { productId: part, locationId: loc, quantity: '1' }).expect(409); // closed
    await api('post', `mnt/orders/${o.id}/complete`, { resolution: 'again', laborMinutes: 1 }).expect(409);
    await api('get', `mnt/orders/${o.id}`, undefined, admin, c2).expect(404);
  });

  it('reports reliability and cost, cancels untouched orders, retires assets and enforces access', async () => {
    const m = (await api('get', 'mnt/metrics?days=30').expect(200)).body[0];
    expect(m).toMatchObject({ code: 'PRESS-1', failures: 1, downtimeMinutes: 180, mttrMinutes: '180.0', orders: 2, preventiveOrders: 1, laborCost: '140.00', partsCost: '50.00' });
    expect(Number(m.availability)).toBeCloseTo(100 - (180 / (30 * 1440)) * 100, 1);
    const extra = (await api('post', 'mnt/orders', { assetId: asset, kind: 'corrective', title: 'Noise' }).expect(201)).body;
    expect((await api('post', `mnt/orders/${extra.id}/cancel`).expect(201)).body.status).toBe('cancelled');
    const open = (await api('get', 'mnt/orders?status=open').expect(200)).body; await api('delete', `mnt/assets/${asset}`).expect(409); // open preventive order
    for (const x of open) await api('post', `mnt/orders/${x.id}/cancel`).expect(201);
    expect((await api('delete', `mnt/assets/${asset}`).expect(200)).body.status).toBe('retired');
    await api('post', 'mnt/orders', { assetId: asset, kind: 'corrective', title: 'x' }).expect(409);
    await api('get', 'mnt/metrics', undefined, admin, c2).expect(200);
    await http().get('/api/v1/mnt/assets').set({ 'X-Company-Id': c1 }).expect(401);
  });
});
