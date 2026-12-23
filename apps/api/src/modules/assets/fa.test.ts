import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import Decimal from 'decimal.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { addMonthsFirst, disposalResult, lastOfMonth, monthlyDepreciation, monthsBetween, schedule } from './fa-rules';

describe('Fixed-asset rules', () => {
  it('straight line, with salvage and an exact total', () => {
    expect(monthlyDepreciation({ method: 'straight_line', cost: '12000', salvage: '0', lifeMonths: 12, index: 0, accumulated: '0' })).toBe('1000.00');
    expect(monthlyDepreciation({ method: 'straight_line', cost: '11000', salvage: '1000', lifeMonths: 10, index: 3, accumulated: '3000' })).toBe('1000.00');
    const s = schedule({ method: 'straight_line', cost: '1000', salvage: '0', lifeMonths: 3 }, '2026-01-01'); expect(s.map((x) => x.amount)).toEqual(['333.33', '333.34', '333.33']); expect(s.at(-1)!.nbv).toBe('0.00');
    expect(monthlyDepreciation({ method: 'straight_line', cost: '1000', salvage: '0', lifeMonths: 3, index: 3, accumulated: '1000' })).toBe('0.00');
  });
  it('declining balance switches to straight line and stops at salvage', () => {
    const s = schedule({ method: 'declining_balance', cost: '12000', salvage: '1200', lifeMonths: 60, dbFactor: '2' }, '2026-01-01');
    expect(s[0]!.amount).toBe('400.00'); expect(s[1]!.amount).toBe('386.67'); expect(Number(s[0]!.amount)).toBeGreaterThan(Number(s[59]!.amount));
    expect(s.length).toBe(60); expect(s.at(-1)!.nbv).toBe('1200.00'); expect(s.every((x) => Number(x.nbv) >= 1200)).toBe(true);
    expect(s.reduce((a, x) => a.plus(x.amount), new Decimal(0)).toFixed(2)).toBe('10800.00');
  });
  it('sum of digits and calendar helpers', () => {
    expect(schedule({ method: 'sum_of_digits', cost: '1000', salvage: '0', lifeMonths: 4 }, '2026-01-01').map((x) => x.amount)).toEqual(['400.00', '300.00', '200.00', '100.00']);
    expect(addMonthsFirst('2026-11-01', 3)).toBe('2027-02-01'); expect(addMonthsFirst('2026-01-01', -1)).toBe('2025-12-01'); expect(monthsBetween('2026-01-01', '2027-03-01')).toBe(14); expect(lastOfMonth('2028-02-01')).toBe('2028-02-29');
    expect(disposalResult('36000', '10800', '30000')).toEqual({ nbv: '25200.00', gain: '4800.00' }); expect(disposalResult('36000', '10800', '20000').gain).toBe('-5200.00');
  });
});

describe('Fixed assets API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, c1: string, c2: string, klass: string, tax: string, cc1: string, cc2: string;
  const acct: Record<string, string> = {}; const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const bal = async (code: string, co = c1) => (await api('get', `gl/reports/ledger?accountId=${acct[code]}&from=2026-01-01&to=2026-12-31`, undefined, admin, co).expect(200)).body.closingBalance as string;
  const msg = (r: { body: { error: { message: string } } }) => r.body.error.message;
  let assetA: string; let books: { id: string; code: string }[];
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken; const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'F1', name: 'FA One' }).expect(201)).body.id; c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'F2', name: 'FA Two' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard'); for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    for (const p of (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body.periods.slice(0, 10)) await api('post', `gl/periods/${p.id}/open`).expect(201);
    cc1 = (await api('post', 'gl/cost-centers', { code: 'IT', name: 'IT' }).expect(201)).body.id; cc2 = (await api('post', 'gl/cost-centers', { code: 'OPS', name: 'Ops' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('sets up books and classes', async () => {
    books = (await api('get', 'fa/books').expect(200)).body; expect(books).toHaveLength(1); expect(books[0]).toMatchObject({ code: 'CORP', is_primary: true });
    tax = (await api('post', 'fa/books', { code: 'TAX', name: 'Tax (MACRS-like)' }).expect(201)).body.id; await api('post', 'fa/books', { code: 'TAX', name: 'dup' }).expect(409);
    const cls = { code: 'IT', name: 'IT equipment', assetAccountId: acct['1500'], accumAccountId: acct['1590'], expenseAccountId: acct['6500'], gainLossAccountId: acct['4900'], lifeMonths: 36, salvagePct: '10' };
    await api('post', 'fa/classes', { ...cls, assetAccountId: '019a0000-0000-7000-8000-000000000000' }).expect(400);
    klass = (await api('post', 'fa/classes', cls).expect(201)).body.id; await api('post', 'fa/classes', cls).expect(409);
    books = (await api('get', 'fa/books').expect(200)).body; expect(books.map((b) => b.code)).toEqual(['CORP', 'TAX']);
  });
  it('registers an asset and places it in service in every book', async () => {
    await api('post', 'fa/assets', { name: 'Server', classId: klass, acquisitionDate: '2026-01-10', cost: '0' }).expect(400);
    const a = (await api('post', 'fa/assets', { name: 'Server rack', classId: klass, acquisitionDate: '2026-01-10', cost: '36000', serialNo: 'SR-1', costCenterId: cc1 }).expect(201)).body; assetA = a.id;
    expect(a).toMatchObject({ number: 'FA-0001', status: 'draft' });
    await api('post', `fa/assets/${assetA}/in-service`, { inServiceDate: '2026-01-05' }).expect(400);
    const s = (await api('post', `fa/assets/${assetA}/in-service`, { inServiceDate: '2026-01-15', books: [{ bookId: tax, method: 'declining_balance', lifeMonths: 60, salvageValue: '0' }] }).expect(201)).body;
    expect(s.status).toBe('in_service'); const corp = s.books.find((b: { book: string }) => b.book === 'CORP'); const tx = s.books.find((b: { book: string }) => b.book === 'TAX');
    expect(corp).toMatchObject({ method: 'straight_line', life_months: 36, salvage_value: '3600.00', start_period: '2026-01-01' }); expect(corp.schedule).toHaveLength(36); expect(corp.schedule[0].amount).toBe('900.00'); expect(tx.schedule[0].amount).toBe('1200.00');
    await api('post', `fa/assets/${assetA}/in-service`, { inServiceDate: '2026-01-15' }).expect(409);
  });
  it('depreciates month by month: posts the primary book only, idempotently', async () => {
    const r = (await api('post', 'fa/depreciation/run', { period: '2026-03' }).expect(201)).body; expect(r).toMatchObject({ entries: 6, total: '2700.00' }); expect(r.journals.map((j: { period: string }) => j.period)).toEqual(['2026-01', '2026-02', '2026-03']);
    expect(await bal('6500')).toBe('2700.00'); expect(Math.abs(Number(await bal('1590')))).toBe(2700);
    expect(msg(await api('post', 'fa/depreciation/run', { period: '2026-03' }).expect(409))).toMatch(/nothing to depreciate/);
    const r2 = (await api('post', 'fa/depreciation/run', { period: '2026-04' }).expect(201)).body; expect(r2).toMatchObject({ entries: 2, total: '900.00' });
    const d = (await api('get', `fa/assets/${assetA}`).expect(200)).body; const corp = d.books.find((b: { book: string }) => b.book === 'CORP'); const tx = d.books.find((b: { book: string }) => b.book === 'TAX');
    expect(corp).toMatchObject({ accumulated: '3600.00', nbv: '32400.00', periods: 4 }); expect(corp.schedule).toHaveLength(32); expect(Number(tx.accumulated)).toBeGreaterThan(4500); // declining balance is faster than the GL book
    expect(await bal('6500')).toBe('3600.00'); expect((await api('get', 'fa/depreciation/runs').expect(200)).body).toHaveLength(2);
    const ledger = (await api('get', `gl/reports/ledger?accountId=${acct['6500']}&from=2026-01-01&to=2026-12-31`).expect(200)).body; expect(ledger.lines[0].costCenterId ?? ledger.lines[0].cost_center_id).toBe(cc1);
  });
  it('transfers cost center and location without touching the books', async () => {
    await api('post', `fa/assets/${assetA}/transfer`, { date: '2026-04-30' }).expect(400);
    const t = (await api('post', `fa/assets/${assetA}/transfer`, { date: '2026-04-30', costCenterId: cc2, location: 'Branch 2' }).expect(201)).body; expect(t).toMatchObject({ cost_center_id: cc2, location: 'Branch 2' }); expect(t.transactions.map((x: { type: string }) => x.type)).toEqual(['acquired', 'in_service', 'transfer']);
    expect((await api('post', 'fa/depreciation/run', { period: '2026-05' }).expect(201)).body.total).toBe('900.00'); expect(await bal('6500')).toBe('4500.00');
  });
  it('revalues the GL book and depreciates the new base over the remaining life', async () => {
    await api('post', `fa/assets/${assetA}/revalue`, { date: '2026-05-31', newCost: '36000', surplusAccountId: acct['3300'] }).expect(400);
    const v = (await api('post', `fa/assets/${assetA}/revalue`, { date: '2026-05-31', newCost: '41000', surplusAccountId: acct['3300'] }).expect(201)).body.books[0];
    expect(v.cost).toBe('41000.00'); expect(v.nbv).toBe('36500.00'); // 41000 − 4500 accumulated
    expect(Math.abs(Number(await bal('3300')))).toBe(5000);
    expect((await api('post', 'fa/depreciation/run', { period: '2026-06' }).expect(201)).body.journals[0].amount).toBe('1061.29'); // (41000 − 3600 − 4500) ÷ 31 remaining months
    await api('post', `fa/assets/${assetA}/revalue`, { date: '2026-06-30', newCost: '100', surplusAccountId: acct['3300'] }).expect(400);
  });
  it('disposes with gain or loss, only after depreciation is current', async () => {
    expect(msg(await api('post', `fa/assets/${assetA}/dispose`, { date: '2026-09-30', proceeds: '30000', proceedsAccountId: acct['1110'] }).expect(409))).toMatch(/through 2026-08/);
    await api('post', 'fa/depreciation/run', { period: '2026-08' }).expect(201); // Jul + Aug → accumulated 4500 + 3 × 1061.29 = 7683.87
    await api('post', `fa/assets/${assetA}/dispose`, { date: '2026-09-30', proceeds: '30000' }).expect(400); // proceeds need an account
    const d = (await api('post', `fa/assets/${assetA}/dispose`, { date: '2026-09-30', proceeds: '30000', proceedsAccountId: acct['1110'] }).expect(201)).body;
    expect(d).toMatchObject({ status: 'disposed', nbvAtDisposal: '33316.13', gain: '-3316.13' }); expect(Math.abs(Number(await bal('4900')))).toBe(3316.13); expect(await bal('1110')).toBe('30000.00');
    await api('post', `fa/assets/${assetA}/dispose`, { date: '2026-09-30' }).expect(409); await api('post', 'fa/depreciation/run', { period: '2026-10' }).expect(409);
    await api('post', `fa/assets/${assetA}/transfer`, { date: '2026-10-01', location: 'x' }).expect(409);
    expect(d.transactions.at(-1)).toMatchObject({ type: 'disposal' });
  });
  it('summarizes the register per class and isolates companies', async () => {
    const b = (await api('post', 'fa/assets', { name: 'Laptop', classId: klass, acquisitionDate: '2026-02-01', cost: '1200' }).expect(201)).body; await api('post', `fa/assets/${b.id}/in-service`, { inServiceDate: '2026-02-01' }).expect(201);
    await api('post', 'fa/depreciation/run', { period: '2026-02' }).expect(201);
    const s = (await api('get', 'fa/summary').expect(200)).body; expect(s).toMatchObject({ assets: 1, cost: '1200.00', accumulated: '30.00', nbv: '1170.00' }); expect(s.byClass[0]).toMatchObject({ class: 'IT', assets: 1 });
    expect((await api('get', 'fa/assets?status=disposed').expect(200)).body).toHaveLength(1); expect((await api('get', 'fa/assets', undefined, admin, c2).expect(200)).body).toEqual([]); await api('get', `fa/assets/${assetA}`, undefined, admin, c2).expect(404);
    await http().get('/api/v1/fa/summary').set({ 'X-Company-Id': c1 }).expect(401);
  });
});
