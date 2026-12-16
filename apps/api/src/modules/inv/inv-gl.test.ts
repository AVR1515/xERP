import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { balanced, entryLines, type GlAccounts } from './inv-gl-rules';

const A: GlAccounts = { inventory: 'inv', cogs: 'cogs', grni: 'grni', adjustment: 'adj', ppv: 'ppv', revaluation: 'rev' };
describe('inventory accounting rules', () => {
  const e = (kind: string, value: string, variance = '0', isStandard = false) => entryLines({ kind, value, variance, isStandard }, A, 'm');
  it('builds balanced entries for every kind', () => {
    expect(e('receipt', '100.00')).toEqual([{ accountId: 'inv', debit: '100.00', description: 'm' }, { accountId: 'grni', credit: '100.00', description: 'm' }]);
    expect(e('issue', '-40.00')).toEqual([{ accountId: 'cogs', debit: '40.00', description: 'm' }, { accountId: 'inv', credit: '40.00', description: 'm' }]);
    expect(e('adjust_out', '-6.00')![0]).toMatchObject({ accountId: 'adj', debit: '6.00' });
    for (const [k, v, x, s] of [['receipt', '60.00', '10.00', true], ['receipt', '60.00', '-5.00', true], ['adjust_in', '9.00', '0', false], ['landed', '25.00', '25.00', false], ['landed', '0.00', '50.00', true], ['revaluation', '12.00', '0', false], ['revaluation', '-7.50', '0', false]] as const) {
      const l = e(k, v, x, s); expect(l).not.toBeNull(); expect(balanced(l!)).toBe(true);
    }
  });
  it('sends purchase price variance and standard-cost landed cost to the variance account, and skips empty entries', () => {
    expect(e('receipt', '60.00', '10.00', true)!.map((l) => [l.accountId, l.debit ?? l.credit])).toEqual([['inv', '60.00'], ['ppv', '10.00'], ['grni', '70.00']]);
    expect(e('receipt', '60.00', '-5.00', true)!.find((l) => l.accountId === 'ppv')).toMatchObject({ credit: '5.00' });
    expect(e('landed', '0.00', '50.00', true)!.map((l) => l.accountId)).toEqual(['ppv', 'grni']);
    expect(e('landed', '0.00', '0.00')).toBeNull();
    expect(e('opening', '0')).toBeNull();
  });
});

describe('inventory ↔ general ledger reconciliation', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, admin: string, ea: string, loc: string, wh1: string, wh2: string, acct: Record<string, string>;
  let fifo: string, avg: string, std: string, lot: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c1 }).send(body);
  const mv = (type: string, date: string, productId: string, qty: string, extra: object = {}, st = 201) => api('post', 'inv/moves', { movementType: type, date, lines: [{ productId, locationId: loc, qty, ...extra }] }).expect(st);
  const recon = async (asOf?: string) => (await api('get', `inv/gl/reconciliation${asOf ? `?asOf=${asOf}` : ''}`).expect(200)).body;
  const inSync = async (label: string) => {
    const r = await recon();
    const total = (await api('get', 'inv/valuation').expect(200)).body.total;
    expect({ label, difference: r.difference, reconciled: r.reconciled, gl: r.glBalance, pending: r.pendingValue }).toEqual({ label, difference: '0.00', reconciled: true, gl: Number(total).toFixed(2), pending: '0.00' });
  };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    c1 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    acct = Object.fromEntries((await api('get', 'gl/accounts').expect(200)).body.map((a: { code: string; id: string }) => [a.code, a.id]));
    // 2026 for the dated transactions, plus the current year because counts post with today's date; 2099 stays without periods
    for (const y of new Set([2026, new Date().getFullYear()])) {
      const fy = (await api('post', 'gl/fiscal-years', { startYear: y }).expect(201)).body;
      for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    }
    ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    const prod = async (sku: string) => (await api('post', 'catalog/products', { sku, name: sku, baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    fifo = await prod('FIFO'); avg = await prod('AVG'); std = await prod('STD'); lot = await prod('LOT');
    wh1 = (await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201)).body.id;
    wh2 = (await api('post', 'inv/warehouses', { code: 'W2', name: 'Two' }).expect(201)).body.id;
    loc = (await api('get', `inv/locations?warehouseId=${wh1}`)).body[0].id;
    await api('put', `inv/valuation/${fifo}`, { method: 'fifo' }).expect(200);
    await api('put', `inv/valuation/${std}`, { method: 'standard', standardCost: '6' }).expect(200);
    await api('put', `inv/tracking/${lot}`, { tracking: 'lot' }).expect(200);
  });
  afterAll(async () => { await ctx.close(); });

  it('needs the accounts mapped first; the one-click setup creates what is missing', async () => {
    expect((await recon()).configured).toBe(false);
    expect((await api('post', 'inv/gl/post-pending').expect(201)).body).toMatchObject({ configured: false });
    const s = (await api('post', 'inv/gl/setup').expect(201)).body;
    expect(s.inventoryAccountId).toBe(acct['1300']); expect(s.cogsAccountId).toBe(acct['5100']);
    expect(await api('post', 'inv/gl/setup').expect(201)).toBeTruthy(); // idempotent
    expect((await api('put', 'inv/gl/settings', { inventoryAccountId: acct['4100'] }).expect(400)).body.error.message).toMatch(/expected an account of type asset/);
  });

  it('posts every kind of inventory transaction and stays equal to the ledger at every step', async () => {
    await mv('RECEIPT', '2026-01-05', fifo, '10', { unitCost: '5' }); await inSync('receipt fifo');
    await mv('RECEIPT', '2026-01-06', fifo, '10', { unitCost: '7' }); await inSync('receipt fifo 2');
    await mv('ISSUE', '2026-01-10', fifo, '12'); await inSync('issue fifo');
    await mv('RECEIPT', '2026-02-01', avg, '10', { unitCost: '5' }); await mv('RECEIPT', '2026-02-02', avg, '10', { unitCost: '7.333' }); await inSync('avg receipts');
    await mv('ISSUE', '2026-02-03', avg, '7'); await inSync('avg issue');
    await mv('RECEIPT', '2026-03-01', std, '10', { unitCost: '7' }); await inSync('standard receipt with PPV');
    await mv('ISSUE', '2026-03-02', std, '4'); await inSync('standard issue');
    await mv('ADJUSTMENT', '2026-03-03', std, '-1'); await inSync('adjust out');
    await mv('ADJUSTMENT', '2026-03-03', std, '2'); await inSync('adjust in');
    const a = (await mv('RECEIPT', '2026-04-01', fifo, '10', { unitCost: '5' })).body.moveIds[0];
    await mv('ISSUE', '2026-04-02', fifo, '3');
    await api('post', 'inv/landed-costs', { date: '2026-04-05', basis: 'qty', charges: [{ description: 'Freight', amount: '33.33' }], moveIds: [a] }).expect(201); await inSync('landed cost');
    await api('post', `inv/valuation/${std}/revalue`, { date: '2026-05-01', newStandardCost: '6.5' }).expect(201); await inSync('standard revaluation');
    await api('post', `inv/valuation/${fifo}/revalue`, { date: '2026-05-02', valueAdjustment: '-4.25' }).expect(201); await inSync('fifo revaluation');
    const w2 = await mv('RECEIPT', '2026-05-03', avg, '5', { unitCost: '9' }); void w2; await inSync('avg receipt');
    const t = (await api('post', 'inv/transfers', { fromWarehouseId: wh1, toWarehouseId: wh2, lines: [{ productId: avg, qty: '6' }] }).expect(201)).body;
    await api('post', `inv/transfers/${t.id}/ship`).expect(201); await api('post', `inv/transfers/${t.id}/receive`, {}).expect(201); await inSync('transfer (no accounting effect)');
    const k = (await api('post', 'inv/counts', { kind: 'full', warehouseId: wh1, countDate: '2026-05-20' }).expect(201)).body;
    await api('put', `inv/counts/${k.id}/lines`, { lines: k.lines.map((l: { id: string; system_qty: string }) => ({ lineId: l.id, countedQty: String(Number(l.system_qty) - 1) })) }).expect(200);
    await api('post', `inv/counts/${k.id}/post`, {}).expect(201); await inSync('count variances');
    const r = (await api('post', 'inv/reservations', { productId: fifo, warehouseId: wh1, qty: '2' }).expect(201)).body;
    await api('post', `inv/reservations/${r.id}/fulfill`, { locationId: loc, date: '2026-06-01' }).expect(201); await inSync('reservation fulfilment');
    const rec = await recon();
    expect(Number(rec.glFromInventory)).toBe(Number(rec.glBalance));
    expect(Number(rec.glBalance)).toBeGreaterThan(0);
  });

  it('is idempotent: re-posting creates no extra journals', async () => {
    const before = (await ctx.pool.query(`SELECT count(*)::int AS n FROM gl_journals WHERE source = 'event:inv.cost_entry'`)).rows[0].n;
    expect((await api('post', 'inv/gl/post-pending').expect(201)).body).toMatchObject({ posted: 0, failed: 0 });
    const after = (await ctx.pool.query(`SELECT count(*)::int AS n FROM gl_journals WHERE source = 'event:inv.cost_entry'`)).rows[0].n;
    expect(after).toBe(before);
    const entries = (await ctx.pool.query(`SELECT count(*)::int AS n FROM inv_cost_entries WHERE kind <> 'opening' AND (value <> 0 OR variance <> 0)`)).rows[0].n;
    expect(after).toBe(entries);
  });

  it('keeps unposted entries visible while there is no open period, then clears them', async () => {
    await mv('RECEIPT', '2099-01-05', avg, '10', { unitCost: '4' });
    const r = await recon();
    expect(r).toMatchObject({ pendingValue: '40.00', difference: '-40.00', reconciled: false });
    const p = (await api('get', 'inv/gl/pending').expect(200)).body;
    expect(p).toHaveLength(1); expect(p[0].error).toBeTruthy();
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2099 }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    expect((await api('post', 'inv/gl/post-pending').expect(201)).body).toMatchObject({ posted: 1, failed: 0 });
    await inSync('after opening the period');
  });

  it('reconciles as of a past date and flags manual postings to the inventory account', async () => {
    const past = await recon('2026-01-31');
    expect(past).toMatchObject({ difference: '0.00', pendingValue: '0.00' });
    expect(Number(past.subledgerValue)).toBe(Number(past.glBalance));
    const j = (await api('post', 'gl/journals', { entryDate: '2026-06-10', description: 'Manual inventory true-up', lines: [{ accountId: acct['1300'], debit: '25.00' }, { accountId: acct['4100'], credit: '25.00' }] }).expect(201)).body;
    await api('post', `gl/journals/${j.id}/submit`); await api('post', `gl/journals/${j.id}/post`).expect(201);
    const r = await recon();
    expect(r).toMatchObject({ glOther: '25.00', difference: '25.00', reconciled: false });
    expect(r.otherJournals[0]).toMatchObject({ source: 'manual', amount: '25.00' });
    expect((await recon('2026-05-31')).difference).toBe('0.00');
  });

  it('can run with automatic posting off and catch up on demand', async () => {
    await api('put', 'inv/gl/settings', { autoPost: false }).expect(200);
    await mv('ISSUE', '2026-06-15', avg, '2');
    const r = await recon();
    expect(Number(r.pendingValue)).toBeLessThan(0);
    expect((await api('get', 'inv/gl/pending').expect(200)).body).toHaveLength(1);
    await api('post', 'inv/gl/post-pending').expect(201);
    expect((await recon()).pendingValue).toBe('0.00');
  });
});
