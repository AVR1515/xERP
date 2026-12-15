import type { INestApplication } from '@nestjs/common';
import Decimal from 'decimal.js';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { buildSection, natural, tbColumns, type AcctRow } from './report-rules';

const row = (id: string, code: string, type: AcctRow['type'], parent: string | null, postable = true): AcctRow => ({ id, code, name: code, type, normal_balance: type === 'asset' || type === 'expense' ? 'debit' : 'credit', parent_id: parent, is_postable: postable });

describe('report rules', () => {
  it('computes natural balances and trial balance columns', () => {
    expect(natural('debit', 100, 30).toFixed()).toBe('70'); expect(natural('credit', 100, 30).toFixed()).toBe('-70'); expect(natural('credit', 30, 100).toFixed()).toBe('70');
    expect(tbColumns(new Decimal(-5), 2)).toEqual({ debit: '0.00', credit: '5.00' }); expect(tbColumns(new Decimal(5), 2)).toEqual({ debit: '5.00', credit: '0.00' });
  });
  it('rolls amounts up the hierarchy, keeps contra accounts negative and prunes empty branches', () => {
    const rows = [row('h', '1000', 'asset', null, false), row('c', '1100', 'asset', 'h'), row('d', '1590', 'asset', 'h'), row('e', '1900', 'asset', null), row('x', '2000', 'liability', null)];
    const amounts: Record<string, string> = { c: '500', d: '-120', e: '0', x: '70' };
    const s = buildSection(rows, 'asset', (r) => new Decimal(amounts[r.id] ?? 0), false, 2);
    expect(s.total).toBe('380.00');
    expect(s.nodes).toHaveLength(1); expect(s.nodes[0]).toMatchObject({ code: '1000', amount: '380.00' }); expect(s.nodes[0]!.children.map((c) => [c.code, c.amount])).toEqual([['1100', '500.00'], ['1590', '-120.00']]);
    expect(buildSection(rows, 'asset', (r) => new Decimal(amounts[r.id] ?? 0), true, 2).nodes).toHaveLength(2); // includeZero keeps 1900
  });
});

describe('ledger and financial statements API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string, fund: string;
  const acct: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (c = c1) => ({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c });
  const api = (m: 'get' | 'post' | 'put' | 'patch', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set(as(c)).send(body);
  const line = (a: string, side: 'debit' | 'credit', amount: string, extra: object = {}) => ({ accountId: acct[a], [side]: amount, ...extra });
  const post = async (date: string, lines: object[], extra: object = {}) => {
    const j = (await api('post', 'gl/journals', { entryDate: date, description: 'Entry', lines, ...extra }).expect(201)).body;
    await api('post', `gl/journals/${j.id}/submit`).expect(201);
    return (await api('post', `gl/journals/${j.id}/post`).expect(201)).body;
  };
  const rep = async (path: string, c = c1) => (await api('get', `gl/reports/${path}`, undefined, c).expect(200)).body;
  const flat = (nodes: { code: string; amount: string; children: unknown[] }[]): Record<string, string> => Object.fromEntries(nodes.flatMap((n) => [[n.code, n.amount], ...Object.entries(flat(n.children as never))]));

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body;
    for (const n of [0, 1, 2]) await api('post', `gl/periods/${fy.periods[n].id}/open`).expect(201);
    fund = (await api('post', 'gl/funds', { code: 'GRANT', name: 'Grant fund', restriction: 'temporarily_restricted' }).expect(201)).body.id;
    // January
    await post('2026-01-02', [line('1110', 'debit', '10000'), line('3100', 'credit', '10000')]);
    await post('2026-01-10', [line('1110', 'debit', '1000'), line('1200', 'debit', '1000'), line('4100', 'credit', '2000')]);
    await post('2026-01-20', [line('6200', 'debit', '500'), line('1110', 'credit', '500')]);
    await post('2026-01-25', [line('1500', 'debit', '3000'), line('2100', 'credit', '3000')]);
    // February (one fund-restricted grant, one EUR sale)
    await post('2026-02-05', [line('1110', 'debit', '800', { fundId: fund }), line('4300', 'credit', '800', { fundId: fund })]);
    await api('put', 'locale/rates', { from: 'EUR', to: 'USD', date: '2026-02-01', rate: '1.10' }).expect(200);
    await post('2026-02-12', [line('1200', 'debit', '100.00'), line('4100', 'credit', '100.00')], { currency: 'EUR' });
  });
  afterAll(async () => { await ctx.close(); });

  it('produces a trial balance that balances, with opening balances per date range', async () => {
    const jan = await rep('trial-balance?from=2026-01-01&to=2026-01-31');
    expect(jan).toMatchObject({ currency: 'USD', balanced: true, totals: { debit: '15500.00', credit: '15500.00', closingDebit: '15000.00', closingCredit: '15000.00' } });
    const by = Object.fromEntries(jan.rows.map((r: { code: string }) => [r.code, r]));
    expect(by['1110']).toMatchObject({ opening: '0.00', debit: '11000.00', credit: '500.00', closing: '10500.00', closingDebit: '10500.00', closingCredit: '0.00' });
    expect(by['3100']).toMatchObject({ closing: '-10000.00', closingCredit: '10000.00' });
    expect(by['1590']).toBeUndefined(); // no activity
    const feb = await rep('trial-balance?from=2026-02-01&to=2026-02-28');
    expect(feb.balanced).toBe(true);
    const f = Object.fromEntries(feb.rows.map((r: { code: string }) => [r.code, r]));
    expect(f['1110']).toMatchObject({ opening: '10500.00', debit: '800.00', credit: '0.00', closing: '11300.00' });
    expect(f['1200']).toMatchObject({ opening: '1000.00', debit: '110.00', closing: '1110.00' }); // EUR 100 at 1.10
    expect(f['3100']).toMatchObject({ opening: '-10000.00', debit: '0.00' });
    const all = await rep('trial-balance?from=2026-01-01&to=2026-12-31&includeZero=true');
    expect(all.rows.length).toBeGreaterThan(jan.rows.length);
    await api('get', 'gl/reports/trial-balance?from=2026-02-01&to=2026-01-01').expect(400);
  });

  it('filters by fund', async () => {
    const tb = await rep(`trial-balance?from=2026-01-01&to=2026-12-31&fundId=${fund}`);
    expect(tb.rows.map((r: { code: string }) => r.code).sort()).toEqual(['1110', '4300']);
    expect(tb.totals).toMatchObject({ debit: '800.00', credit: '800.00' });
  });

  it('shows the general ledger with running balances and source information', async () => {
    const gl = await rep(`ledger?accountId=${acct['1110']}&from=2026-01-15&to=2026-02-28`);
    expect(gl).toMatchObject({ openingBalance: '11000.00', totalDebit: '800.00', totalCredit: '500.00', closingBalance: '11300.00', count: 2, truncated: false });
    expect(gl.lines.map((l: { date: string; balance: string }) => [l.date, l.balance])).toEqual([['2026-01-20', '10500.00'], ['2026-02-05', '11300.00']]);
    expect(gl.lines[0]).toMatchObject({ number: expect.stringMatching(/^JE-2026-/), source: 'manual', kind: 'standard' });
    const credit = await rep(`ledger?accountId=${acct['4100']}&from=2026-01-01&to=2026-12-31`);
    expect(credit.account.normalBalance).toBe('credit'); expect(credit.closingBalance).toBe('2110.00');
    expect(credit.lines[1]).toMatchObject({ currency: 'EUR', foreignCredit: '100', credit: '110.00' });
    const page = await rep(`ledger?accountId=${acct['1110']}&from=2026-01-01&to=2026-12-31&limit=1&offset=1`);
    expect(page.lines).toHaveLength(1); expect(page.truncated).toBe(true);
    await api('get', `gl/reports/ledger?accountId=${acct['1110']}&from=2026-01-01&to=2026-12-31`, undefined, c2).expect(400);
  });

  it('builds a balanced balance sheet and an income statement with comparatives', async () => {
    const bs = await rep('balance-sheet?asOf=2026-01-31');
    expect(bs).toMatchObject({ balanced: true, assets: { total: '14500.00' }, liabilities: { total: '3000.00' }, totalLiabilitiesAndEquity: '14500.00' });
    expect(bs.equity).toMatchObject({ total: '10000.00', unclosedEarnings: '1500.00', totalEquity: '11500.00' });
    const a = flat(bs.assets.nodes);
    expect(a).toMatchObject({ '1000': '14500.00', '1100': '10500.00', '1110': '10500.00', '1200': '1000.00', '1500': '3000.00' });
    const feb = await rep('balance-sheet?asOf=2026-02-28');
    expect(feb).toMatchObject({ balanced: true, assets: { total: '15410.00' } });
    expect(feb.equity.unclosedEarnings).toBe('2410.00');
    expect((await rep('balance-sheet?asOf=2025-12-31')).assets.total).toBe('0.00');

    const is = await rep('income-statement?from=2026-02-01&to=2026-02-28&compareFrom=2026-01-01&compareTo=2026-01-31');
    expect(is).toMatchObject({ revenue: { total: '910.00' }, expenses: { total: '0.00' }, netIncome: '910.00' });
    expect(flat(is.revenue.nodes)).toMatchObject({ '4000': '910.00', '4100': '110.00', '4300': '800.00' });
    expect(is.comparative).toMatchObject({ from: '2026-01-01', revenue: { total: '2000.00' }, expenses: { total: '500.00' }, netIncome: '1500.00' });
    expect(flat(is.comparative.expenses.nodes)).toMatchObject({ '6000': '500.00', '6200': '500.00' });
    await api('get', 'gl/reports/income-statement?from=2026-01-01&to=2026-01-31&compareFrom=2026-01-01').expect(400);
    // The other company has no GL setup, so nothing of company 1 is reachable from it.
    await api('get', 'gl/reports/income-statement?from=2026-01-01&to=2026-12-31', undefined, c2).expect(400);
  });

  it('drills down from a journal to the event that produced it', async () => {
    await api('post', 'gl/posting-rules', { eventType: 'ar.invoice', name: 'AR', description: 'Invoice {invoice.number}', lines: [{ side: 'debit', accountId: acct['1200'], amount: 'invoice.total' }, { side: 'credit', accountId: acct['4200'], amount: 'invoice.total' }] }).expect(201);
    const ev = (await api('post', 'gl/events', { eventType: 'ar.invoice', sourceModule: 'ar', sourceRef: 'INV-77', date: '2026-02-20', payload: { invoice: { number: 'INV-77', total: '250.00' } } }).expect(201)).body;
    expect(ev.status).toBe('posted');
    const gl = await rep(`ledger?accountId=${acct['4200']}&from=2026-02-01&to=2026-02-28`);
    expect(gl.lines[0]).toMatchObject({ source: 'event:ar.invoice', sourceRef: 'INV-77' });
    const d = await rep(`drilldown/${gl.lines[0].journalId}`);
    expect(d.origin).toMatchObject({ type: 'event', sourceModule: 'ar', sourceRef: 'INV-77', eventType: 'ar.invoice', payload: { invoice: { number: 'INV-77', total: '250.00' } } });
    expect(d.lines).toHaveLength(2);
    const manual = await rep(`drilldown/${(await rep(`ledger?accountId=${acct['3100']}&from=2026-01-01&to=2026-01-31`)).lines[0].journalId}`);
    expect(manual.origin).toEqual({ type: 'manual' });
    await api('get', `gl/reports/drilldown/${gl.lines[0].journalId}`, undefined, c2).expect(404);
    // The statements still balance after more activity.
    expect((await rep('balance-sheet?asOf=2026-02-28')).balanced).toBe(true);
  });
});
