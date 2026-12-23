import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import type { BomDef } from './bom-rules';
import { capacityPlan } from './capacity-rules';
import { addDays, lotSize, lowLevels, runMrp, type MrpProduct, type PlanParams } from './mrp-rules';

const params = (o: Partial<PlanParams> = {}): PlanParams => ({ procurement: 'buy', leadTimeDays: 0, safetyStock: '0', lotMin: '0', lotMultiple: '0', ...o });
const prod = (productId: string, o: Partial<MrpProduct> & { p?: Partial<PlanParams> } = {}): [string, MrpProduct] => [productId, { productId, params: params(o.p), onHand: o.onHand ?? '0', receipts: o.receipts ?? [], demand: o.demand ?? [] }];
const bom = (productId: string, lines: [string, string][], base = '1'): [string, BomDef] => [productId, { productId, baseQuantity: base, lines: lines.map(([componentId, quantity]) => ({ componentId, quantity, scrapPct: '0', phantom: false })) }];
const START = '2030-01-01';

describe('MRP rules', () => {
  it('applies lot rules and finds low-level codes', () => {
    expect(lotSize('7', '10', '5')).toBe('10'); expect(lotSize('12', '10', '5')).toBe('15'); expect(lotSize('3', '0', '0')).toBe('3');
    const boms = new Map([bom('bike', [['frame', '1'], ['tube', '1']]), bom('frame', [['tube', '3']])]);
    expect(Object.fromEntries(lowLevels(['bike'], boms))).toEqual({ bike: 0, frame: 1, tube: 2 }); // tube sits under the frame, so it is planned last
  });
  it('plans multi-level make/buy orders offset by lead time, using stock and scheduled receipts', () => {
    const boms = new Map([bom('bike', [['frame', '1']]), bom('frame', [['tube', '3']])]);
    const products = new Map([
      prod('bike', { p: { procurement: 'make', leadTimeDays: 2 }, onHand: '3', demand: [{ date: '2030-01-11', qty: '10' }] }),
      prod('frame', { p: { procurement: 'make', leadTimeDays: 3 } }),
      prod('tube', { p: { leadTimeDays: 5, lotMultiple: '10' }, onHand: '4', receipts: [{ date: '2030-01-05', qty: '6' }] }),
    ]);
    const r = runMrp({ startDate: START, horizonDays: 30, products, boms });
    expect(r.planned.map((p) => `${p.productId}:${p.kind}:${p.quantity}:${p.dueDate}:${p.releaseDate}`)).toEqual([
      'bike:make:7:2030-01-11:2030-01-09', // 10 needed − 3 on hand
      'frame:make:7:2030-01-09:2030-01-06',
      'tube:buy:20:2030-01-06:2030-01-01', // 21 needed − (4 on hand + 6 on the 5th, which is too late for the 6th? no: 10 available) → shortage 11 → lot of 10s = 20
    ]);
    expect(r.messages.filter((m) => m.code === 'past_due')).toEqual([]);
  });
  it('flags orders that should already have started and receipts nobody needs', () => {
    const late = runMrp({ startDate: START, horizonDays: 30, boms: new Map(), products: new Map([prod('x', { p: { procurement: 'make', leadTimeDays: 6 }, demand: [{ date: '2030-01-03', qty: '5' }] })]) });
    expect(late.messages.map((m) => m.code)).toEqual(['past_due', 'no_bom']);
    const ex = runMrp({ startDate: START, horizonDays: 30, boms: new Map(), products: new Map([prod('y', { demand: [{ date: '2030-01-05', qty: '5' }], receipts: [{ date: '2030-01-05', qty: '5' }, { date: '2030-01-08', qty: '20' }] })]) });
    expect(ex.planned).toEqual([]); expect(ex.messages).toMatchObject([{ code: 'excess_receipt', date: '2030-01-08' }]);
  });
  it('keeps the safety stock', () => {
    const r = runMrp({ startDate: START, horizonDays: 10, boms: new Map(), products: new Map([prod('s', { onHand: '5', p: { safetyStock: '8', lotMultiple: '4' } })]) });
    expect(r.planned).toMatchObject([{ productId: 's', quantity: '4', dueDate: START }]); // 3 short → rounded to a multiple of 4
  });
  it('treats overdue demand as due on the first day and ignores what is beyond the horizon', () => {
    const r = runMrp({ startDate: START, horizonDays: 5, boms: new Map(), products: new Map([prod('z', { demand: [{ date: '2029-12-20', qty: '3' }, { date: '2030-03-01', qty: '9' }] })]) });
    expect(r.planned).toMatchObject([{ quantity: '3', dueDate: START }]);
  });
});

describe('capacity rules', () => {
  const cap = new Map([['WC', 480]]); // 8 h/day
  const job = (id: string, due: string, minutes: number) => ({ id, label: id, startDate: '2030-01-07', dueDate: due, ops: [{ seq: 10, workCenter: 'WC', minutes }] });
  it('infinite capacity shows the overload; finite pushes later jobs out', () => {
    const jobs = [job('A', '2030-01-08', 600), job('B', '2030-01-08', 600)];
    const inf = capacityPlan(jobs, cap, 'infinite', '2030-01-07', 14);
    expect(inf.overloaded.map((o) => `${o.date}:${o.minutes}`)).toEqual(['2030-01-07:960']); expect(inf.jobs.every((j) => !j.late)).toBe(true);
    const fin = capacityPlan(jobs, cap, 'finite', '2030-01-07', 14);
    expect(fin.overloaded).toEqual([]); expect(fin.jobs.map((j) => `${j.id}:${j.end}:${j.lateDays}`)).toEqual(['A:2030-01-08:0', 'B:2030-01-09:1']);
    expect(fin.load.map((l) => l.minutes)).toEqual([480, 480, 240]);
  });
  it('skips weekends and chains operations', () => {
    const r = capacityPlan([{ id: 'J', label: 'J', startDate: '2030-01-10', dueDate: '2030-01-20', ops: [{ seq: 10, workCenter: 'WC', minutes: 600 }, { seq: 20, workCenter: 'WC', minutes: 480 }] }], cap, 'finite', '2030-01-07', 14);
    expect(r.jobs[0]).toMatchObject({ start: '2030-01-10', end: '2030-01-14', late: false }); // Thu 480 + Fri 120, then Fri 360 + Mon 120 (weekend skipped)
    expect(addDays('2030-01-04', 1)).toBe('2030-01-05');
    expect(capacityPlan([job('Z', '2030-01-08', 60)], new Map(), 'finite', '2030-01-07', 7).jobs[0]!.unscheduled).toBe(true); // no capacity defined
  });
});

describe('MRP API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, c1: string, c2: string, wh: string, loc: string; const p = {} as Record<'bike' | 'frame' | 'tube', string>;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const today = new Date().toISOString().slice(0, 10); const plus = (n: number) => addDays(today, n);
  let run: { id: string; number: string; items: { id: string; sku: string; kind: string; quantity: string; due_date: string; status: string }[]; messages: { code: string; sku: string }[] };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'R1', name: 'Plan One' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'R2', name: 'Plan Two' }).expect(201)).body.id;
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    for (const k of ['bike', 'frame', 'tube'] as const) p[k] = (await api('post', 'catalog/products', { sku: k.toUpperCase(), name: k, baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    wh = (await api('post', 'inv/warehouses', { code: 'MAIN', name: 'Main' }).expect(201)).body.id;
    loc = (await api('get', `inv/locations?warehouseId=${wh}`).expect(200)).body[0].id;
    for (const [k, q] of [['tube', '20'], ['bike', '2']] as const) await api('post', 'inv/moves', { movementType: 'RECEIPT', date: today, lines: [{ productId: p[k], locationId: loc, qty: q, unitCost: '1' }] }).expect(201);
    const wc = (await api('post', 'mfg/work-centers', { code: 'ASM', name: 'Assembly' }).expect(201)).body.id;
    const rt = (await api('post', 'mfg/routings', { productId: p.bike, ops: [{ seq: 10, name: 'Assemble', workCenterId: wc, runMinutes: '60' }] }).expect(201)).body;
    const rel = async (productId: string, lines: object[], extra: object = {}) => { const b = (await api('post', 'mfg/boms', { productId, lines, ...extra }).expect(201)).body; await api('post', `mfg/boms/${b.id}/release`, { version: b.version }).expect(201); };
    await rel(p.frame, [{ componentId: p.tube, quantity: '3' }]); await rel(p.bike, [{ componentId: p.frame, quantity: '1' }], { routingId: rt.id });
    const cust = (await api('post', 'parties', { code: 'CU1', legalName: 'Customer', isCustomer: true }).expect(201)).body.id;
    const so = (await api('post', 'sales/orders', { customerId: cust, warehouseId: wh, lines: [{ productId: p.bike, qty: '5', unitPrice: '100' }] }).expect(201)).body; await api('post', `sales/orders/${so.id}/submit`).expect(201);
    const vendor = (await api('post', 'parties', { code: 'V1', legalName: 'Vendor', isSupplier: true }).expect(201)).body.id;
    const po = (await api('post', 'proc/purchase-orders', { vendorId: vendor, warehouseId: wh, expectedDate: plus(2), lines: [{ productId: p.tube, qty: '12', unitPrice: '1', neededBy: plus(2) }] }).expect(201)).body; await api('post', `proc/purchase-orders/${po.id}/submit`).expect(201);
  });
  afterAll(async () => { await ctx.close(); });

  it('stores planning parameters and the master schedule per company', async () => {
    expect((await api('get', 'mfg/mrp/params').expect(200)).body.find((x: { sku: string }) => x.sku === 'FRAME')).toMatchObject({ procurement: 'make', configured: false });
    await api('put', `mfg/mrp/params/${p.bike}`, { procurement: 'make', leadTimeDays: 2 }).expect(200);
    await api('put', `mfg/mrp/params/${p.frame}`, { leadTimeDays: 3 }).expect(200);
    const t = (await api('put', `mfg/mrp/params/${p.tube}`, { procurement: 'buy', leadTimeDays: 5, lotMultiple: '10' }).expect(200)).body; expect(t).toMatchObject({ lead_time_days: 5, lot_multiple: '10.000000', configured: true });
    await api('put', `mfg/mrp/params/${p.tube}`, { leadTimeDays: 400 }).expect(400);
    const m = (await api('post', 'mfg/mrp/mps', { productId: p.bike, dueDate: plus(20), quantity: '10', note: 'Spring batch' }).expect(201)).body; expect(m.sku).toBe('BIKE');
    await api('post', 'mfg/mrp/mps', { productId: p.bike, dueDate: plus(20), quantity: '0' }).expect(400);
    expect((await api('get', 'mfg/mrp/mps', undefined, admin, c2).expect(200)).body).toEqual([]);
  });

  it('runs MRP across sales demand, the MPS, stock and open purchase orders', async () => {
    await api('post', 'mfg/mrp/runs', { horizonDays: 0 }).expect(400);
    run = (await api('post', 'mfg/mrp/runs', { horizonDays: 60 }).expect(201)).body;
    expect(run.number).toBe('MRP-0001');
    const f = (sku: string, kind: string) => run.items.filter((i) => i.sku === sku && i.kind === kind).map((i) => `${Number(i.quantity)}@${i.due_date}`);
    expect(f('BIKE', 'make')).toEqual([`3@${today}`, `10@${plus(20)}`]); // 5 sold − 2 in stock; 10 on the MPS
    expect(f('FRAME', 'make')).toEqual([`3@${today}`, `10@${plus(18)}`]); // dependent demand sits on each order's release date
    expect(f('TUBE', 'buy')).toEqual([`10@${plus(15)}`]); // 9 + 30 needed − 20 stock − 12 inbound = 7 → one lot of 10
    expect(run.messages.filter((m) => m.code === 'past_due').map((m) => m.sku).sort()).toEqual(['BIKE', 'FRAME']);
    expect((await api('get', `mfg/mrp/runs/${run.id}`).expect(200)).body.summary).toMatchObject({ make: 4, buy: 1 });
    expect((await api('get', 'mfg/mrp/runs', undefined, admin, c2).expect(200)).body).toEqual([]);
    await api('get', `mfg/mrp/runs/${run.id}`, undefined, admin, c2).expect(404);
  });

  it('converts suggestions into production orders and requisitions, or dismisses them', async () => {
    const item = (sku: string, kind: string, i = 0) => run.items.filter((x) => x.sku === sku && x.kind === kind)[i]!;
    await api('post', `mfg/mrp/items/${item('BIKE', 'make').id}/convert`, {}).expect(400); // locations needed
    const mo = (await api('post', `mfg/mrp/items/${item('BIKE', 'make').id}/convert`, { sourceLocationId: loc, outputLocationId: loc }).expect(201)).body; expect(mo.ref).toMatch(/^mfg_order:MO-/);
    await api('post', `mfg/mrp/items/${item('BIKE', 'make').id}/convert`, { sourceLocationId: loc, outputLocationId: loc }).expect(409);
    const rq = (await api('post', `mfg/mrp/items/${item('TUBE', 'buy').id}/convert`, {}).expect(201)).body; expect(rq.ref).toMatch(/^requisition:/);
    expect((await api('post', `mfg/mrp/items/${item('FRAME', 'make').id}/dismiss`).expect(201)).body.status).toBe('dismissed');
    await api('post', `mfg/mrp/items/${item('FRAME', 'make').id}/dismiss`).expect(409);
    const after = (await api('get', `mfg/mrp/runs/${run.id}`).expect(200)).body; expect(after.items.filter((i: { status: string }) => i.status === 'proposed')).toHaveLength(2);
    const orders = (await api('get', 'mfg/orders').expect(200)).body; expect(orders).toHaveLength(1); expect(orders[0]).toMatchObject({ sku: 'BIKE', quantity: '3.000000', status: 'draft' });
    const reqs = (await api('get', 'proc/requisitions').expect(200)).body; expect(reqs.length).toBe(1);
  });

  it('loads work centers with finite and infinite capacity', async () => {
    const ord = (await api('get', 'mfg/orders').expect(200)).body[0]; await api('post', `mfg/orders/${ord.id}/release`).expect(201); // 3 bikes × 60 min = 180 min
    const inf = (await api('get', `mfg/mrp/capacity?mode=infinite&days=30&runId=${run.id}`).expect(200)).body;
    expect(inf.jobs).toHaveLength(2); // the released order + the remaining MRP suggestion for 10 bikes (600 min)
    expect(inf.load.reduce((s: number, l: { minutes: number }) => s + l.minutes, 0)).toBe(780);
    const fin = (await api('get', `mfg/mrp/capacity?mode=finite&days=30&runId=${run.id}`).expect(200)).body;
    expect(fin.overloaded).toEqual([]); expect(fin.mode).toBe('finite');
    expect((await api('get', 'mfg/mrp/capacity?mode=finite&days=30', undefined, admin, c2).expect(200)).body.jobs).toEqual([]);
  });
});
