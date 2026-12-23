import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_POOL } from '../../db/db.module';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { control, netActual, outlook, poOpenAmount, spread, variance } from './bud-rules';
import type { Pool } from 'pg';

describe('Budget rules', () => {
  it('spreads an annual amount exactly', () => {
    expect(spread('12000')).toEqual(Array(12).fill('1000.00')); const s = spread('100'); expect(s.reduce((a, x) => a + Number(x) * 100, 0)).toBe(10000); expect(s.filter((x) => x === '8.34')).toHaveLength(4);
    expect(spread('1000', [1, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toEqual(['250.00', '250.00', '500.00', ...Array(9).fill('0.00')]); expect(() => spread('10', Array(12).fill(0))).toThrow();
  });
  it('computes actuals, variance, outlook and control', () => {
    expect(netActual('expense', '500', '100')).toBe('400.00'); expect(netActual('revenue', '100', '700')).toBe('600.00');
    expect(variance('expense', '1000', '600', '300')).toEqual({ variance: '100.00', usedPct: 90, favorable: true }); expect(variance('expense', '1000', '900', '200').favorable).toBe(false); expect(variance('revenue', '1000', '1200')).toMatchObject({ variance: '200.00', favorable: true }); expect(variance('expense', '0', '5').usedPct).toBeNull();
    const b = Array(12).fill('100.00'); const a = ['150.00', '150.00', ...Array(10).fill('0.00')];
    expect(outlook(b, a, 2, 'budget')).toEqual({ ytdActual: '300.00', annualBudget: '1200.00', projected: '1300.00', variance: '-100.00' }); expect(outlook(b, a, 2, 'runrate').projected).toBe('1800.00'); expect(outlook(b, a, 0, 'runrate').projected).toBe('0.00');
    expect(control('block', '100', '100.01')).toEqual({ over: true, blocked: true, warning: false }); expect(control('warn', '100', '150')).toEqual({ over: true, blocked: false, warning: true }); expect(control('none', '0', '5').blocked).toBe(false); expect(control('block', '100', '100').over).toBe(false);
    expect(poOpenAmount('1000.00', '10', '0')).toBe('1000.00'); expect(poOpenAmount('1000.00', '10', '4')).toBe('600.00'); expect(poOpenAmount('1000.00', '10', '10')).toBe('0.00'); expect(poOpenAmount('100', '3', '1')).toBe('66.67');
  });
});

describe('Budgets API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, c1: string, c2: string, cc: string, b1: string;
  const acct: Record<string, string> = {}; const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const msg = (r: { body: { error: { message: string } } }) => r.body.error.message;
  const jnl = async (date: string, account: string, debit: string, costCenterId?: string) => { const j = (await api('post', 'gl/journals', { entryDate: date, description: 'Actual', lines: [{ accountId: acct[account], debit, ...(costCenterId ? { costCenterId } : {}) }, { accountId: acct['1110'], credit: debit }] }).expect(201)).body; await api('post', `gl/journals/${j.id}/submit`).expect(201); await api('post', `gl/journals/${j.id}/post`).expect(201); };
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken; const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'B1', name: 'Bud One' }).expect(201)).body.id; c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'B2', name: 'Bud Two' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard'); for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    for (const p of (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body.periods.slice(0, 6)) await api('post', `gl/periods/${p.id}/open`).expect(201);
    cc = (await api('post', 'gl/cost-centers', { code: 'OPS', name: 'Ops' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('builds a draft budget with spread lines and approves it', async () => {
    b1 = (await api('post', 'bud/budgets', { name: 'Original', year: 2026, controlMode: 'block' }).expect(201)).body.id; await api('post', 'bud/budgets', { name: 'Original', year: 2026 }).expect(409);
    await api('post', `bud/budgets/${b1}/approve`).expect(400); // empty
    await api('post', `bud/budgets/${b1}/spread`, { accountId: acct['1110'], annual: '100' }).expect(400); // not revenue/expense
    await api('post', `bud/budgets/${b1}/spread`, { accountId: acct['6200'], annual: '12000' }).expect(201); await api('post', `bud/budgets/${b1}/spread`, { accountId: acct['4100'], annual: '120000' }).expect(201);
    const g = (await api('post', `bud/budgets/${b1}/spread`, { accountId: acct['6100'], costCenterId: cc, annual: '36000', weights: [1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0] }).expect(201)).body; expect(g).toMatchObject({ line_count: 36, total: '168000.00' });
    await api('put', `bud/budgets/${b1}/lines`, { lines: [{ accountId: acct['6200'], month: 1, amount: '1' }, { accountId: acct['6200'], month: 1, amount: '2' }] }).expect(400); // duplicate
    const a = (await api('post', `bud/budgets/${b1}/approve`).expect(201)).body; expect(a.status).toBe('approved');
    await api('post', `bud/budgets/${b1}/spread`, { accountId: acct['6200'], annual: '1' }).expect(409); await api('put', `bud/budgets/${b1}/lines`, { lines: [] }).expect(409);
    await api('get', `bud/budgets/${b1}`, undefined, admin, c2).expect(404);
  });
  it('compares budget with posted actuals and reports variance', async () => {
    await jnl('2026-01-15', '6200', '1000'); await jnl('2026-02-10', '6200', '1500'); await jnl('2026-02-20', '6100', '6000', cc); await jnl('2026-03-05', '6100', '7000', cc);
    const sale = (await api('post', 'gl/journals', { entryDate: '2026-02-01', description: 'Sale', lines: [{ accountId: acct['1110'], debit: '9000' }, { accountId: acct['4100'], credit: '9000' }] }).expect(201)).body; await api('post', `gl/journals/${sale.id}/submit`).expect(201); await api('post', `gl/journals/${sale.id}/post`).expect(201);
    const v = (await api('get', 'bud/variance?year=2026&throughMonth=2').expect(200)).body; const rent = v.rows.find((r: { code: string }) => r.code === '6200'); const sal = v.rows.find((r: { code: string }) => r.code === '6100'); const rev = v.rows.find((r: { code: string }) => r.code === '4100');
    expect(rent).toMatchObject({ budget: '2000.00', actual: '2500.00', variance: '-500.00', favorable: false, usedPct: 125, annualBudget: '12000.00' }); expect(sal).toMatchObject({ budget: '12000.00', actual: '6000.00', variance: '6000.00' }); expect(rev).toMatchObject({ budget: '20000.00', actual: '9000.00', variance: '-11000.00' });
    expect(v.totals).toMatchObject({ expenseBudget: '14000.00', expenseActual: '8500.00', revenueActual: '9000.00', netActual: '500.00' });
    const cc2 = (await api('get', 'bud/variance?year=2026&throughMonth=3&groupBy=account_cc').expect(200)).body; expect(cc2.rows.find((r: { code: string; costCenterId: string | null }) => r.code === '6100' && r.costCenterId === cc)).toMatchObject({ actual: '13000.00', budget: '18000.00' });
    await api('get', 'bud/variance?year=2030').expect(404);
  });
  it('projects the full year from actuals plus budget or run rate', async () => {
    const f = (await api('get', 'bud/forecast?year=2026&throughMonth=2').expect(200)).body; const rent = f.rows.find((r: { code: string }) => r.code === '6200');
    expect(rent).toMatchObject({ ytdActual: '2500.00', annualBudget: '12000.00', projected: '12500.00', variance: '-500.00' }); expect(f.projectedNet).toBe(String((Number(f.projectedRevenue) - Number(f.projectedExpense)).toFixed(2)));
    expect(f.rows.find((r: { code: string }) => r.code === '6200')).toBeDefined(); const rr = (await api('get', 'bud/forecast?year=2026&throughMonth=2&method=runrate').expect(200)).body; expect(rr.rows.find((r: { code: string }) => r.code === '6200').projected).toBe('15000.00');
  });
  it('controls commitments against what is left of the budget', async () => {
    const chk = (await api('get', `bud/check?accountId=${acct['6200']}&date=2026-06-01&amount=9000`).expect(200)).body; expect(chk).toMatchObject({ controlled: true, mode: 'block', budget: '12000.00', actual: '2500.00', encumbered: '0.00', available: '9500.00', over: false });
    const e1 = (await api('post', 'bud/encumbrances', { description: 'Office lease deposit', accountId: acct['6200'], date: '2026-06-01', amount: '9000' }).expect(201)).body; expect(e1).toMatchObject({ remaining: '9000.00', status: 'open', available: '9500.00' });
    expect(msg(await api('post', 'bud/encumbrances', { description: 'Too much', accountId: acct['6200'], date: '2026-06-02', amount: '600' }).expect(409))).toMatch(/exceeds the available budget \(500\.00\)/);
    expect((await api('get', `bud/check?accountId=${acct['6200']}&date=2026-06-01`).expect(200)).body.available).toBe('500.00');
    const l = (await api('post', `bud/encumbrances/${e1.id}/liquidate`, { amount: '4000' }).expect(201)).body; expect(l).toMatchObject({ remaining: '5000.00', status: 'open' }); await api('post', `bud/encumbrances/${e1.id}/liquidate`, { amount: '5000.01' }).expect(409);
    expect((await api('post', `bud/encumbrances/${e1.id}/liquidate`, { amount: '5000' }).expect(201)).body.status).toBe('closed'); await api('delete', `bud/encumbrances/${e1.id}`).expect(409);
    await api('put', `bud/budgets/${b1}`, { controlMode: 'warn' }).expect(200);
    const w = (await api('post', 'bud/encumbrances', { description: 'Overrun allowed', accountId: acct['6200'], date: '2026-06-02', amount: '20000' }).expect(201)).body; expect(w.warning).toBe(true);
    await api('delete', `bud/encumbrances/${w.id}`).expect(200); expect((await api('get', 'bud/encumbrances?status=cancelled').expect(200)).body).toHaveLength(1);
    expect((await api('get', `bud/check?accountId=${acct['4100']}&date=2026-06-01`).expect(200)).body.controlled).toBe(false); // revenue is not controlled
  });
  it('mirrors purchase orders into commitments and releases them', async () => {
    const pool = app.get<Pool>(PG_POOL); const vendor = (await api('post', 'parties', { code: 'V1', legalName: 'Vendor', isCustomer: true }).expect(201)).body.id;
    const po = '019b0000-0000-7000-8000-0000000000aa';
    await pool.query(`INSERT INTO proc_purchase_orders (id, company_id, number, status, vendor_id, order_date, currency, total) VALUES ($1,$2,'PO-T1','approved',$3,'2026-03-01','USD',1000)`, [po, c1, vendor]);
    await pool.query(`INSERT INTO proc_po_lines (id, po_id, company_id, line_no, description, qty, unit_price, amount, account_id) VALUES (gen_random_uuid(),$1,$2,1,'Printer paper',10,100,1000,$3)`, [po, c1, acct['6200']]);
    await api('put', `bud/budgets/${b1}`, { controlMode: 'block' }).expect(200);
    expect((await api('post', `bud/encumbrances/from-po/${po}`).expect(201)).body).toEqual({ created: 1, updated: 0, cancelled: 0 });
    let e = (await api('get', 'bud/encumbrances?status=open').expect(200)).body.find((x: { source_type: string }) => x.source_type === 'po'); expect(e).toMatchObject({ amount: '1000.00', remaining: '1000.00', description: 'PO PO-T1: Printer paper' });
    await pool.query('UPDATE proc_po_lines SET invoiced_qty = 4 WHERE po_id = $1', [po]);
    expect((await api('post', 'bud/encumbrances/sync-pos').expect(201)).body).toMatchObject({ orders: 1, updated: 1, errors: [] });
    e = (await api('get', 'bud/encumbrances').expect(200)).body.find((x: { source_type: string }) => x.source_type === 'po'); expect(e).toMatchObject({ remaining: '600.00', liquidated: '400.00' });
    await pool.query(`UPDATE proc_purchase_orders SET status = 'cancelled' WHERE id = $1`, [po]);
    expect((await api('post', `bud/encumbrances/from-po/${po}`).expect(201)).body.cancelled).toBe(1); expect((await api('get', 'bud/encumbrances?status=open').expect(200)).body.filter((x: { source_type: string }) => x.source_type === 'po')).toHaveLength(0);
  });
  it('versions the budget: copies with a factor and supersedes the approved one', async () => {
    const c = (await api('post', `bud/budgets/${b1}/copy`, { name: 'Revised', factorPct: '110' }).expect(201)).body; expect(c).toMatchObject({ status: 'draft', year: 2026, kind: 'budget' }); expect(c.total).toBe('184800.00');
    await api('post', `bud/budgets/${b1}/copy`, { name: 'Revised' }).expect(409);
    await api('post', `bud/budgets/${c.id}/approve`).expect(201); const list = (await api('get', 'bud/budgets?year=2026').expect(200)).body; expect(list.find((b: { id: string }) => b.id === b1).status).toBe('archived'); expect(list.find((b: { id: string }) => b.id === c.id).status).toBe('approved');
    const next = (await api('post', `bud/budgets/${c.id}/copy`, { name: 'Plan 2027', year: 2027, factorPct: '103' }).expect(201)).body; expect(next.year).toBe(2027); expect(Number(next.total)).toBeCloseTo(184800 * 1.03, 1);
    const fc = (await api('post', 'bud/budgets', { name: 'Q2 forecast', year: 2026, kind: 'forecast' }).expect(201)).body; expect(fc.kind).toBe('forecast');
    await http().get('/api/v1/bud/budgets').set({ 'X-Company-Id': c1 }).expect(401);
  });
});
