import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { cashForecast, exposure, hedgeMtm, loanSchedule, simpleInterest } from './tr-rules';

describe('Treasury rules', () => {
  it('amortizes annuity, equal-principal and interest-only loans exactly', () => {
    const a = loanSchedule({ principal: '12000', annualRate: '12', termMonths: 12, startDate: '2026-02-01', type: 'annuity' });
    expect(a[0]).toMatchObject({ dueDate: '2026-03-01', interest: '120.00', principal: '946.19', payment: '1066.19', balance: '11053.81' }); expect(a.at(-1)!.balance).toBe('0.00'); expect(a.reduce((s, x) => s + Number(x.principal), 0)).toBeCloseTo(12000, 2);
    const e = loanSchedule({ principal: '1200', annualRate: '12', termMonths: 12, startDate: '2026-01-31', type: 'equal_principal' }); expect(e[0]).toMatchObject({ principal: '100.00', interest: '12.00' }); expect(e[1]!.dueDate).toBe('2026-03-31'); expect(e[0]!.dueDate).toBe('2026-02-28'); expect(e.at(-1)!.balance).toBe('0.00');
    const b = loanSchedule({ principal: '12000', annualRate: '12', termMonths: 3, startDate: '2026-01-01', type: 'interest_only' }); expect(b.map((x) => x.payment)).toEqual(['120.00', '120.00', '12120.00']);
    expect(loanSchedule({ principal: '1000', annualRate: '0', termMonths: 3, startDate: '2026-01-01', type: 'annuity' }).map((x) => x.principal)).toEqual(['333.33', '333.33', '333.34']);
  });
  it('accrues interest and marks forwards to market', () => {
    expect(simpleInterest('10000', '5', 90)).toBe('123.29'); expect(simpleInterest('10000', '5', 0)).toBe('0.00');
    expect(hedgeMtm('buy', '100000', '1.10', '1.15')).toBe('5000.00'); expect(hedgeMtm('sell', '100000', '1.10', '1.15')).toBe('-5000.00'); expect(hedgeMtm('sell', '100000', '1.10', '1.05')).toBe('5000.00');
  });
  it('computes FX exposure against forwards and weekly cash buckets', () => {
    expect(exposure({ EUR: '100000' }, { EUR: '20000', GBP: '5000' }, [{ currency: 'EUR', direction: 'sell', notional: '50000' }])).toEqual([{ currency: 'EUR', receivables: '100000.00', payables: '20000.00', net: '80000.00', hedged: '50000.00', unhedged: '30000.00' }, { currency: 'GBP', receivables: '0.00', payables: '5000.00', net: '-5000.00', hedged: '0.00', unhedged: '-5000.00' }]);
    const f = cashForecast('1000', [{ date: '2026-02-20', amount: '500', category: 'receivables' }, { date: '2026-03-03', amount: '-300', category: 'payables' }, { date: '2026-03-12', amount: '-900', category: 'loans' }, { date: '2026-06-01', amount: '9999', category: 'other' }], '2026-03-01', 3, '800');
    expect(f.weeks.map((w) => w.closing)).toEqual(['1200.00', '300.00', '300.00']); expect(f.weeks[0]).toMatchObject({ totalIn: '500.00', totalOut: '300.00' }); expect(f.lowest).toMatchObject({ week: 2, balance: '300.00' }); expect(f.shortfallWeeks).toEqual([2, 3]);
  });
});

describe('Treasury API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, c1: string, c2: string, bank: string, loan: string, inv: string;
  const acct: Record<string, string> = {}; const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const msg = (r: { body: { error: { message: string } } }) => r.body.error.message;
  const bal = async (code: string) => Number((await api('get', `gl/reports/ledger?accountId=${acct[code]}&from=2026-01-01&to=2026-12-31`).expect(200)).body.closingBalance);
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken; const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'T1', name: 'Tr One' }).expect(201)).body.id; c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'T2', name: 'Tr Two' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard'); for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    for (const p of (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    bank = (await api('post', 'ap/bank-accounts', { code: 'OP', name: 'Operating', bankName: 'Chase', glAccountId: acct['1110'] }).expect(201)).body.id;
    const j = (await api('post', 'gl/journals', { entryDate: '2026-01-01', description: 'Opening cash', lines: [{ accountId: acct['1110'], debit: '100000' }, { accountId: acct['3100'], credit: '100000' }] }).expect(201)).body; await api('post', `gl/journals/${j.id}/submit`).expect(201); await api('post', `gl/journals/${j.id}/post`).expect(201);
  });
  afterAll(async () => { await ctx.close(); });

  it('disburses a loan, freezes the schedule and pays installments in order', async () => {
    const body = { lender: 'First Bank', principal: '12000', annualRate: '12', termMonths: 12, startDate: '2026-02-01', loanAccountId: acct['2700'], interestAccountId: acct['6900'], bankAccountId: bank };
    await api('post', 'tr/loans', { ...body, bankAccountId: '019a0000-0000-7000-8000-000000000000' }).expect(400);
    const d = (await api('post', 'tr/loans', body).expect(201)).body; loan = d.id; expect(d).toMatchObject({ number: 'LN-0001', status: 'draft', totalInterest: '794.23' }); expect(d.schedule).toHaveLength(12);
    await api('post', `tr/loans/${loan}/pay/1`, { date: '2026-03-01' }).expect(409); // not active
    const a = (await api('post', `tr/loans/${loan}/activate`).expect(201)).body; expect(a.status).toBe('active'); expect(Math.abs(await bal('2700'))).toBe(12000);
    await api('post', `tr/loans/${loan}/activate`).expect(409);
    expect(msg(await api('post', `tr/loans/${loan}/pay/2`, { date: '2026-04-01' }).expect(409))).toMatch(/earlier installments/);
    const p = (await api('post', `tr/loans/${loan}/pay/1`, { date: '2026-03-01' }).expect(201)).body; expect(p.outstanding).toBe('11053.81'); expect(p.schedule[0].paidOn).toBe('2026-03-01'); expect(Math.abs(await bal('2700'))).toBe(11053.81); expect(await bal('6900')).toBe(120);
    await api('post', `tr/loans/${loan}/pay/1`, { date: '2026-03-01' }).expect(409); expect((await api('get', 'tr/loans').expect(200)).body[0]).toMatchObject({ outstanding: '11053.81', next_due: '2026-04-01' });
    await api('get', `tr/loans/${loan}`, undefined, admin, c2).expect(404);
  });
  it('buys a certificate of deposit and matures it with interest', async () => {
    const d = (await api('post', 'tr/investments', { name: '6-month CD', kind: 'cd', principal: '50000', annualRate: '4.8', startDate: '2026-01-15', maturityDate: '2026-07-14', investmentAccountId: acct['1120'], incomeAccountId: acct['4200'], bankAccountId: bank }).expect(201)).body; inv = d.id;
    expect(d).toMatchObject({ number: 'IV-0001', status: 'draft', termDays: 180, maturityValue: '51183.56' });
    await api('post', `tr/investments/${inv}/mature`, { date: '2026-07-14' }).expect(409); const b = (await api('post', `tr/investments/${inv}/buy`).expect(201)).body; expect(b.status).toBe('active');
    expect(Number(b.accruedInterest)).toBeGreaterThan(0); expect(await bal('1120')).toBe(50000);
    expect(msg(await api('post', `tr/investments/${inv}/mature`, { date: '2026-07-01' }).expect(409))).toMatch(/matures on 2026-07-14/);
  });
  it('projects weekly cash from balances, receivables, loans and manual items', async () => {
    await api('put', 'ar/settings', { controlAccountId: acct['1200'] }).expect(200);
    const cust = (await api('post', 'parties', { code: 'C1', legalName: 'Customer', isCustomer: true }).expect(201)).body.id;
    const doc = (await api('post', 'ar/documents', { customerId: cust, kind: 'invoice', docDate: '2026-03-01', dueDate: '2026-03-10', taxMode: 'none', lines: [{ description: 'Services', accountId: acct['4200'], amount: '4000' }] }).expect(201)).body;
    await api('post', `ar/documents/${doc.id}/submit`).expect(201); await api('post', `ar/documents/${doc.id}/post`).expect(201);
    await api('post', 'tr/cash-items', { date: '2026-03-10', description: 'Grant', amount: '5000', category: 'grants' }).expect(201); const out = (await api('post', 'tr/cash-items', { date: '2026-03-20', description: 'Insurance', amount: '-2000' }).expect(201)).body;
    const f = (await api('get', 'tr/forecast?from=2026-03-01&weeks=6&minCash=70000').expect(200)).body;
    expect(f.opening).toBe('60933.81'); expect(f.weeks).toHaveLength(6); expect(f.weeks[1]).toMatchObject({ totalIn: '9000.00', inflows: { receivables: '4000.00', grants: '5000.00' } }); expect(f.weeks[2].outflows).toEqual({ other: '2000.00' }); expect(f.weeks[4].outflows).toEqual({ loans: '1066.19' });
    expect(f.weeks[5].closing).toBe('66867.62'); expect(f.lowest).toMatchObject({ week: 1, balance: '60933.81' }); expect(f.shortfallWeeks).toEqual([1, 2, 3, 4, 5, 6]);
    expect((await api('get', 'tr/forecast?from=2026-03-01&weeks=6&arDelayDays=14').expect(200)).body.weeks[3].inflows).toEqual({ receivables: '4000.00' });
    await api('delete', `tr/cash-items/${out.id}`).expect(200); expect((await api('get', 'tr/cash-items').expect(200)).body).toHaveLength(1);
    expect((await api('get', 'tr/forecast?weeks=2', undefined, admin, c2).expect(200)).body.opening).toBe('0.00'); await api('get', 'tr/forecast?weeks=60').expect(400);
  });
  it('matures the CD into the bank with interest income', async () => {
    const m = (await api('post', `tr/investments/${inv}/mature`, { date: '2026-07-14' }).expect(201)).body; expect(m).toMatchObject({ status: 'matured', interest_received: '1183.56' }); expect(await bal('1120')).toBe(0); expect(Math.abs(await bal('4200'))).toBeCloseTo(5183.56, 2);
    await api('post', `tr/investments/${inv}/mature`, { date: '2026-07-14' }).expect(409);
  });
  it('tracks FX forwards, marks them to market and settles the gain', async () => {
    await api('post', 'tr/hedges', { currency: 'USD', direction: 'buy', notional: '1000', contractRate: '1', tradeDate: '2026-03-01', settlementDate: '2026-06-01' }).expect(400); // base currency
    await api('post', 'tr/hedges', { currency: 'EUR', direction: 'buy', notional: '1000', contractRate: '1', tradeDate: '2026-03-01', settlementDate: '2026-02-01' }).expect(400);
    await api('put', 'locale/rates', { from: 'EUR', to: 'USD', date: '2026-03-15', rate: '1.15' }).expect(200);
    const h = (await api('post', 'tr/hedges', { currency: 'EUR', direction: 'buy', notional: '100000', contractRate: '1.10', tradeDate: '2026-03-01', settlementDate: '2026-06-01', counterparty: 'Chase' }).expect(201)).body;
    expect(h).toMatchObject({ number: 'HG-0001', spot: '1.1500000000', unrealized: '5000.00', status: 'open' });
    const sold = (await api('post', 'tr/hedges', { currency: 'EUR', direction: 'sell', notional: '30000', contractRate: '1.12', tradeDate: '2026-03-01', settlementDate: '2026-06-01' }).expect(201)).body; expect(sold.unrealized).toBe('-900.00');
    expect((await api('get', 'tr/exposure').expect(200)).body).toEqual([{ currency: 'EUR', receivables: '0.00', payables: '0.00', net: '0.00', hedged: '-70000.00', unhedged: '70000.00' }]);
    const before = await bal('1110'); const s = (await api('post', `tr/hedges/${h.id}/settle`, { date: '2026-06-01', settleRate: '1.12', bankAccountId: bank, gainLossAccountId: acct['4300'] }).expect(201)).body; expect(s).toMatchObject({ status: 'settled', realized: '2000.00' });
    expect(await bal('1110')).toBe(before + 2000); expect(Math.abs(await bal('4300'))).toBe(2000); await api('post', `tr/hedges/${h.id}/settle`, { date: '2026-06-01', settleRate: '1.12', bankAccountId: bank, gainLossAccountId: acct['4300'] }).expect(409);
    expect((await api('post', `tr/hedges/${sold.id}/cancel`).expect(201)).body.status).toBe('cancelled'); await api('post', `tr/hedges/${sold.id}/cancel`).expect(409);
    await http().get('/api/v1/tr/forecast').set({ 'X-Company-Id': c1 }).expect(401);
  });
});
