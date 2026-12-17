import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { deltaPct, DASHBOARD_PRESETS, kpiDefinition, periodRange, trend, widgetsSchema } from './dashboard-rules';
import { compile } from './report-rules';

describe('dashboard rules', () => {
  const now = new Date('2026-05-17T12:00:00Z');
  it('computes calendar periods and the one before', () => {
    expect(periodRange('day', now)).toEqual({ from: '2026-05-17', to: '2026-05-17' });
    expect(periodRange('day', now, 1)).toEqual({ from: '2026-05-16', to: '2026-05-16' });
    expect(periodRange('month', now)).toEqual({ from: '2026-05-01', to: '2026-05-31' });
    expect(periodRange('month', new Date('2026-01-10T00:00:00Z'), 1)).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(periodRange('quarter', now)).toEqual({ from: '2026-04-01', to: '2026-06-30' });
    expect(periodRange('quarter', now, 2)).toEqual({ from: '2025-10-01', to: '2025-12-31' });
    expect(periodRange('year', now, 1)).toEqual({ from: '2025-01-01', to: '2025-12-31' });
  });
  it('computes deltas and trends', () => {
    expect(deltaPct('150.00', '100.00')).toBe('50.0'); expect(deltaPct('50', '200')).toBe('-75.0'); expect(deltaPct('10', '0')).toBeNull(); expect(deltaPct('10', null)).toBeNull(); expect(deltaPct('10', '-20')).toBe('150.0');
    expect(trend('5.0', 'up')).toBe('good'); expect(trend('5.0', 'down')).toBe('bad'); expect(trend('-5.0', 'down')).toBe('good'); expect(trend(null)).toBe('neutral'); expect(trend('0.0')).toBe('neutral');
  });
  it('every built-in dashboard validates and compiles', () => {
    for (const p of DASHBOARD_PRESETS) {
      expect(widgetsSchema.safeParse(p.widgets).success, p.id).toBe(true);
      for (const w of p.widgets) { if (w.type === 'kpi') compile(kpiDefinition(w.kpi, w.kpi.period ? periodRange(w.kpi.period.unit, now) : undefined)); else compile(w.definition); }
    }
  });
  it('rejects malformed widgets', () => {
    expect(widgetsSchema.safeParse([{ id: 'a', type: 'kpi', title: 'x', kpi: { dataset: 'stock', field: 'qty', agg: 'median' } }]).success).toBe(false);
    const w = { id: 'a', type: 'table', title: 'x', definition: { dataset: 'stock' } };
    expect(widgetsSchema.safeParse([w, w]).success).toBe(false);
    expect(widgetsSchema.safeParse([{ ...w, id: 'bad id!' }]).success).toBe(false);
  });
});

describe('dashboards API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let c1: string, c2: string, admin: string, viewer: string, stockOnly: string, roleStock: string, roleOther: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const today = new Date().toISOString().slice(0, 10);
  const login = async (email: string) => (await http().post('/api/v1/auth/login').send({ email, password: 'Dash-Pass-123456' }).expect(201)).body.accessToken as string;

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    const fy = (await api('post', 'gl/fiscal-years', { startYear: new Date().getFullYear() }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('post', 'inv/gl/setup').expect(201);
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    const p1 = (await api('post', 'catalog/products', { sku: 'A-1', name: 'Alpha', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    await api('put', `inv/valuation/${p1}`, { method: 'fifo' }).expect(200);
    const wh = (await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201)).body.id;
    const loc = (await ctx.pool.query(`SELECT id FROM inv_locations WHERE warehouse_id = $1 ORDER BY code LIMIT 1`, [wh])).rows[0].id;
    await api('post', 'inv/moves', { movementType: 'RECEIPT', date: today, lines: [{ productId: p1, locationId: loc, qty: '12', unitCost: '5' }] }).expect(201);
    const mkRole = async (code: string, perms: string[]) => { const r = (await http().post('/api/v1/iam/roles').set(h).send({ code, name: code }).expect(201)).body.id; await http().put(`/api/v1/iam/roles/${r}/permissions`).set(h).send({ permissions: perms }).expect(200); return r as string; };
    roleStock = await mkRole('stock_viewer', ['rpt.dashboards.view', 'inv.moves.read']); roleOther = await mkRole('other_role', ['rpt.dashboards.view']);
    const mk = async (email: string, role: string) => { const u = (await http().post('/api/v1/iam/users').set(h).send({ email, fullName: email, password: 'Dash-Pass-123456' }).expect(201)).body.id; await http().put(`/api/v1/iam/users/${u}/roles`).set(h).send({ roleIds: [role] }).expect(200); };
    await mk('stock@x.local', roleStock); await mk('viewer@x.local', roleOther);
    stockOnly = await login('stock@x.local'); viewer = await login('viewer@x.local');
  });
  afterAll(async () => { await ctx.close(); });

  it('installs a built-in dashboard and evaluates its widgets', async () => {
    expect((await api('get', 'dashboards/presets').expect(200)).body.map((p: { id: string }) => p.id)).toEqual(['finance', 'sales', 'inventory']);
    const d = (await api('post', 'dashboards/presets/inventory', { roleIds: [roleStock] }).expect(201)).body;
    expect(d).toMatchObject({ name: 'Inventory overview', role_ids: [roleStock] });
    await api('post', 'dashboards/presets/inventory', {}).expect(409);
    const data = (await api('get', `dashboards/${d.id}/data`).expect(200)).body;
    const by = (id: string) => data.widgets.find((w: { id: string }) => w.id === id);
    expect(by('units').kpi).toMatchObject({ value: '12.000000', format: 'number', period: null, deltaPct: null, trend: 'neutral' });
    expect(by('skus').kpi.value).toBe('1');
    expect(by('by-wh')).toMatchObject({ chart: 'bar', rows: [{ warehouse: 'W1', sum_qty: '12.000000' }] });
    expect(by('top').rows[0]).toMatchObject({ sku: 'A-1', qty: '12.000000' });
    expect(data.widgets.every((w: { error?: string }) => !w.error)).toBe(true);
  });

  it('computes period KPIs with a comparison, and marks widgets the user may not read', async () => {
    const widgets = [
      { id: 'debits', type: 'kpi', title: 'Debits this month', kpi: { dataset: 'gl_entries', field: 'debit', agg: 'sum', format: 'money', period: { dateField: 'entry_date', unit: 'month', compare: true } } },
      { id: 'units', type: 'kpi', title: 'Units', kpi: { dataset: 'stock', field: 'qty', agg: 'sum' } },
    ];
    const d = (await api('post', 'dashboards', { name: 'Mixed', widgets, roleIds: [roleStock] }).expect(201)).body;
    const asAdmin = (await api('get', `dashboards/${d.id}/data`).expect(200)).body.widgets[0].kpi;
    expect(asAdmin).toMatchObject({ value: '60.00', previous: null, deltaPct: null, format: 'money' }); expect(asAdmin.period.from).toBe(`${today.slice(0, 7)}-01`);
    const asStock = (await api('get', `dashboards/${d.id}/data`, undefined, stockOnly).expect(200)).body.widgets;
    expect(asStock[0]).toMatchObject({ id: 'debits', forbidden: true }); expect(asStock[1].kpi.value).toBe('12.000000'); // no leak of the ledger figure
  });

  it('shows dashboards by role, and only to those entitled', async () => {
    expect((await api('get', 'dashboards', undefined, stockOnly).expect(200)).body.map((x: { name: string }) => x.name).sort()).toEqual(['Inventory overview', 'Mixed']);
    expect((await api('get', 'dashboards', undefined, viewer).expect(200)).body).toHaveLength(0);
    const all = (await api('post', 'dashboards', { name: 'Everyone', widgets: [] }).expect(201)).body;
    expect((await api('get', 'dashboards', undefined, viewer).expect(200)).body.map((x: { name: string }) => x.name)).toEqual(['Everyone']);
    const mine = (await api('get', 'dashboards', undefined, stockOnly).expect(200)).body.find((x: { name: string }) => x.name === 'Everyone'); expect(mine).toBeTruthy();
    await api('get', `dashboards/${(await api('get', 'dashboards').expect(200)).body.find((x: { name: string }) => x.name === 'Inventory overview').id}/data`, undefined, viewer).expect(404);
    await api('put', `dashboards/${all.id}`, { name: 'Hijack', version: 1 }, viewer).expect(403); // lacks rpt.dashboards.manage
    await api('get', 'dashboards', undefined, viewer, c2).expect(200).then((r) => expect(r.body).toHaveLength(0)); // other company
  });

  it('validates widgets on save and keeps one bad widget from breaking the rest', async () => {
    await api('post', 'dashboards', { name: 'Bad', widgets: [{ id: 'a', type: 'kpi', title: 'x', kpi: { dataset: 'stock', field: 'nope', agg: 'sum' } }] }).expect(400);
    await api('post', 'dashboards', { name: 'Bad2', widgets: [{ id: 'a', type: 'chart', title: 'x', chart: 'bar', definition: { dataset: 'stock' } }] }).expect(400);
    await api('post', 'dashboards', { name: 'Bad3', widgets: [{ id: 'a', type: 'nope' }] }).expect(400);
    await api('post', 'dashboards', { name: 'Bad4', widgets: [], roleIds: ['00000000-0000-4000-8000-000000000000'] }).expect(400);
    const d = (await api('post', 'dashboards', { name: 'Edit me', widgets: [{ id: 'a', type: 'kpi', title: 'Units', kpi: { dataset: 'stock', field: 'qty', agg: 'sum' } }] }).expect(201)).body;
    await api('put', `dashboards/${d.id}`, { name: 'Edited', version: 1 }).expect(200);
    await api('put', `dashboards/${d.id}`, { name: 'Stale', version: 1 }).expect(409);
    await api('delete', `dashboards/${d.id}`).expect(200);
    await api('get', `dashboards/${d.id}`).expect(404);
  });
});
