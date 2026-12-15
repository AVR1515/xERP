import type { INestApplication } from '@nestjs/common';
import Decimal from 'decimal.js';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { closingLines } from './close-rules';

const pnl = (accountId: string, net: string, fundId: string | null = null) => ({ accountId, fundId, costCenterId: null, dimensions: {}, net: new Decimal(net) });

describe('closing rules', () => {
  it('reverses income and expenses against retained earnings', () => {
    const r = closingLines([pnl('rev', '-2000'), pnl('exp', '500')], 're');
    expect(r.netIncome.toFixed()).toBe('1500');
    expect(r.lines).toEqual([{ accountId: 'rev', fundId: null, costCenterId: null, dimensions: {}, debit: '2000' }, { accountId: 'exp', fundId: null, costCenterId: null, dimensions: {}, credit: '500' }, expect.objectContaining({ accountId: 're', credit: '1500' })]);
  });
  it('handles losses, wash-outs and empty years', () => {
    const loss = closingLines([pnl('rev', '-100'), pnl('exp', '400')], 're');
    expect(loss.netIncome.toFixed()).toBe('-300'); expect(loss.lines.at(-1)).toMatchObject({ accountId: 're', debit: '300' });
    const wash = closingLines([pnl('rev', '-100'), pnl('exp', '100')], 're');
    expect(wash.lines).toHaveLength(2); expect(wash.netIncome.isZero()).toBe(true);
    expect(closingLines([], 're').lines).toEqual([]);
  });
});

describe('year-end close API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, admin: string, fund: string;
  const acct: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c1 }).send(body);
  const line = (a: string, side: 'debit' | 'credit', amount: string, extra: object = {}) => ({ accountId: acct[a], [side]: amount, ...extra });
  const post = async (date: string, lines: object[]) => {
    const j = (await api('post', 'gl/journals', { entryDate: date, description: 'Entry', lines }).expect(201)).body;
    await api('post', `gl/journals/${j.id}/submit`).expect(201);
    await api('post', `gl/journals/${j.id}/post`).expect(201);
  };
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  const rep = async (path: string) => (await api('get', `gl/reports/${path}`).expect(200)).body;
  let y26: { id: string; periods: { id: string; is_adjustment: boolean }[] }, y27: { id: string; periods: { id: string }[] };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    c1 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'YC', name: 'Close Co' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    y26 = (await api('post', 'gl/fiscal-years', { startYear: 2026, adjustmentPeriod: true }).expect(201)).body;
    y27 = (await api('post', 'gl/fiscal-years', { startYear: 2027 }).expect(201)).body;
    for (const p of y26.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    fund = (await api('post', 'gl/funds', { code: 'GR', name: 'Grant', restriction: 'temporarily_restricted' }).expect(201)).body.id;
    await post('2026-01-02', [line('1110', 'debit', '50000'), line('3100', 'credit', '50000')]);
    for (let m = 1; m <= 12; m++) {
      const d = `2026-${String(m).padStart(2, '0')}-15`;
      await post(d, [line('1110', 'debit', '1000'), line('4100', 'credit', '1000')]); // revenue 1,000 / month
      await post(d, [line('6200', 'debit', '400'), line('1110', 'credit', '400')]); // rent 400 / month
    }
    await post('2026-06-20', [line('1110', 'debit', '700', { fundId: fund }), line('4300', 'credit', '700', { fundId: fund })]);
  });
  afterAll(async () => { await ctx.close(); });

  it('refuses to close while earlier periods are open, with unposted journals, or out of order', async () => {
    expect(msg(await api('post', `gl/fiscal-years/${y26.id}/close`, { dryRun: true }).expect(409))).toMatch(/Close .* first|before closing/);
    const regular = y26.periods.filter((p) => !p.is_adjustment);
    for (const p of regular.slice(0, 11)) await api('post', `gl/periods/${p.id}/close`).expect(201);
    const draft = (await api('post', 'gl/journals', { entryDate: '2026-12-20', description: 'Draft', lines: [line('1110', 'debit', '5'), line('4100', 'credit', '5')] }).expect(201)).body;
    expect(msg(await api('post', `gl/fiscal-years/${y26.id}/close`, {}).expect(409))).toMatch(/not posted/);
    await api('post', `gl/journals/${draft.id}/submit`).expect(201); // deleting a submitted draft isn't allowed; post it instead
    await api('post', `gl/journals/${draft.id}/post`).expect(201);
    expect(msg(await api('post', `gl/fiscal-years/${y27.id}/close`, {}).expect(409))).toMatch(/fiscal year FY2026 first/);
  });

  it('previews, then closes the year; statements and opening balances stay consistent', async () => {
    const before = await rep('balance-sheet?asOf=2026-12-31');
    expect(before.balanced).toBe(true);
    const ni = '7905.00'; // 12 x (1000 - 400) + 700 + 5
    expect(before.equity.unclosedEarnings).toBe(ni);

    const dry = (await api('post', `gl/fiscal-years/${y26.id}/close`, { dryRun: true }).expect(201)).body;
    expect(dry).toMatchObject({ dryRun: true, year: 'FY2026', date: '2026-12-31', netIncome: '7905' });
    expect(dry.closings).toHaveLength(2); // one entry for the general fund, one for the grant fund
    expect((await api('get', `gl/fiscal-years/${y26.id}/closing`).expect(200)).body.closing).toBeNull();

    const r = (await api('post', `gl/fiscal-years/${y26.id}/close`, {}).expect(201)).body;
    expect(r).toMatchObject({ dryRun: false, netIncome: '7905' }); expect(r.journalIds).toHaveLength(2);
    const st = (await api('get', `gl/fiscal-years/${y26.id}/closing`).expect(200)).body;
    expect(st).toMatchObject({ status: 'closed', closing: { netIncome: '7905', journalIds: r.journalIds } });

    const after = await rep('balance-sheet?asOf=2026-12-31');
    expect(after).toMatchObject({ balanced: true, assets: { total: before.assets.total } });
    expect(after.equity.unclosedEarnings).toBe('0.00');
    const re = after.equity.nodes.flatMap((n: { code: string; amount: string; children: { code: string; amount: string }[] }) => [n, ...n.children]).find((n: { code: string }) => n.code === '3200');
    expect(re.amount).toBe('7905.00');

    // The income statement still reports the year (closing entries are excluded) and the ledger shows them.
    const is = await rep('income-statement?from=2026-01-01&to=2026-12-31');
    expect(is.netIncome).toBe('7905.00');
    const led = await rep(`ledger?accountId=${acct['4100']}&from=2026-12-31&to=2026-12-31`);
    expect(led.lines.some((l: { kind: string }) => l.kind === 'closing')).toBe(true);
    expect(led.closingBalance).toBe('0.00');
    expect((await rep('trial-balance?from=2026-01-01&to=2026-12-31')).balanced).toBe(true);
    // Per-fund result: the grant fund closes its own revenue to retained earnings under that fund.
    const grant = await rep(`trial-balance?from=2026-01-01&to=2026-12-31&fundId=${fund}`);
    expect(Object.fromEntries(grant.rows.map((x: { code: string; closing: string }) => [x.code, x.closing]))).toMatchObject({ '1110': '700.00', '4300': '0.00', '3200': '-700.00' });

    // Next year starts from the carried balances with all income/expense accounts at zero.
    const ob = (await api('get', `gl/fiscal-years/${y27.id}/opening-balances`).expect(200)).body;
    expect(ob).toMatchObject({ balanced: true, unclosedPriorYears: false, year: 'FY2027' });
    const codes = Object.fromEntries(ob.rows.map((x: { code: string; opening: string }) => [x.code, x.opening]));
    expect(codes).toMatchObject({ '3100': '-50000.00', '3200': '-7905.00' });
    expect(new Decimal(ob.totals.debit).toFixed(2)).toBe(after.assets.total);
    const tb27 = await rep('trial-balance?from=2027-01-01&to=2027-12-31&includeZero=true');
    expect(tb27.rows.filter((x: { type: string; opening: string }) => ['revenue', 'expense'].includes(x.type)).every((x: { opening: string }) => x.opening === '0.00')).toBe(true);
  });

  it('keeps the closed year closed', async () => {
    await api('post', `gl/fiscal-years/${y26.id}/close`, {}).expect(409); // already closed
    await api('post', `gl/periods/${y26.periods[0]!.id}/reopen`).expect(409);
    const j = (await api('post', 'gl/journals', { entryDate: '2026-12-10', description: 'Late', lines: [line('1110', 'debit', '1'), line('4100', 'credit', '1')] }).expect(201)).body;
    await api('post', `gl/journals/${j.id}/submit`).expect(400);
    // 2027 can now be closed in turn (no activity: no closing journals, still closes).
    for (const p of y27.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    for (const p of y27.periods.slice(0, 11)) await api('post', `gl/periods/${p.id}/close`).expect(201);
    expect((await api('post', `gl/fiscal-years/${y27.id}/close`, { dryRun: true }).expect(201)).body.closings).toEqual([]);
  });
});
