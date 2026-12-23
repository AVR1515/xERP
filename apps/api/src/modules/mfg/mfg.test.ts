import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { explode, routingLoad, wouldCycle, type BomDef } from './bom-rules';

const def = (productId: string, lines: [string, string, string?, boolean?][], base = '1'): BomDef => ({ productId, baseQuantity: base, lines: lines.map(([componentId, quantity, scrapPct, phantom]) => ({ componentId, quantity, scrapPct: scrapPct ?? '0', phantom: phantom ?? false })) });

describe('BOM rules', () => {
  const boms = new Map<string, BomDef>([['bike', def('bike', [['frame', '1'], ['wheel', '2'], ['bolt', '4', '10']])], ['wheel', def('wheel', [['rim', '1'], ['spoke', '32', '5']])], ['frame', def('frame', [['tube', '3'], ['paint', '0.5']], '2')]]);
  it('explodes multiple levels with scrap and base quantity', () => {
    const r = explode('bike', '10', boms);
    const q = Object.fromEntries(r.requirements.map((x) => [x.productId, x.quantity]));
    expect(q).toEqual({ rim: '20', spoke: '672', tube: '15', paint: '2.5', bolt: '44' }); // 10×2×32×1.05 spokes; frame base 2 → 5 frames-halves
    expect(r.tree.children.map((c) => c.productId)).toEqual(['frame', 'wheel', 'bolt']);
    expect(r.tree.children[1]!.children[1]).toMatchObject({ productId: 'spoke', level: 2, quantity: '672' });
  });
  it('detects circular structures', () => {
    expect(wouldCycle('wheel', ['bike'], boms)).toBe(true); // bike contains wheel
    expect(wouldCycle('bike', ['rim'], boms)).toBe(false);
    expect(wouldCycle('x', ['x'], boms)).toBe(true);
    const loop = new Map(boms); loop.set('rim', def('rim', [['wheel', '1']]));
    expect(() => explode('wheel', '1', loop)).toThrow(/nested too deeply/);
  });
  it('computes routing load with efficiency', () => {
    const r = routingLoad([{ seq: 10, setupMinutes: '30', runMinutes: '2', efficiencyPct: '80', laborRate: '24', overheadRate: '6', capacityHoursDay: '8' }, { seq: 20, setupMinutes: '0', runMinutes: '1', efficiencyPct: '100', laborRate: '30', overheadRate: '0', capacityHoursDay: '8' }], '60');
    expect(r.operations[0]).toMatchObject({ minutes: '187.50', cost: '93.75' }); // (30+120)/0.8 = 187.5 min × 30/h
    expect(r.totalMinutes).toBe('247.50'); expect(r.conversionCost).toBe('123.75');
  });
});

describe('manufacturing master data API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, viewer: string, c1: string, c2: string; const p: Record<string, string> = {}; const wc: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  let rootBom: { id: string; version: number };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'M1', name: 'Mfg One' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'M2', name: 'Mfg Two' }).expect(201)).body.id;
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    for (const [k, type] of [['bike', 'goods'], ['wheel', 'goods'], ['rim', 'goods'], ['spoke', 'goods'], ['frame', 'goods'], ['svc', 'service']] as const) p[k] = (await api('post', 'catalog/products', { sku: k.toUpperCase(), name: k, baseUomId: ea, type }).expect(201)).body.id;
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'mfgview', name: 'mfgview' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['mfg.bom.read', 'mfg.routing.read', 'mfg.workcenters.read'] }).expect(200);
    const u = (await http().post('/api/v1/iam/users').set(h).send({ email: 'v@x.local', fullName: 'V', password: 'Mfg-Pass-123456' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/users/${u}/roles`).set(h).send({ roleIds: [role] }).expect(200);
    viewer = (await http().post('/api/v1/auth/login').send({ email: 'v@x.local', password: 'Mfg-Pass-123456' }).expect(201)).body.accessToken;
  });
  afterAll(async () => { await ctx.close(); });

  it('manages work centers', async () => {
    wc.cut = (await api('post', 'mfg/work-centers', { code: 'CUT', name: 'Cutting', laborRateHour: '24', overheadRateHour: '6', efficiencyPct: '80' }).expect(201)).body.id;
    wc.asm = (await api('post', 'mfg/work-centers', { code: 'ASM', name: 'Assembly', laborRateHour: '30' }).expect(201)).body.id;
    await api('post', 'mfg/work-centers', { code: 'cut', name: 'dup' }).expect(409);
    await api('post', 'mfg/work-centers', { code: 'X', name: 'x', efficiencyPct: '0' }).expect(400);
    const l = (await api('get', 'mfg/work-centers').expect(200)).body; expect(l.map((w: { code: string }) => w.code)).toEqual(['ASM', 'CUT']);
    await api('put', `mfg/work-centers/${wc.cut}`, { name: 'Cutting & sawing', version: l[1].version }).expect(200);
    await api('put', `mfg/work-centers/${wc.cut}`, { name: 'stale', version: l[1].version }).expect(409);
    await api('post', 'mfg/work-centers', { code: 'ASM', name: 'other co' }, admin, c2).expect(201); // codes are per company
  });

  it('builds and releases multi-level BOMs', async () => {
    const wheel = (await api('post', 'mfg/boms', { productId: p.wheel, lines: [{ componentId: p.rim, quantity: '1' }, { componentId: p.spoke, quantity: '32', scrapPct: '5' }] }).expect(201)).body;
    expect(wheel).toMatchObject({ version_no: 1, status: 'draft' });
    await api('post', 'mfg/boms', { productId: p.wheel, lines: [{ componentId: p.wheel, quantity: '1' }] }).expect(400);
    await api('post', 'mfg/boms', { productId: p.wheel, lines: [{ componentId: p.svc, quantity: '1' }] }).expect(400); // services are not stocked
    await api('post', 'mfg/boms', { productId: p.wheel, lines: [{ componentId: p.rim, quantity: '1' }, { componentId: p.rim, quantity: '2' }] }).expect(400);
    await api('post', `mfg/boms/${wheel.id}/release`, { version: wheel.version }, viewer).expect(403);
    await api('post', `mfg/boms/${wheel.id}/release`, { version: wheel.version }).expect(201);
    const bike = (await api('post', 'mfg/boms', { productId: p.bike, lines: [{ componentId: p.wheel, quantity: '2' }, { componentId: p.frame, quantity: '1' }] }).expect(201)).body; rootBom = bike;
    await api('post', `mfg/boms/${bike.id}/release`, { version: bike.version }).expect(201);
    // cycle: wheel v2 containing bike must fail on release
    const loop = (await api('post', 'mfg/boms', { productId: p.wheel, lines: [{ componentId: p.bike, quantity: '1' }] }).expect(201)).body;
    expect((await api('post', `mfg/boms/${loop.id}/release`, { version: loop.version }).expect(400)).body.error.message).toMatch(/circular/);
    await api('delete', `mfg/boms/${loop.id}`).expect(200);
    const ex = (await api('get', `mfg/boms/explode?productId=${p.bike}&quantity=10`).expect(200)).body;
    expect(Object.fromEntries(ex.requirements.map((r: { sku: string; quantity: string }) => [r.sku, r.quantity]))).toEqual({ FRAME: '10', RIM: '20', SPOKE: '672' });
    expect(ex.tree.children).toHaveLength(2); expect(ex.routing).toBeNull();
    expect((await api('get', `mfg/boms/where-used/${p.rim}`).expect(200)).body.map((w: { sku: string }) => w.sku)).toEqual(['WHEEL']);
    await api('get', `mfg/boms/explode?productId=${p.rim}`).expect(404);
  });

  it('keeps released versions immutable and versions the structure', async () => {
    await api('put', `mfg/boms/${rootBom.id}`, { description: 'x', version: rootBom.version + 1 }).expect(409);
    await expect(ctx.pool.query(`UPDATE mfg_bom_lines SET quantity = 9 WHERE bom_id = $1`, [rootBom.id])).rejects.toThrow(/released/);
    const v2 = (await api('post', `mfg/boms/${rootBom.id}/new-version`).expect(201)).body; expect(v2).toMatchObject({ version_no: 2, status: 'draft' }); expect(v2.lines).toHaveLength(2);
    await api('post', `mfg/boms/${rootBom.id}/new-version`).expect(409); // one draft at a time
    const upd = (await api('put', `mfg/boms/${v2.id}`, { lines: [{ componentId: p.wheel, quantity: '2' }, { componentId: p.frame, quantity: '1' }, { componentId: p.rim, quantity: '1', note: 'spare' }], version: v2.version }).expect(200)).body; expect(upd.lines).toHaveLength(3);
    await api('post', `mfg/boms/${v2.id}/release`, { version: upd.version }).expect(201);
    const all = (await api('get', `mfg/boms?productId=${p.bike}`).expect(200)).body; expect(all.map((b: { version_no: number; status: string }) => `${b.version_no}:${b.status}`)).toEqual(['2:active', '1:obsolete']);
    expect(all[1].effective_to).toBeTruthy();
    await api('get', `mfg/boms/${all[0].id}`, undefined, admin, c2).expect(404); // other company cannot see it
    await api('post', `mfg/boms/${all[0].id}/retire`).expect(201); await api('post', `mfg/boms/${all[0].id}/retire`).expect(409);
    await api('get', `mfg/boms/explode?productId=${p.bike}`).expect(404);
    await api('get', 'mfg/boms', undefined, viewer).expect(200); await api('post', 'mfg/boms', { productId: p.bike, lines: [] }, viewer).expect(403);
  });

  it('defines routings, links them to a BOM and reports the load', async () => {
    await api('post', 'mfg/routings', { productId: p.wheel, ops: [{ seq: 10, name: 'x', workCenterId: wc.cut }, { seq: 10, name: 'y', workCenterId: wc.asm }] }).expect(400);
    await api('post', 'mfg/routings', { productId: p.wheel, ops: [{ seq: 10, name: 'x', workCenterId: '019a0000-0000-7000-8000-000000000000' }] }).expect(400);
    const rt = (await api('post', 'mfg/routings', { productId: p.wheel, ops: [{ seq: 10, name: 'Cut spokes', workCenterId: wc.cut, setupMinutes: '30', runMinutes: '2' }, { seq: 20, name: 'Assemble', workCenterId: wc.asm, runMinutes: '1' }] }).expect(201)).body;
    expect(rt.ops).toHaveLength(2);
    const ld = (await api('get', `mfg/routings/${rt.id}/load?quantity=60`).expect(200)).body; expect(ld).toMatchObject({ totalMinutes: '247.50', conversionCost: '123.75' }); expect(ld.operations[0]).toMatchObject({ workCenter: 'CUT', minutes: '187.50' });
    const b = (await api('post', 'mfg/boms', { productId: p.wheel, routingId: rt.id, lines: [{ componentId: p.rim, quantity: '1' }, { componentId: p.spoke, quantity: '32' }] }).expect(201)).body;
    await api('post', 'mfg/boms', { productId: p.bike, routingId: rt.id, lines: [{ componentId: p.rim, quantity: '1' }] }).expect(400); // routing of another product
    await api('post', `mfg/boms/${b.id}/release`, { version: b.version }).expect(201);
    expect((await api('get', `mfg/routings/${rt.id}`).expect(200)).body.status).toBe('active');
    await api('put', `mfg/routings/${rt.id}`, { description: 'late', version: rt.version }).expect(409);
    await expect(ctx.pool.query(`DELETE FROM mfg_routing_ops WHERE routing_id = $1`, [rt.id])).rejects.toThrow(/released/);
    expect((await api('get', `mfg/boms/explode?productId=${p.wheel}&quantity=60`).expect(200)).body.routing).toMatchObject({ totalMinutes: '247.50' });
    const r2 = (await api('post', 'mfg/routings', { productId: p.wheel, ops: [{ seq: 10, name: 'Single op', workCenterId: wc.asm, runMinutes: '3' }] }).expect(201)).body; expect(r2.version_no).toBe(2);
    await api('post', `mfg/routings/${r2.id}/release`).expect(201);
    expect((await api('get', `mfg/routings?productId=${p.wheel}`).expect(200)).body.map((r: { status: string }) => r.status)).toEqual(['active', 'obsolete']);
  });
});
