import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { eliminate, statements, translate } from './con-rules';

describe('Consolidation rules', () => {
  it('translates at closing/average rates and plugs the CTA', () => {
    const t = translate([{ code: '1110', name: 'Cash', type: 'asset', amount: '1000' }, { code: '3100', name: 'Capital', type: 'equity', amount: '-700' }, { code: '4100', name: 'Sales', type: 'revenue', amount: '-500' }, { code: '6100', name: 'Rent', type: 'expense', amount: '200' }], '1.10', '1.05');
    expect(t.rows.map((r) => r.amount)).toEqual(['1100.00', '-770.00', '-525.00', '210.00']); expect(t.cta).toBe('-15.00');
    expect(translate([{ code: '1110', name: 'Cash', type: 'asset', amount: '1000' }, { code: '3100', name: 'Cap', type: 'equity', amount: '-1000' }], '1.2', '1.2', '0.5').rows.map((r) => r.amount)).toEqual(['600.00', '-600.00']);
  });
  it('eliminates the lower side of an intercompany pair and flags differences', () => {
    expect(eliminate({ name: 'IC', debitCode: '2150', creditCode: '1250' }, { '2150': '-900.00', '1250': '1000.00' })).toMatchObject({ eliminated: '900.00', mismatch: '100.00', reconciled: false });
    expect(eliminate({ name: 'IC', debitCode: '2150', creditCode: '1250' }, { '2150': '-500', '1250': '500' })).toMatchObject({ eliminated: '500.00', reconciled: true });
    expect(eliminate({ name: 'IC', debitCode: '2150', creditCode: '1250' }, {}).eliminated).toBe('0.00');
    expect(statements([{ type: 'asset', consolidated: '100' }, { type: 'liability', consolidated: '-40' }, { type: 'equity', consolidated: '-50' }, { type: 'revenue', consolidated: '-30' }, { type: 'expense', consolidated: '20' }])).toMatchObject({ assets: '100.00', netIncome: '10.00', balanced: true });
  });
});

describe('Consolidation API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, us: string, eu: string, grp: string;
  const acct: Record<string, Record<string, string>> = {}; const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, co = us) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': co }).send(body);
  const msg = (r: { body: { error: { message: string } } }) => r.body.error.message;
  const journal = async (co: string, date: string, lines: [string, string, string][]) => {
    const j = (await api('post', 'gl/journals', { entryDate: date, description: 'Seed', lines: lines.map(([c, d, cr]) => ({ accountId: acct[co]![c], ...(d !== '0' ? { debit: d } : { credit: cr }) })) }, co).expect(201)).body;
    await api('post', `gl/journals/${j.id}/submit`, undefined, co).expect(201); await api('post', `gl/journals/${j.id}/post`, undefined, co).expect(201);
  };
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app; admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    us = (await http().post('/api/v1/org/companies').set(h).send({ code: 'HQ', name: 'Parent Inc' }).expect(201)).body.id; eu = (await http().post('/api/v1/org/companies').set(h).send({ code: 'EU', name: 'Euro GmbH', baseCurrency: 'EUR' }).expect(201)).body.id;
    for (const co of [us, eu]) { await api('post', 'gl/accounts/seed-standard', undefined, co); acct[co] = {}; for (const a of (await api('get', 'gl/accounts', undefined, co).expect(200)).body) acct[co]![a.code] = a.id;
      for (const p of (await api('post', 'gl/fiscal-years', { startYear: 2026 }, co).expect(201)).body.periods) await api('post', `gl/periods/${p.id}/open`, undefined, co).expect(201); }
    // Parent: capital 100k, cash 100k; owes nothing; has an intercompany receivable 10k from EU (booked in 1400 as the IC account) and sells 20k.
    await journal(us, '2026-01-01', [['1110', '100000', '0'], ['3300', '0', '100000']]);
    await journal(us, '2026-02-01', [['1400', '10000', '0'], ['1110', '0', '10000']]);
    await journal(us, '2026-03-01', [['1110', '20000', '0'], ['4100', '0', '20000']]);
    // EU (EUR): capital 50k, owes parent 9k (payable 2200), rent expense 4k.
    await journal(eu, '2026-01-01', [['1110', '50000', '0'], ['3300', '0', '50000']]);
    await journal(eu, '2026-02-01', [['1110', '9000', '0'], ['2200', '0', '9000']]);
    await journal(eu, '2026-03-01', [['6100', '4000', '0'], ['1110', '0', '4000']]);
    await api('put', 'locale/rates', { from: 'EUR', to: 'USD', date: '2026-01-01', rate: '1.00' }).expect(200); await api('put', 'locale/rates', { from: 'EUR', to: 'USD', date: '2026-03-31', rate: '1.10' }).expect(200);
  });
  afterAll(async () => { await ctx.close(); });

  it('builds a group with members, ownership and validation', async () => {
    await api('post', 'con/groups', { code: 'G', name: 'Group', currency: 'XXX' }).expect(400);
    const g = (await api('post', 'con/groups', { code: 'G', name: 'Group', currency: 'USD' }).expect(201)).body; grp = g.id; await api('post', 'con/groups', { code: 'G', name: 'Dup', currency: 'USD' }).expect(409);
    await api('put', `con/groups/${grp}/members/${us}`, {}).expect(200); const m = (await api('put', `con/groups/${grp}/members/${eu}`, { ownershipPct: '80' }).expect(200)).body; expect(m.members).toHaveLength(2); expect(m.members.find((x: { code: string }) => x.code === 'EU')).toMatchObject({ ownership_pct: '80.0000', method: 'full' });
    await api('put', `con/groups/${grp}/members/${eu}`, { ownershipPct: '150' }).expect(400); await api('get', `con/groups/${grp}`, undefined, eu).expect(404);
    await api('post', `con/groups/${grp}/rules`, { name: 'IC balances', debitCode: '2200', creditCode: '1400' }).expect(201); await api('post', `con/groups/${grp}/rules`, { name: 'bad', debitCode: '1', creditCode: '1' }).expect(400);
    await api('post', `con/groups/${grp}/maps`, { companyId: us, accountId: acct[eu]!['1110'], groupCode: '1110' }).expect(400);
  });
  it('consolidates: translation, eliminations and the mismatch', async () => {
    const c = (await api('get', `con/groups/${grp}/consolidate?asOf=2026-03-31`).expect(200)).body; const row = (code: string) => c.rows.find((r: { code: string }) => r.code === code);
    expect(c.members.find((m: { code: string }) => m.code === 'EU')).toMatchObject({ closingRate: '1.1', averageRate: '1.05', cta: '200.00', nci: '10120.00' });
    expect(row('1110')).toMatchObject({ combined: '170500.00', consolidated: '170500.00' }); // 100000-10000+20000 + (50000+9000-4000)*1.10
    expect(row('1110').members[us]).toBe('110000.00'); expect(row('1110').members[eu]).toBe('60500.00'); expect(row('6100').members[eu]).toBe('4200.00'); expect(row('3300').members[eu]).toBe('-55000.00');
    expect(row('2200').members[eu]).toBe('-9900.00'); expect(row('1400').members[us]).toBe('10000.00'); expect(c.eliminations[0]).toMatchObject({ eliminated: '9900.00', mismatch: '100.00', reconciled: false });
    expect(row('2200')).toMatchObject({ eliminations: '9900.00', consolidated: '0.00' }); expect(row('1400')).toMatchObject({ eliminations: '-9900.00', consolidated: '100.00' });
    expect(c.totals.balanced).toBe(true); expect(c.statements.balanced).toBe(true); expect(c.nci).toBe('10120.00'); expect(row('CTA').members[eu]).toBe('200.00');
    expect(c.statements).toMatchObject({ revenue: '20000.00', expenses: '4200.00', netIncome: '15800.00' });
  });
  it('applies manual adjustments, mapping and proportional method', async () => {
    await api('post', `con/groups/${grp}/adjustments`, { date: '2026-03-31', description: 'Write off difference', lines: [{ code: '6900', debit: '100' }, { code: '1400', credit: '100' }] }).expect(201);
    await api('post', `con/groups/${grp}/adjustments`, { date: '2026-03-31', description: 'Unbalanced', lines: [{ code: '6900', debit: '100' }, { code: '1400', credit: '90' }] }).expect(400);
    let c = (await api('get', `con/groups/${grp}/consolidate?asOf=2026-03-31`).expect(200)).body; expect(c.rows.find((r: { code: string }) => r.code === '1400')).toMatchObject({ adjustments: '-100.00', consolidated: '0.00' }); expect(c.rows.find((r: { code: string }) => r.code === '6900').consolidated).toBe('100.00'); expect(c.totals.balanced).toBe(true);
    expect((await api('get', `con/groups/${grp}/consolidate?asOf=2026-02-28`).expect(200)).body.rows.find((r: { code: string }) => r.code === '6900')).toBeUndefined();
    await api('post', `con/groups/${grp}/maps`, { companyId: eu, accountId: acct[eu]!['6100'], groupCode: '6200' }).expect(201); c = (await api('get', `con/groups/${grp}/consolidate?asOf=2026-03-31`).expect(200)).body; expect(c.rows.find((r: { code: string }) => r.code === '6200').members[eu]).toBe('4200.00'); expect(c.rows.find((r: { code: string }) => r.code === '6100')).toBeUndefined();
    await api('put', `con/groups/${grp}/members/${eu}`, { method: 'proportional' }).expect(200); c = (await api('get', `con/groups/${grp}/consolidate?asOf=2026-03-31`).expect(200)).body; expect(c.rows.find((r: { code: string }) => r.code === '1110').members[eu]).toBe('48400.00'); expect(c.nci).toBe('0.00'); expect(c.totals.balanced).toBe(true);
  });
  it('reports prior-period earnings, NCI and missing rates', async () => {
    await api('put', `con/groups/${grp}/members/${eu}`, { method: 'full' }).expect(200);
    const c = (await api('get', `con/groups/${grp}/consolidate?asOf=2026-03-31&from=2026-03-15`).expect(200)).body; expect(c.rows.find((r: { code: string }) => r.code === 'RE-PRIOR')).toBeTruthy(); expect(c.rows.find((r: { code: string }) => r.code === '4100')).toBeUndefined(); expect(c.totals.balanced).toBe(true);
    expect(Number(c.nci)).toBeGreaterThan(0);
    await api('put', 'locale/rates', { from: 'EUR', to: 'GBP', date: '2026-03-31', rate: '1' }).expect(200); const g2 = (await api('post', 'con/groups', { code: 'G2', name: 'GBP group', currency: 'GBP' }).expect(201)).body.id; await api('put', `con/groups/${g2}/members/${eu}`, {}).expect(200);
    await api('put', `con/groups/${g2}/members/${us}`, {}).expect(200); expect(msg(await api('get', `con/groups/${g2}/consolidate?asOf=2026-03-31`).expect(400))).toMatch(/No exchange rate USD->GBP/);
    await api('get', `con/groups/${grp}/consolidate`).expect(400); await api('delete', `con/groups/${grp}/members/${eu}`).expect(200);
  });
});
