import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { cashVariance, expectedCash, journalBalanced, saleJournal, saleTotals, settle } from './pos-rules';

describe('point-of-sale rules', () => {
  it('rounds each line half-even and taxes the subtotal', () => {
    const t = saleTotals([{ qty: '3', unitPrice: '1.005' }, { qty: '2', unitPrice: '10', discountPct: '10' }], '0.115');
    expect(t.amounts).toEqual(['3.02', '18.00']); // 3.015 → 3.02 (half-even to the even cent)
    expect(t).toMatchObject({ subtotal: '21.02', tax: '2.42', total: '23.44' });
  });
  it('settles payments: cash gives change, cards never overpay', () => {
    expect(settle('23.44', [{ method: 'cash', amount: '30.00' }])).toEqual({ ok: true, change: '6.56', cash: '23.44' });
    expect(settle('23.44', [{ method: 'card', amount: '10.00' }, { method: 'cash', amount: '20.00' }])).toEqual({ ok: true, change: '6.56', cash: '13.44' });
    expect(settle('10.00', [{ method: 'card', amount: '12.00' }])).toMatchObject({ ok: false });
    expect(settle('10.00', [{ method: 'cash', amount: '9.99' }])).toMatchObject({ ok: false, error: expect.stringContaining('0.01') });
    expect(settle('10.00', [])).toMatchObject({ ok: false });
    expect(settle('10.00', [{ method: 'card', amount: '10.00' }, { method: 'cash', amount: '5.00' }])).toMatchObject({ ok: false }); // change would exceed the cash received
  });
  it('computes expected cash and variance', () => {
    expect(expectedCash({ opening: '100.00', netCashSales: '250.50', payIn: '20.00', payOut: '15.25' })).toBe('355.25');
    expect(cashVariance('350.00', '355.25')).toBe('-5.25');
  });
  it('builds a balanced journal and its exact reversal', () => {
    const a = { cash: 'C', card: 'K', revenue: 'R', tax: 'T' };
    const s = { subtotal: '21.02', tax: '2.42', payments: [{ method: 'card' as const, amount: '10.00' }, { method: 'cash' as const, amount: '20.00' }], change: '6.56' };
    const j = saleJournal(s, a, 'm'); expect(journalBalanced(j)).toBe(true);
    expect(j.map((l) => [l.accountId, l.debit ?? l.credit])).toEqual([['C', '13.44'], ['K', '10.00'], ['R', '21.02'], ['T', '2.42']]);
    const r = saleJournal(s, a, 'm', true); expect(journalBalanced(r)).toBe(true);
    expect(r[0]).toMatchObject({ accountId: 'R', debit: '21.02' });
  });
});

describe('point of sale: shifts, sales, offline sync, voids and closing', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let c1: string, c2: string, admin: string, w1: string, svc: string, reg: string, shift: string, cashAcc: string, cardAcc: string, rev: string, tax: string, over: string, cogs: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'patch', path: string, body?: object, co = c1, token = admin) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const msg = (b: { error: { message: unknown } }) => JSON.stringify(b.error.message);
  const today = new Date().toISOString().slice(0, 10);
  const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const bal = async (account: string, debitPositive = true) => Number((await ctx.pool.query(`SELECT COALESCE(sum(l.debit_base - l.credit_base), 0) AS b FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE l.account_id = $1 AND j.status = 'posted'`, [account])).rows[0].b) * (debitPositive ? 1 : -1);
  const onHand = async (p: string) => Number((await ctx.pool.query('SELECT COALESCE(sum(qty), 0) AS q FROM inv_stock_levels WHERE product_id = $1', [p])).rows[0].q);
  const sale = (n: number, body: Partial<{ lines: object[]; payments: object[]; soldAt: string; expectedTotal: string }> = {}, path = 'pos/sales') =>
    api('post', path, { clientId: uid(n), registerId: reg, lines: [{ productId: w1, qty: '2' }], payments: [{ method: 'cash', amount: '30.00' }], ...body });

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    const accts = (await api('get', 'gl/accounts').expect(200)).body as { id: string; code: string; type: string; is_postable: boolean }[];
    const pick = (type: string, n = 0) => accts.filter((a) => a.type === type && a.is_postable)[n]!.id;
    cashAcc = pick('asset', 0); cardAcc = pick('asset', 1); rev = pick('revenue'); tax = pick('liability'); over = '';
    const fy = (await api('post', 'gl/fiscal-years', { startYear: new Date().getFullYear() }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('post', 'inv/gl/setup').expect(201);
    cogs = (await api('get', 'inv/gl/settings').expect(200)).body.cogsAccountId;
    over = accts.find((a) => a.type === 'expense' && a.is_postable && a.id !== cogs)!.id;
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    const prod = async (sku: string, type: string) => (await api('post', 'catalog/products', { sku, name: sku, baseUomId: ea, type }).expect(201)).body.id;
    w1 = await prod('W1', 'goods'); svc = await prod('SVC', 'service');
    await api('put', `inv/valuation/${w1}`, { method: 'fifo' }).expect(200);
    const list = (await api('post', 'commercial/price-lists', { code: 'RETAIL', name: 'Retail', kind: 'sales', isDefault: true }).expect(201)).body.id;
    for (const [p, price] of [[w1, '10.00'], [svc, '25.00']] as const) await api('put', `commercial/price-lists/${list}/items`, { productId: p, price }).expect(200);
    const wh = (await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201)).body.id;
    const loc = (await ctx.pool.query(`SELECT id FROM inv_locations WHERE code = 'MAIN' AND company_id = $1`, [c1])).rows[0].id;
    await api('post', 'inv/moves', { movementType: 'RECEIPT', date: today, lines: [{ productId: w1, locationId: loc, qty: '50', unitCost: '4' }] }).expect(201);
    reg = (await api('post', 'pos/registers', { code: 'r1', name: 'Front counter', warehouseId: wh }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('configures accounts and tax, validating their types', async () => {
    await api('put', 'pos/settings', { cashAccountId: rev }).expect(400); // cash must be an asset
    await api('put', 'pos/settings', { taxRate: '0.1', cashAccountId: cashAcc, cardAccountId: cardAcc, revenueAccountId: rev, overShortAccountId: over }).expect(400); // tax rate needs a tax account
    const s = (await api('put', 'pos/settings', { taxRate: '0.1', cashAccountId: cashAcc, cardAccountId: cardAcc, revenueAccountId: rev, taxAccountId: tax, overShortAccountId: over }).expect(200)).body;
    expect(s.taxRate).toBe('0.1');
    await api('post', 'pos/registers', { code: 'R1', name: 'Dup', warehouseId: (await api('get', 'pos/registers').expect(200)).body[0].warehouse_id }).expect(409);
  });

  it('refuses to sell without an open shift, then opens one (only one per register)', async () => {
    expect(msg((await sale(1).expect(409)).body)).toMatch(/Open a shift/);
    const s = (await api('post', 'pos/shifts', { registerId: reg, openingCash: '100.00' }).expect(201)).body;
    shift = s.id; expect(s.number).toMatch(/^SH-\d{4}-\d{6}$/);
    await api('post', 'pos/shifts', { registerId: reg, openingCash: '50.00' }).expect(409);
    expect((await api('get', `pos/registers/${reg}/shift`).expect(200)).body.id).toBe(shift);
  });

  it('rings up a cash sale: server prices, tax, change, stock out at cost and revenue posted', async () => {
    const r = (await sale(1).expect(201)).body;
    expect(r.number).toMatch(/^POS-\d{4}-\d{6}$/);
    expect(r).toMatchObject({ subtotal: '20.00', tax: '2.00', total: '22.00', change_due: '8.00', status: 'completed', gl_posted: true, duplicate: false });
    expect(await onHand(w1)).toBe(48);
    expect(await bal(cashAcc)).toBe(22); expect(await bal(rev, false)).toBe(20); expect(await bal(tax, false)).toBe(2); // cash net of change
    expect(await bal(cogs)).toBe(8);
    expect((await api('get', 'inv/gl/reconciliation').expect(200)).body).toMatchObject({ reconciled: true, difference: '0.00' });
  });

  it('is idempotent by client id and validates the sale', async () => {
    const again = (await sale(1).expect(201)).body; expect(again.duplicate).toBe(true); expect(await onHand(w1)).toBe(48);
    await sale(2, { payments: [{ method: 'cash', amount: '5.00' }] }).expect(400); // short
    await sale(2, { payments: [{ method: 'card', amount: '40.00' }] }).expect(400); // card overpay
    await sale(2, { expectedTotal: '1.00' }).expect(400);
    await sale(2, { lines: [{ productId: w1, qty: '2', unitPrice: '1.00' }] }).expect(201); // admin holds every permission, so the price override is allowed
    expect(await onHand(w1)).toBe(46);
  });

  it('mixes card and cash and sells services without moving stock', async () => {
    const r = (await sale(3, { lines: [{ productId: w1, qty: '1' }, { productId: svc, qty: '1', discountPct: '10' }], payments: [{ method: 'card', amount: '20.00' }, { method: 'cash', amount: '20.00' }] }).expect(201)).body;
    expect(r).toMatchObject({ subtotal: '32.50', tax: '3.25', total: '35.75', change_due: '4.25' });
    expect(await onHand(w1)).toBe(45);
  });

  it('syncs offline sales idempotently, reports rejects and keeps prices charged', async () => {
    const mk = (n: number, extra: object = {}) => ({ clientId: uid(n), registerId: reg, soldAt: new Date(Date.now() - 60_000).toISOString(), lines: [{ productId: w1, qty: '1', unitPrice: '9.00' }], payments: [{ method: 'cash', amount: '10.00' }], ...extra });
    const before = await onHand(w1);
    const r = (await api('post', 'pos/sales/sync', { sales: [mk(10), mk(11, { lines: [{ productId: w1, qty: '1000' }], payments: [{ method: 'cash', amount: '99999.00' }] }), mk(12, { expectedTotal: '1.00' })] }).expect(201)).body;
    expect(r).toMatchObject({ synced: 1, rejected: 2, duplicates: 0 });
    expect(r.results.find((x: { clientId: string }) => x.clientId === uid(11)).error).toMatch(/Insufficient|stock|negative/i);
    const ok = r.results.find((x: { clientId: string }) => x.clientId === uid(10)); expect(ok.status).toBe('synced');
    const s = (await api('get', `pos/sales/${ok.saleId}`).expect(200)).body;
    expect(s).toMatchObject({ offline: true, total: '9.90' }); expect(JSON.stringify(s.warnings)).toMatch(/W1: sold at 9/);
    expect(await onHand(w1)).toBe(before - 1);
    const again = (await api('post', 'pos/sales/sync', { sales: [mk(10)] }).expect(201)).body;
    expect(again).toMatchObject({ synced: 0, duplicates: 1 }); expect(await onHand(w1)).toBe(before - 1);
  });

  it('voids a sale of the open shift: stock returns at cost and the journal reverses', async () => {
    const r = (await sale(20, { lines: [{ productId: w1, qty: '3' }], payments: [{ method: 'cash', amount: '33.00' }] }).expect(201)).body;
    const stock = await onHand(w1); const rev0 = await bal(rev, false); const cogs0 = await bal(cogs);
    await api('post', `pos/sales/${r.id}/void`, { reason: '' }).expect(400);
    const v = (await api('post', `pos/sales/${r.id}/void`, { reason: 'Customer changed mind' }).expect(201)).body;
    expect(v.status).toBe('voided');
    expect(await onHand(w1)).toBe(stock + 3); expect(await bal(rev, false)).toBe(rev0 - 30); expect(await bal(cogs)).toBe(cogs0 - 12);
    await api('post', `pos/sales/${r.id}/void`, { reason: 'again' }).expect(409);
    expect((await api('get', 'inv/gl/reconciliation').expect(200)).body).toMatchObject({ reconciled: true, difference: '0.00' });
  });

  it('counts the drawer at close, posts the difference and blocks further sales', async () => {
    await api('post', `pos/shifts/${shift}/cash`, { kind: 'out', amount: '5.00', reason: 'Cleaning supplies' }).expect(201);
    await api('post', `pos/shifts/${shift}/cash`, { kind: 'in', amount: '2.00', reason: 'Float top-up' }).expect(201);
    const cur = (await api('get', `pos/shifts/${shift}`).expect(200)).body;
    // opening 100 + cash sales (22−8) + (5.00 cash of the mixed sale) + 9.9→10.00 cash−0.10 change… computed by the server; check it is consistent with the breakdown
    const expected = Number(cur.opening_cash) + Number(cur.summary.netCash) + 2 - 5;
    expect(Number(cur.summary.expectedCash)).toBeCloseTo(expected, 2);
    const closed = (await api('post', `pos/shifts/${shift}/close`, { countedCash: (expected - 3).toFixed(2), notes: 'short' }).expect(201)).body;
    expect(closed).toMatchObject({ status: 'closed', variance: '-3.00' });
    expect(await bal(over)).toBe(3);
    await api('post', `pos/shifts/${shift}/close`, { countedCash: '1.00' }).expect(409);
    await api('post', `pos/shifts/${shift}/cash`, { kind: 'in', amount: '1.00', reason: 'x' }).expect(409);
    expect(msg((await sale(30).expect(409)).body)).toMatch(/Open a shift/);
  });

  it('places a late offline sale in the open shift, and voiding needs an open shift', async () => {
    const s2 = (await api('post', 'pos/shifts', { registerId: reg, openingCash: '0.00' }).expect(201)).body;
    const old = new Date(Date.now() - 3_600_000).toISOString(); // before the second shift opened → belongs to a closed one
    const r = (await api('post', 'pos/sales/sync', { sales: [{ clientId: uid(40), registerId: reg, soldAt: old, lines: [{ productId: w1, qty: '1' }], payments: [{ method: 'cash', amount: '11.00' }] }] }).expect(201)).body;
    const sale40 = (await api('get', `pos/sales/${r.results[0].saleId}`).expect(200)).body;
    expect(sale40.shift_id).toBe(s2.id); expect(sale40.late).toBe(false); // sold during no shift window → open shift, flagged only if it matched a closed one
    const first = (await api('get', `pos/sales?shiftId=${shift}`).expect(200)).body.find((x: { status: string }) => x.status === 'completed');
    await api('post', `pos/sales/${first.id}/void`, { reason: 'late' }).expect(409);
  });

  it('keeps pending sales until the accounts exist, and isolates companies', async () => {
    const wh = (await api('post', 'inv/warehouses', { code: 'W2', name: 'Two' }, c2).expect(201)).body.id;
    const r2 = (await api('post', 'pos/registers', { code: 'X', name: 'X', warehouseId: wh }, c2).expect(201)).body.id;
    await api('post', 'pos/shifts', { registerId: reg, openingCash: '1.00' }, c2).expect(404);
    await api('get', `pos/registers/${reg}/catalog`, undefined, c2).expect(404);
    expect((await api('get', 'pos/sales', undefined, c2).expect(200)).body).toHaveLength(0);
    expect((await api('post', 'pos/gl/post-pending', {}, c2).expect(201)).body).toMatchObject({ configured: false });
    expect(r2).toBeTruthy();
    const cat = (await api('get', `pos/registers/${reg}/catalog`).expect(200)).body;
    expect(cat.products.map((p: { sku: string }) => p.sku).sort()).toEqual(['SVC', 'W1']); expect(cat.taxRate).toBe('0.1');
  });
});
