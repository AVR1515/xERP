import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { judge, outcome, quality, type Char } from './qa-rules';

const ch = (o: Partial<Char> = {}): Char => ({ id: 'c', name: 'Length', kind: 'measure', minValue: '9.9', maxValue: '10.1', critical: false, ...o });

describe('quality rules', () => {
  it('judges measurements against inclusive limits and pass/fail readings', () => {
    expect(judge(ch(), '10', undefined).passed).toBe(true); expect(judge(ch(), '9.9', undefined).passed).toBe(true); expect(judge(ch(), '10.1', undefined).passed).toBe(true);
    expect(judge(ch(), '9.89', undefined)).toMatchObject({ passed: false, reason: 'below minimum 9.9' });
    expect(judge(ch(), '10.11', undefined)).toMatchObject({ passed: false, reason: 'above maximum 10.1' });
    expect(judge(ch({ minValue: null }), '-50', undefined).passed).toBe(true); // only an upper limit
    expect(() => judge(ch(), null, undefined)).toThrow(/measured value/);
    expect(judge(ch({ kind: 'pass_fail' }), null, false).passed).toBe(false); expect(() => judge(ch({ kind: 'pass_fail' }), null, undefined)).toThrow(/pass\/fail/);
  });
  it('grades the failure by criticality and count, and computes yield', () => {
    const v = (passed: boolean, critical = false) => ({ charId: 'x', passed, critical });
    expect(outcome([v(true), v(true)])).toEqual({ status: 'passed', severity: null, failures: 0 });
    expect(outcome([v(true), v(false)])).toMatchObject({ status: 'failed', severity: 'minor' });
    expect(outcome([v(false), v(false)])).toMatchObject({ severity: 'major', failures: 2 });
    expect(outcome([v(true), v(false, true)])).toMatchObject({ severity: 'critical' });
    expect(quality([{ status: 'passed', inspected: '100', rejected: '0' }, { status: 'failed', inspected: '100', rejected: '5' }, { status: 'open', inspected: '9', rejected: '0' }])).toEqual({ inspections: 2, failed: 1, passRate: '50.0', defectRate: '2.50' });
    expect(quality([])).toMatchObject({ passRate: null });
  });
});

describe('quality API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, c1: string, c2: string, prod: string, loc: string, planId: string; let chars: { id: string; name: string }[] = [];
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'patch', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const readings = (len: string, finish: boolean, safe = true) => ({ results: chars.map((c) => (c.name === 'Length' ? { charId: c.id, value: len } : c.name === 'Finish' ? { charId: c.id, passed: finish } : { charId: c.id, passed: safe })) });
  const inspect = async (qty = '10') => (await api('post', 'qa/inspections', { planId, quantity: qty, lotRef: 'LOT-1' }).expect(201)).body;

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'Q1', name: 'Quality One' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'Q2', name: 'Quality Two' }).expect(201)).body.id;
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    prod = (await api('post', 'catalog/products', { sku: 'PIPE', name: 'Pipe', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    const part = (await api('post', 'catalog/products', { sku: 'STEEL', name: 'Steel', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    const wh = (await api('post', 'inv/warehouses', { code: 'MAIN', name: 'Main' }).expect(201)).body.id;
    loc = (await api('get', `inv/locations?warehouseId=${wh}`).expect(200)).body[0].id;
    await api('post', 'inv/moves', { movementType: 'RECEIPT', date: new Date().toISOString().slice(0, 10), lines: [{ productId: part, locationId: loc, qty: '100', unitCost: '1' }] }).expect(201);
    const b = (await api('post', 'mfg/boms', { productId: prod, lines: [{ componentId: part, quantity: '1' }] }).expect(201)).body; await api('post', `mfg/boms/${b.id}/release`, { version: b.version }).expect(201);
  });
  afterAll(async () => { await ctx.close(); });

  it('defines inspection plans', async () => {
    await api('post', 'qa/plans', { code: 'X', name: 'Bad', productId: prod, chars: [{ name: 'L', kind: 'measure' }] }).expect(400); // no limits
    await api('post', 'qa/plans', { code: 'X', name: 'Bad', productId: prod, chars: [{ name: 'L', kind: 'measure', minValue: '5', maxValue: '1' }] }).expect(400);
    const p = (await api('post', 'qa/plans', { code: 'PIPE-FINAL', name: 'Final inspection', productId: prod, blocking: true, chars: [
      { name: 'Length', kind: 'measure', unit: 'mm', minValue: '9.9', maxValue: '10.1' }, { name: 'Finish', kind: 'pass_fail' }, { name: 'Pressure test', kind: 'pass_fail', critical: true }] }).expect(201)).body;
    planId = p.id; chars = p.chars; expect(chars.map((c) => c.name)).toEqual(['Length', 'Finish', 'Pressure test']);
    await api('post', 'qa/plans', { code: 'pipe-final', name: 'Dup', productId: prod, chars: [{ name: 'F', kind: 'pass_fail' }] }).expect(409);
    await api('get', `qa/plans/${planId}`, undefined, admin, c2).expect(404);
    expect((await api('get', 'qa/plans', undefined, admin, c2).expect(200)).body).toEqual([]);
  });

  it('blocks completing a production order until a passing inspection exists', async () => {
    const o = (await api('post', 'mfg/orders', { productId: prod, quantity: '10', sourceLocationId: loc, outputLocationId: loc }).expect(201)).body;
    const rel = (await api('post', `mfg/orders/${o.id}/release`).expect(201)).body;
    await api('post', `mfg/orders/${o.id}/issue`, { lines: [{ materialId: rel.materials[0].id, quantity: '10' }] }).expect(201);
    await api('post', `mfg/orders/${o.id}/report`, { goodQuantity: '10' }).expect(201);
    await api('post', `mfg/orders/${o.id}/complete`).expect(409);
    const bad = (await api('post', 'qa/inspections', { planId, orderId: o.id, quantity: '10' }).expect(201)).body;
    await api('post', `qa/inspections/${bad.id}/results`, { results: [] }).expect(400);
    await api('post', `qa/inspections/${bad.id}/results`, { results: [{ charId: chars[0]!.id, value: '10' }] }).expect(400); // missing characteristics
    const failed = (await api('post', `qa/inspections/${bad.id}/results`, readings('10.5', true)).expect(201)).body;
    expect(failed).toMatchObject({ status: 'failed', qty_rejected: '10.000000' }); expect(failed.ncr.number).toBe('NCR-0001');
    await api('post', `qa/inspections/${bad.id}/results`, readings('10', true)).expect(409); // already closed
    await api('post', `mfg/orders/${o.id}/complete`).expect(409); // a failed inspection does not count
    const good = (await api('post', 'qa/inspections', { planId, orderId: o.id, quantity: '10' }).expect(201)).body;
    await api('post', `qa/inspections/${good.id}/results`, { ...readings('10', true), rejectedQuantity: '1' }).expect(400); // passing inspections reject nothing
    expect((await api('post', `qa/inspections/${good.id}/results`, readings('10.05', true)).expect(201)).body.status).toBe('passed');
    expect((await api('post', `mfg/orders/${o.id}/complete`).expect(201)).body.status).toBe('completed');
    await api('post', 'qa/inspections', { planId, orderId: '019a0000-0000-7000-8000-000000000000', quantity: '1' }).expect(400);
    await api('post', 'qa/inspections', { planId, quantity: '1' }, admin, c2).expect(404);
  });

  it('turns a failed inspection into an NCR that needs a disposition, and a CAPA when critical', async () => {
    const ins = await inspect('20');
    const f = (await api('post', `qa/inspections/${ins.id}/results`, { ...readings('10', true, false), rejectedQuantity: '4', notes: 'Leaks' }).expect(201)).body;
    expect(f.qty_rejected).toBe('4.000000');
    const ncr = (await api('get', `qa/ncrs/${f.ncr.id}`).expect(200)).body; expect(ncr).toMatchObject({ severity: 'critical', status: 'open', quantity: '4.000000' }); expect(ncr.description).toMatch(/Pressure test/);
    await api('post', `qa/ncrs/${ncr.id}/close`).expect(409); // no disposition yet
    const d = (await api('post', `qa/ncrs/${ncr.id}/disposition`, { disposition: 'scrap', cause: 'Weld porosity' }).expect(201)).body; expect(d.status).toBe('dispositioned');
    await api('post', `qa/ncrs/${ncr.id}/disposition`, { disposition: 'rework' }).expect(409);
    await api('post', `qa/ncrs/${ncr.id}/close`).expect(409); // critical: needs a CAPA
    const capa = (await api('post', 'qa/capas', { ncrId: ncr.id, kind: 'corrective', title: 'Fix welding parameters', rootCause: 'Gas flow too low', actions: [{ description: 'Recalibrate gas regulator', assignee: 'Maintenance' }] }).expect(201)).body;
    expect(capa.number).toBe('CAPA-0001'); await api('post', `qa/ncrs/${ncr.id}/close`).expect(409); // CAPA still open
    await api('post', `qa/capas/${capa.id}/verify`, { effectiveness: 'Next 3 lots passed' }).expect(409); // action not done
    await api('post', `qa/capas/${capa.id}/close`).expect(409);
    const withAction = (await api('post', `qa/capas/${capa.id}/actions`, { description: 'Retrain operators' }).expect(201)).body; expect(withAction.actions).toHaveLength(2);
    for (const a of withAction.actions) await api('post', `qa/capas/${capa.id}/actions/${a.id}/done`).expect(201);
    await api('post', `qa/capas/${capa.id}/actions/${withAction.actions[0].id}/done`).expect(409);
    expect((await api('get', `qa/capas/${capa.id}`).expect(200)).body.status).toBe('in_progress');
    await api('post', `qa/capas/${capa.id}/verify`, { effectiveness: 'ok' }).expect(400); // too short
    expect((await api('post', `qa/capas/${capa.id}/verify`, { effectiveness: 'Next 3 lots passed' }).expect(201)).body.status).toBe('verified');
    await api('post', `qa/capas/${capa.id}/actions`, { description: 'Late' }).expect(409);
    expect((await api('post', `qa/capas/${capa.id}/close`).expect(201)).body.status).toBe('closed');
    expect((await api('post', `qa/ncrs/${ncr.id}/close`).expect(201)).body.status).toBe('closed');
    await api('post', 'qa/capas', { ncrId: ncr.id, kind: 'preventive', title: 'x' }).expect(409); // NCR closed
    await api('get', `qa/capas/${capa.id}`, undefined, admin, c2).expect(404);
  });

  it('records manual NCRs, summarizes quality and enforces permissions', async () => {
    const n = (await api('post', 'qa/ncrs', { productId: prod, description: 'Damaged in transit', severity: 'minor', quantity: '2' }).expect(201)).body; expect(n.status).toBe('open');
    await api('post', 'qa/ncrs', { productId: '019a0000-0000-7000-8000-000000000000', description: 'x', severity: 'minor' }).expect(400);
    const s = (await api('get', 'qa/summary').expect(200)).body;
    expect(s).toMatchObject({ inspections: 3, failed: 2, passRate: '33.3', openNcrs: 2, openCapas: 0, pendingInspections: 0 });
    expect(s.bySeverity.map((x: { severity: string }) => x.severity)).toContain('minor');
    expect((await api('get', 'qa/summary', undefined, admin, c2).expect(200)).body).toMatchObject({ inspections: 0, passRate: null });
    await api('patch', `qa/plans/${planId}`, { status: 'inactive', version: 1 }).expect(200); await api('patch', `qa/plans/${planId}`, { status: 'active', version: 1 }).expect(409);
    await api('post', 'qa/inspections', { planId, quantity: '1' }).expect(409); // inactive plan
    await http().get('/api/v1/qa/plans').set({ 'X-Company-Id': c1 }).expect(401);
  });
});
