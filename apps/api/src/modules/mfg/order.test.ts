import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import type { BomDef } from './bom-rules';
import { backflushIssue, byproductQty, materialCoverage, orderMaterials, outputUnitCost } from './order-rules';

const def = (productId: string, lines: [string, string, string?, boolean?][], base = '1'): BomDef => ({ productId, baseQuantity: base, lines: lines.map(([componentId, quantity, scrapPct, phantom]) => ({ componentId, quantity, scrapPct: scrapPct ?? '0', phantom: phantom ?? false })) });

describe('production order rules', () => {
  it('lists first-level materials, exploding only phantoms and adding scrap', () => {
    const boms = new Map<string, BomDef>([['chair', def('chair', [['leg', '4'], ['seat', '1', '10'], ['kit', '1', '0', true], ['sub', '2']])], ['kit', def('kit', [['screw', '8']])], ['sub', def('sub', [['tube', '1']])]]);
    const m = Object.fromEntries(orderMaterials('chair', '10', boms).map((x) => [x.componentId, x.quantity]));
    expect(m).toEqual({ leg: '40', seat: '11', screw: '80', sub: '20' }); // "sub" is a stocked sub-assembly: not exploded
  });
  it('spreads WIP over covered units and backflushes in step with output', () => {
    expect(materialCoverage([{ required: '40', issued: '20' }, { required: '11', issued: '5.5' }])).toBe('0.5');
    expect(materialCoverage([{ required: '10', issued: '15' }])).toBe('1');
    expect(outputUnitCost('99', '10', '0', '5', '0.5')).toBe('19.8');
    expect(outputUnitCost('99', '10', '0', '5', '0')).toBe('19.8'); // nothing covered → all WIP goes to what is reported
    expect(outputUnitCost('-5', '10', '0', '5')).toBe('0');
    expect(backflushIssue('11', '5.5', '10', '10')).toBe('5.5'); expect(backflushIssue('40', '45', '10', '5')).toBe('0');
    expect(byproductQty('0.5', '1', '10')).toBe('5');
  });
});

describe('production orders API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, c1: string, c2: string, loc: string, outLoc: string, wipId: string; const p = {} as Record<'chair' | 'leg' | 'seat' | 'screw' | 'sawdust', string>; const acct: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const stock = async (id: string, l = loc) => Number(((await api('get', `inv/stock?productId=${id}`).expect(200)).body.find((s: { location_id: string }) => s.location_id === l)?.qty) ?? 0);
  const today = new Date().toISOString().slice(0, 10);
  let order: { id: string; version: number; status: string; materials: { id: string; sku: string }[]; ops: { id: string }[] };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'P1', name: 'Prod One' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'P2', name: 'Prod Two' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    wipId = (await api('post', 'gl/accounts', { code: '1350', name: 'Work in process', type: 'asset' }).expect(201)).body.id;
    const fy = (await api('post', 'gl/fiscal-years', { startYear: new Date().getFullYear() }).expect(201)).body; for (const per of fy.periods) await api('post', `gl/periods/${per.id}/open`).expect(201);
    await api('post', 'inv/gl/setup').expect(201);
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    for (const k of ['chair', 'leg', 'seat', 'screw', 'sawdust'] as const) p[k] = (await api('post', 'catalog/products', { sku: k.toUpperCase(), name: k, baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    const wh = (await api('post', 'inv/warehouses', { code: 'MAIN', name: 'Main' }).expect(201)).body.id;
    loc = (await api('get', `inv/locations?warehouseId=${wh}`).expect(200)).body[0].id;
    outLoc = (await api('post', 'inv/locations', { warehouseId: wh, code: 'FG', name: 'Finished goods' }).expect(201)).body.id;
    for (const [k, q, cost] of [['leg', '100', '2'], ['seat', '50', '10'], ['screw', '500', '0.1']] as const) await api('post', 'inv/moves', { movementType: 'RECEIPT', date: today, lines: [{ productId: p[k], locationId: loc, qty: q, unitCost: cost }] }).expect(201);
    const kit = (await api('post', 'catalog/products', { sku: 'KIT', name: 'kit', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    const rel = async (productId: string, lines: object[], extra: object = {}) => { const b = (await api('post', 'mfg/boms', { productId, lines, ...extra }).expect(201)).body; await api('post', `mfg/boms/${b.id}/release`, { version: b.version }).expect(201); };
    await rel(kit, [{ componentId: p.screw, quantity: '8' }]);
    const wc = (await api('post', 'mfg/work-centers', { code: 'ASM', name: 'Assembly' }).expect(201)).body.id;
    const rt = (await api('post', 'mfg/routings', { productId: p.chair, ops: [{ seq: 10, name: 'Assemble', workCenterId: wc, runMinutes: '5' }, { seq: 20, name: 'Finish', workCenterId: wc, runMinutes: '2' }] }).expect(201)).body;
    await rel(p.chair, [{ componentId: p.leg, quantity: '4' }, { componentId: p.seat, quantity: '1', scrapPct: '10' }, { componentId: kit, quantity: '1', phantom: true }], { routingId: rt.id, outputs: [{ productId: p.sawdust, quantity: '0.5' }] });
  });
  afterAll(async () => { await ctx.close(); });

  it('creates and releases an order, freezing the BOM and routing', async () => {
    await api('post', 'mfg/orders', { productId: p.leg, quantity: '1', sourceLocationId: loc, outputLocationId: outLoc }).expect(400); // no BOM
    await api('post', 'mfg/orders', { productId: p.chair, quantity: '10', sourceLocationId: loc, outputLocationId: '019a0000-0000-7000-8000-000000000000' }).expect(400);
    const o = (await api('post', 'mfg/orders', { productId: p.chair, quantity: '10', sourceLocationId: loc, outputLocationId: outLoc }).expect(201)).body;
    expect(o).toMatchObject({ number: 'MO-00001', status: 'draft' }); expect(o.materials).toEqual([]);
    await api('post', `mfg/orders/${o.id}/issue`, { lines: [{ materialId: o.id, quantity: '1' }] }).expect(409); // not released yet
    const upd = (await api('put', `mfg/orders/${o.id}`, { quantity: '10', notes: 'Rush', version: o.version }).expect(200)).body;
    order = (await api('post', `mfg/orders/${o.id}/release`).expect(201)).body;
    expect(order.status).toBe('released');
    expect(Object.fromEntries(order.materials.map((m: Record<string, string>) => [m.sku, m.qty_required]))).toEqual({ LEG: '40.000000', SEAT: '11.000000', SCREW: '80.000000' });
    expect(order.ops).toHaveLength(2);
    expect((order as unknown as { outputs: { sku: string; qty_planned: string }[] }).outputs).toMatchObject([{ sku: 'SAWDUST', qty_planned: '5.000000' }]);
    await api('put', `mfg/orders/${o.id}`, { notes: 'x', version: upd.version + 1 }).expect(409);
    await api('get', `mfg/orders/${o.id}`, undefined, admin, c2).expect(404);
  });

  it('issues materials, records scrap and rejects bad issues', async () => {
    const mat = (sku: string) => order.materials.find((m) => m.sku === sku)!.id;
    await api('post', `mfg/orders/${order.id}/issue`, { lines: [{ materialId: '019a0000-0000-7000-8000-000000000000', quantity: '1' }] }).expect(400);
    await api('post', `mfg/orders/${order.id}/issue`, { lines: [{ materialId: mat('LEG'), quantity: '0' }] }).expect(400);
    const r = (await api('post', `mfg/orders/${order.id}/issue`, { lines: [{ materialId: mat('LEG'), quantity: '20' }, { materialId: mat('SEAT'), quantity: '1', scrap: true }] }).expect(201)).body;
    expect(r.status).toBe('in_progress'); expect(r.material_value).toBe('50.00'); // 20×2 + 1×10
    expect(r.materials.find((m: { sku: string }) => m.sku === 'SEAT')).toMatchObject({ qty_issued: '1.000000', qty_scrapped: '1.000000' });
    expect(await stock(p.leg)).toBe(80);
    expect(r.events.map((e: { kind: string }) => e.kind)).toEqual(['release', 'issue', 'scrap']);
  });

  it('reports output with backflush, by-products and WIP-based cost', async () => {
    await api('post', `mfg/orders/${order.id}/report`, { goodQuantity: '12' }).expect(400); // over the 10% allowance
    const r = (await api('post', `mfg/orders/${order.id}/report`, { goodQuantity: '5', scrapQuantity: '1', backflush: true }).expect(201)).body;
    // backflush to 50%: LEG 20 (have 20), SEAT 5.5 (have 1 → +4.5), SCREW 40
    expect(r.qty_good).toBe('5.000000'); expect(r.qty_scrap).toBe('1.000000');
    expect(r.material_value).toBe('50.00'.replace('50.00', '99.00')); // 40 + 55 (5.5 seats) + 4
    expect(await stock(p.chair, outLoc)).toBe(5); expect(await stock(p.sawdust, outLoc)).toBe(2.5);
    expect(await stock(p.seat)).toBeCloseTo(44.5, 5); expect(await stock(p.screw)).toBe(460);
    const out = r.events.find((e: { kind: string }) => e.kind === 'output'); expect(out.value).toBe('99.00'); // all WIP so far goes to the 5 units: 19.80 each
    const cost = (await ctx.pool.query(`SELECT unit_cost::text AS u FROM inv_cost_entries WHERE product_id = $1 AND kind = 'receipt' ORDER BY entry_no DESC LIMIT 1`, [p.chair])).rows[0];
    expect(cost.u).toBe('19.800000');
    expect(r.outputs[0].qty_received).toBe('2.500000');
  });

  it('tracks operation progress in sequence', async () => {
    const op1 = order.ops[0]!.id, op2 = order.ops[1]!.id;
    await api('post', `mfg/orders/${order.id}/ops/${op2}/progress`, { goodQuantity: '5' }).expect(400); // previous op passed nothing on
    await api('post', `mfg/orders/${order.id}/ops/${op1}/progress`, { goodQuantity: '5', minutes: '30' }).expect(201);
    const r = (await api('post', `mfg/orders/${order.id}/ops/${op2}/progress`, { goodQuantity: '5', scrapQuantity: '1', minutes: '12.5' }).expect(201)).body;
    expect(r.ops.map((o: { qty_good: string; actual_minutes: string }) => `${Number(o.qty_good)}/${Number(o.actual_minutes)}`)).toEqual(['5/30', '5/12.5']);
  });

  it('completes the order and keeps the history immutable', async () => {
    const r = (await api('post', `mfg/orders/${order.id}/report`, { goodQuantity: '5', backflush: true }).expect(201)).body;
    expect(r.material_value).toBe('198.00'); expect(r.received_value).toBe('198.00'); // everything issued ends up in finished goods
    expect(await stock(p.chair, outLoc)).toBe(10); expect(await stock(p.sawdust, outLoc)).toBe(5);
    await api('post', `mfg/orders/${order.id}/cancel`).expect(409);
    const done = (await api('post', `mfg/orders/${order.id}/complete`).expect(201)).body; expect(done.status).toBe('completed');
    await api('post', `mfg/orders/${order.id}/report`, { goodQuantity: '1' }).expect(409);
    await api('post', `mfg/orders/${order.id}/issue`, { lines: [{ materialId: order.materials[0]!.id, quantity: '1' }] }).expect(409);
    await expect(ctx.pool.query(`DELETE FROM mfg_order_events WHERE order_id = $1`, [order.id])).rejects.toThrow(/append-only/);
    const empty = (await api('post', 'mfg/orders', { productId: p.chair, quantity: '2', sourceLocationId: loc, outputLocationId: outLoc }).expect(201)).body;
    await api('post', `mfg/orders/${empty.id}/complete`).expect(409);
    await api('post', `mfg/orders/${empty.id}/release`).expect(201); expect((await api('post', `mfg/orders/${empty.id}/cancel`).expect(201)).body.status).toBe('cancelled');
  });

  it('posts production to the general ledger through the WIP account', async () => {
    const before = (await api('post', 'inv/gl/post-pending').expect(201)).body; expect(before.failed).toBeGreaterThan(0); // WIP account not mapped yet: production entries wait
    await api('put', 'mfg/orders/settings', { wipAccountId: acct['5100'] }).expect(400); // must be an asset
    await api('put', 'mfg/orders/settings', { wipAccountId: wipId }).expect(200);
    const after = (await api('post', 'inv/gl/post-pending').expect(201)).body; expect(after.failed).toBe(0);
    const bal = async (id: string) => Number((await ctx.pool.query(`SELECT COALESCE(sum(jl.debit - jl.credit), 0)::text AS b FROM gl_journal_lines jl JOIN gl_journals j ON j.id = jl.journal_id WHERE jl.account_id = $1 AND j.status = 'posted'`, [id])).rows[0].b);
    expect(await bal(wipId)).toBe(0); // 198 in, 198 out: nothing is left in WIP after full output
  });
});
