import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import type { BomDef } from './bom-rules';
import { conversionCost, costReport, opMinutes, rollup, standardConversion } from './costing-rules';

const bom = (productId: string, lines: [string, string][], base = '1'): [string, BomDef] => [productId, { productId, baseQuantity: base, lines: lines.map(([componentId, quantity]) => ({ componentId, quantity, scrapPct: '0', phantom: false })) }];

describe('costing rules', () => {
  it('rolls costs up through the levels, adding conversion at each one and reporting missing costs', () => {
    const boms = new Map([bom('bike', [['frame', '1'], ['bolt', '4']]), bom('frame', [['tube', '3']])]);
    const cost: Record<string, string | null> = { tube: '2', bolt: '0.5', ghost: null };
    const conv: Record<string, { labor: string; overhead: string }> = { frame: { labor: '4', overhead: '1' }, bike: { labor: '6', overhead: '2' } };
    const r = rollup('bike', boms, (id) => cost[id] ?? null, (id) => conv[id] ?? { labor: '0', overhead: '0' });
    expect(r).toMatchObject({ material: '13', labor: '6', overhead: '2', total: '21', missing: ['bolt'].filter(() => false) });
    expect(r.lines.find((l) => l.componentId === 'frame')).toMatchObject({ rolled: true, unitCost: '11', cost: '11' }); // 3×2 + 4 + 1
    const noCost = rollup('frame', new Map([bom('frame', [['ghost', '2']])]), (id) => cost[id] ?? null, () => ({ labor: '0', overhead: '0' }));
    expect(noCost.missing).toEqual(['ghost']); expect(noCost.total).toBe('0');
    expect(() => rollup('a', new Map([bom('a', [['b', '1']]), bom('b', [['a', '1']])]), () => '1', () => ({ labor: '0', overhead: '0' }))).toThrow(/nested/);
  });
  it('prices conversion from recorded minutes, or from standard times when none were recorded', () => {
    const op = { setupMinutes: '30', runMinutes: '6', efficiencyPct: '100', laborRate: '30', overheadRate: '12', actualMinutes: '0', qtyGood: '10' };
    expect(opMinutes(op).toFixed()).toBe('90'); expect(opMinutes({ ...op, actualMinutes: '70' }).toFixed()).toBe('70'); expect(opMinutes({ ...op, qtyGood: '0' }).toFixed()).toBe('0');
    expect(conversionCost([{ ...op, actualMinutes: '70' }])).toEqual({ minutes: '70.00', labor: '35.00', overhead: '14.00' });
    expect(standardConversion([op], '10')).toEqual({ labor: '4.5', overhead: '1.8', minutes: '9' }); // (30 + 60) min per 10 units
  });
  it('analyses variances: usage vs price on materials, plus labor and overhead', () => {
    const r = costReport({ good: '10', stdMaterial: '10', stdLabor: '3', stdOverhead: '1.2', material: '121', labor: '35', overhead: '14', mats: [{ required: '20', issued: '22', stdUnit: '5', orderQty: '10' }] });
    expect(r.standard).toMatchObject({ material: '100.00', labor: '30.00', overhead: '12.00', total: '142.00' });
    expect(r.actual).toMatchObject({ total: '170.00', unit: '17' });
    expect(r.variance).toEqual({ material: '21.00', usage: '10.00', priceMix: '11.00', labor: '5.00', overhead: '2.00', total: '28.00' });
  });
});

describe('production costing API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, c1: string, c2: string, loc: string, out: string; const p = {} as Record<'widget' | 'part', string>; const a = {} as Record<'wip' | 'labor' | 'oh' | 'var', string>;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const today = new Date().toISOString().slice(0, 10);
  const bal = async (id: string) => Number((await ctx.pool.query(`SELECT COALESCE(sum(jl.debit - jl.credit), 0)::text AS b FROM gl_journal_lines jl JOIN gl_journals j ON j.id = jl.journal_id WHERE jl.account_id = $1 AND j.status = 'posted'`, [id])).rows[0].b);
  const make = async (qty: string) => { const o = (await api('post', 'mfg/orders', { productId: p.widget, quantity: qty, sourceLocationId: loc, outputLocationId: out }).expect(201)).body; return (await api('post', `mfg/orders/${o.id}/release`).expect(201)).body as { id: string; materials: { id: string }[]; ops: { id: string }[] }; };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'K1', name: 'Cost One' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'K2', name: 'Cost Two' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    a.wip = (await api('post', 'gl/accounts', { code: '1350', name: 'Work in process', type: 'asset' }).expect(201)).body.id;
    a.labor = (await api('post', 'gl/accounts', { code: '5190', name: 'Labor applied', type: 'expense' }).expect(201)).body.id;
    a.oh = (await api('post', 'gl/accounts', { code: '5195', name: 'Overhead applied', type: 'expense' }).expect(201)).body.id;
    a.var = (await api('post', 'gl/accounts', { code: '5199', name: 'Production variance', type: 'expense' }).expect(201)).body.id;
    const fy = (await api('post', 'gl/fiscal-years', { startYear: new Date().getFullYear() }).expect(201)).body; for (const per of fy.periods) await api('post', `gl/periods/${per.id}/open`).expect(201);
    await api('post', 'inv/gl/setup').expect(201);
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    for (const k of ['widget', 'part'] as const) p[k] = (await api('post', 'catalog/products', { sku: k.toUpperCase(), name: k, baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    const wh = (await api('post', 'inv/warehouses', { code: 'MAIN', name: 'Main' }).expect(201)).body.id;
    loc = (await api('get', `inv/locations?warehouseId=${wh}`).expect(200)).body[0].id;
    out = (await api('post', 'inv/locations', { warehouseId: wh, code: 'FG', name: 'Finished goods' }).expect(201)).body.id;
    await api('post', 'inv/moves', { movementType: 'RECEIPT', date: today, lines: [{ productId: p.part, locationId: loc, qty: '200', unitCost: '5' }] }).expect(201);
    const wc = (await api('post', 'mfg/work-centers', { code: 'ASM', name: 'Assembly', laborRateHour: '30', overheadRateHour: '12' }).expect(201)).body.id;
    const rt = (await api('post', 'mfg/routings', { productId: p.widget, ops: [{ seq: 10, name: 'Assemble', workCenterId: wc, runMinutes: '6' }] }).expect(201)).body;
    const b = (await api('post', 'mfg/boms', { productId: p.widget, lines: [{ componentId: p.part, quantity: '2' }], routingId: rt.id }).expect(201)).body; await api('post', `mfg/boms/${b.id}/release`, { version: b.version }).expect(201);
  });
  afterAll(async () => { await ctx.close(); });

  it('rolls up the standard cost from stock cost and routing rates', async () => {
    const r = (await api('get', `mfg/costing/rollup/${p.widget}`).expect(200)).body;
    expect(r).toMatchObject({ material: '10', labor: '3', overhead: '1.2', total: '14.2', missing: [] });
    await api('get', `mfg/costing/rollup/${p.part}`).expect(400); // purchased item: no BOM
    await api('get', `mfg/costing/rollup/${p.widget}`, undefined, admin, c2).expect(400);
  });

  it('validates the accounting settings', async () => {
    await api('put', 'mfg/orders/settings', { wipAccountId: a.labor }).expect(400); // WIP must be an asset
    await api('put', 'mfg/orders/settings', { varianceAccountId: a.wip }).expect(400);
    const s = (await api('put', 'mfg/orders/settings', { wipAccountId: a.wip, laborAppliedAccountId: a.labor, overheadAppliedAccountId: a.oh, varianceAccountId: a.var }).expect(200)).body;
    expect(s).toMatchObject({ wipAccountId: a.wip, varianceAccountId: a.var });
  });

  it('absorbs labor and overhead into WIP and values the output at actual cost, reporting variances against standard', async () => {
    const o = await make('10');
    await api('post', `mfg/orders/${o.id}/issue`, { lines: [{ materialId: o.materials[0]!.id, quantity: '22' }] }).expect(201); // 2 more than the 20 required
    const prog = (await api('post', `mfg/orders/${o.id}/ops/${o.ops[0]!.id}/progress`, { goodQuantity: '10', minutes: '70' }).expect(201)).body;
    expect(prog).toMatchObject({ labor_value: '35.00', overhead_value: '14.00' });
    const rep = (await api('post', `mfg/orders/${o.id}/report`, { goodQuantity: '10' }).expect(201)).body;
    expect(Number(rep.received_value)).toBe(159); // 110 material + 35 labor + 14 overhead
    const done = (await api('post', `mfg/orders/${o.id}/complete`).expect(201)).body; expect(done.variance_value).toBe('0.00');
    const c = (await api('get', `mfg/costing/orders/${o.id}`).expect(200)).body;
    expect(c.standard).toMatchObject({ material: '100.00', labor: '30.00', overhead: '12.00', total: '142.00' });
    expect(c.actual).toMatchObject({ material: '110.00', total: '159.00', unit: '15.9' });
    expect(c.variance).toEqual({ material: '10.00', usage: '10.00', priceMix: '0.00', labor: '5.00', overhead: '2.00', total: '17.00' });
    expect(c.minutes).toEqual({ actual: '70.00', standard: '60.00' }); expect(c.wipBalance).toBe('0.00');
    await api('post', 'inv/gl/post-pending').expect(201);
    expect(await bal(a.labor)).toBe(-35); expect(await bal(a.oh)).toBe(-14); expect(await bal(a.wip)).toBe(0);
  });

  it('closes the cost left in WIP to the variance account when the order finishes short', async () => {
    const o = await make('10');
    await api('post', `mfg/orders/${o.id}/issue`, { lines: [{ materialId: o.materials[0]!.id, quantity: '20' }] }).expect(201);
    await api('post', `mfg/orders/${o.id}/ops/${o.ops[0]!.id}/progress`, { goodQuantity: '5', minutes: '60' }).expect(201);
    await api('post', `mfg/orders/${o.id}/report`, { goodQuantity: '5' }).expect(201);
    const done = (await api('post', `mfg/orders/${o.id}/complete`).expect(201)).body;
    expect(done.variance_value).toBe('71.00'); // 142 booked − 71 absorbed by the 5 units
    await api('post', 'inv/gl/post-pending').expect(201);
    expect(await bal(a.var)).toBe(71); expect(await bal(a.wip)).toBe(0); expect(await bal(a.labor)).toBe(-65);
    const list = (await api('get', 'mfg/costing/variances').expect(200)).body; expect(list.map((x: { sku: string }) => x.sku)).toEqual(['WIDGET', 'WIDGET']);
    expect((await api('get', 'mfg/costing/variances', undefined, admin, c2).expect(200)).body).toEqual([]);
    await api('get', `mfg/costing/orders/${o.id}`, undefined, admin, c2).expect(404);
  });
});
