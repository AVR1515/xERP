import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { componentsOf, summarize, upgradeAvailable, validatePack } from './pack-rules';
import type { CountryPack } from './pack-types';
import { PR_PACK } from './pr.pack';
import { form940, taxReturn } from './return-rules';
import { PacksService } from './packs.service';
import { US_PACK } from './us.pack';

const base: CountryPack = { code: 'XX', name: 'Test', country: 'XX', currency: 'USD', languages: ['en'], version: '1.0.0', description: 't' };

describe('Country pack rules', () => {
  it('accepts the shipped packs', () => { expect(validatePack(US_PACK)).toEqual([]); expect(validatePack(PR_PACK)).toEqual([]); expect(componentsOf(US_PACK)).toEqual(['coa', 'tax', 'payroll', 'reports', 'payments', 'documents', 'settings']); expect(summarize(PR_PACK)).toMatchObject({ jurisdictions: 2, rates: 2, reports: 6 }); });
  it('rejects dangling references, duplicates and bad values', () => {
    const e = validatePack({ ...base, code: 'usa', version: '1', currency: 'dollars', languages: [],
      coa: { accounts: [['1000', 'A', 'asset', null, true], ['1000', 'B', 'asset', null, true], ['1100', 'C', 'bogus' as 'asset', '9999', true]] },
      tax: { jurisdictions: [{ code: 'J1', name: 'J', level: 'state' }], codes: [], rates: [{ jurisdiction: 'J2', rate: '1.5', name: 'r', types: ['sales'] }, { jurisdiction: 'J1', rate: '0.05', name: 's', types: [] }], liabilityAccounts: { sales: '2300' } },
      reports: [{ code: 'r', name: 'R', implemented: true }, { code: 'r', name: 'R2', implemented: false }] }).join('\n');
    for (const m of ['must look like', 'MAJOR.MINOR.PATCH', 'ISO 4217', 'at least one language', 'duplicate 1000', 'unknown type bogus', 'unknown parent 9999', 'unknown jurisdiction J2', 'between 0 and 1', 'no tax type', 'liability account 2300', 'names no handler', 'duplicate r']) expect(e).toContain(m);
  });
  it('builds a tax return netting credit notes and separating exempt sales', () => {
    const r = taxReturn([
      { jurisdiction: 'US-FL', jurisdictionName: 'Florida', taxType: 'sales', name: 'FL', rate: '0.06', kind: 'invoice', base: '1000.00', amount: '60.00', exempt: false },
      { jurisdiction: 'US-FL', jurisdictionName: 'Florida', taxType: 'sales', name: 'FL', rate: '0.06', kind: 'credit_note', base: '100.00', amount: '6.00', exempt: false },
      { jurisdiction: 'US-FL', jurisdictionName: 'Florida', taxType: 'sales', name: 'FL', rate: '0.06', kind: 'invoice', base: '500.00', amount: '0.00', exempt: true }],
      [{ kind: 'invoice', subtotal: '1000.00' }, { kind: 'credit_note', subtotal: '100.00' }, { kind: 'invoice', subtotal: '500.00' }], [{ jurisdiction: 'US-FL', name: 'FL use', rate: '0.06', base: '200.00', amount: '12.00' }], '30.00');
    expect(r.lines).toEqual([{ jurisdiction: 'US-FL', jurisdictionName: 'Florida', taxType: 'sales', name: 'FL', rate: '0.06', taxableSales: '900.00', taxCollected: '54.00' }]);
    expect(r.totals).toEqual({ grossSales: '1400.00', exemptSales: '500.00', taxCollected: '54.00', useTaxAccrued: '12.00', taxPayable: '66.00', supplierTaxPaid: '30.00' });
  });
  it('caps FUTA wages per employee and ignores Puerto Rico', () => {
    const l = (employeeId: string, region: string, w: string, futa: string, payDate: string) => ({ employeeId, region, ficaWages: w, gross: w, futa, payDate });
    const r = form940([l('a', 'US', '5000', '30.00', '2026-02-15'), l('a', 'US', '5000', '12.00', '2026-05-15'), l('b', 'US', '3000', '18.00', '2026-02-15'), l('c', 'PR', '9000', '0', '2026-02-15')], '7000', 2026);
    expect(r).toMatchObject({ employees: 2, totalPayments: '13000.00', futaTaxableWages: '10000.00', paymentsOverWageBase: '3000.00', futaTax: '60.00' }); expect(r.quarterlyLiability.map((q) => q.liability)).toEqual(['48.00', '12.00', '0.00', '0.00']);
  });
  it('compares versions', () => { expect(upgradeAvailable('0.1.0', '0.2.0')).toBe(true); expect(upgradeAvailable('1.0.0', '0.9.9')).toBe(false); expect(upgradeAvailable('1.2.3', '1.2.3')).toBe(false); });
  it('fails fast on an invalid or duplicated pack', () => {
    expect(() => new PacksService(null as never, null as never, [{ ...base, version: 'x' }])).toThrow(/Invalid country pack XX/);
    expect(() => new PacksService(null as never, null as never, [base, base])).toThrow(/Duplicate country pack XX/);
  });
});

describe('Country pack API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, us: string, pr: string, eu: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object, co = us) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': co }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join(' ');
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app; admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken; const h = { Authorization: `Bearer ${admin}` };
    us = (await http().post('/api/v1/org/companies').set(h).send({ code: 'USCO', name: 'US Co' }).expect(201)).body.id; pr = (await http().post('/api/v1/org/companies').set(h).send({ code: 'PRCO', name: 'PR Co' }).expect(201)).body.id; eu = (await http().post('/api/v1/org/companies').set(h).send({ code: 'EUCO', name: 'EU Co', baseCurrency: 'EUR' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('lists the catalogue and a pack in detail', async () => {
    const c = (await api('get', 'cp/packs').expect(200)).body; expect(c.map((p: { code: string }) => p.code)).toEqual(['US', 'PR']); expect(c[0]).toMatchObject({ installed: false, upgradeAvailable: false, version: '0.2.0' });
    const d = (await api('get', 'cp/packs/pr').expect(200)).body; expect(d).toMatchObject({ code: 'PR', payrollRegion: 'PR', accountCount: expect.any(Number) }); expect(d.tax.rates.map((r: { name: string }) => r.name)).toEqual(['IVU estatal', 'IVU municipal']); await api('get', 'cp/packs/ZZ').expect(404);
  });
  it('installs the US pack: chart, taxes, payroll, catalogues and settings', async () => {
    await api('post', 'cp/packs/US/install', { components: ['bogus'] }).expect(400);
    const r0 = await api('post', 'cp/packs/US/install', {}); if (r0.status !== 201) throw new Error(JSON.stringify(r0.body)); const r = r0.body; expect(r.components).toHaveLength(7); expect(r.result.coa.added).toBeGreaterThan(30); expect(r.result.coa.bookCreated).toBe(true); expect(r.result).toMatchObject({ tax: { jurisdictions: 7, codes: 3, rates: 12 }, reports: { added: 6 }, payments: { added: 1 }, documents: { added: 3 } }); expect(r.warnings).toEqual([]);
    expect((await api('get', 'gl/accounts').expect(200)).body.map((a: { code: string }) => a.code)).toContain('2300'); expect((await api('get', 'gl/books').expect(200)).body).toHaveLength(1);
    const rates = (await api('get', 'tax/rates').expect(200)).body; expect(rates).toHaveLength(12); expect(rates.every((x: { accountId: string | null }) => x.accountId)).toBe(true);
    const s = (await api('get', 'cp/settings').expect(200)).body; expect(s).toMatchObject({ taxIdLabel: 'EIN', dateFormat: 'MM/DD/YYYY', defaultLanguage: 'en' });
    const reports = (await api('get', 'cp/items?kind=report').expect(200)).body; expect(reports).toHaveLength(6); expect(reports.find((x: { code: string }) => x.code === 'us.financial-statements').data).toMatchObject({ implemented: true, handler: 'finreports' }); expect(reports.every((x: { data: { implemented: boolean; endpoint: string | null } }) => x.data.implemented && (x.data.endpoint || true))).toBe(true); expect(reports.find((x: { code: string }) => x.code === 'us.form-940').data).toMatchObject({ handler: 'cp.form-940', endpoint: '/api/v1/cp/reports/form-940', params: ['year'] });
    const inst = (await api('get', 'cp/installs').expect(200)).body; expect(inst).toHaveLength(1); expect(Object.keys(inst[0].components).sort()).toEqual(['coa', 'documents', 'payments', 'payroll', 'reports', 'settings', 'tax']);
    expect((await api('get', 'cp/packs').expect(200)).body[0]).toMatchObject({ installed: true, installedVersion: '0.2.0', upgradeAvailable: false });
  });
  it('is idempotent and keeps existing customisations', async () => {
    await api('post', 'gl/accounts', { code: '9999', name: 'Custom', type: 'expense' });
    const again = (await api('post', 'cp/packs/US/install', {}).expect(201)).body; expect(again.result).toMatchObject({ coa: { added: 0, bookCreated: false }, tax: { jurisdictions: 0, codes: 0, rates: 0 }, payroll: { created: 0 }, reports: { added: 0 }, settings: { added: 0 } });
    expect((await api('get', 'cp/items').expect(200)).body.filter((x: { kind: string }) => x.kind === 'report')).toHaveLength(6);
    expect((await api('get', 'gl/accounts').expect(200)).body.map((a: { code: string }) => a.code)).toContain('9999');
  });
  it('installs components separately and warns when the chart is missing', async () => {
    const t = (await api('post', 'cp/packs/PR/install', { components: ['tax'] }, pr).expect(201)).body; expect(t.components).toEqual(['tax']); expect(t.result.tax).toMatchObject({ jurisdictions: 2, rates: 4 }); expect(t.warnings[0]).toMatch(/GL account 2310/);
    await api('post', 'cp/packs/PR/install', { components: ['coa'] }, pr).expect(201); const p = (await api('post', 'cp/packs/PR/install', { components: ['payroll', 'settings'], taxYear: 2027 }, pr).expect(201)).body; expect(p.result.payroll).toEqual({ taxYear: 2027, created: 1 });
    expect((await api('get', 'cp/settings', undefined, pr).expect(200)).body).toMatchObject({ taxIdLabel: 'Registro de Comerciante', defaultLanguage: 'es' }); expect((await api('get', 'cp/settings').expect(200)).body.taxIdLabel).toBe('EIN');
    expect(Object.keys((await api('get', 'cp/installs', undefined, pr).expect(200)).body[0].components).sort()).toEqual(['coa', 'payroll', 'settings', 'tax']);
  });
  it('runs the sales-tax and IVU returns and Form 940 from the books', async () => {
    await api('post', 'gl/accounts/seed-standard', undefined, us); const accts: Record<string, string> = {}; for (const a of (await api('get', 'gl/accounts').expect(200)).body) accts[a.code] = a.id;
    for (const p of (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('put', 'ar/settings', { controlAccountId: accts['1200'] }).expect(200); const cust = (await api('post', 'parties', { code: 'C1', legalName: 'Customer', isCustomer: true }).expect(201)).body.id;
    const issue = async (shipTo: object, amount: string, kind = 'invoice') => { const d = (await api('post', 'ar/documents', { customerId: cust, kind, docDate: '2026-03-10', dueDate: '2026-04-10', taxMode: 'auto', shipTo, lines: [{ description: 'Goods', accountId: accts['4100'], quantity: '1', unitPrice: amount }] }).expect(201)).body; await api('post', `ar/documents/${d.id}/submit`).expect(201); await api('post', `ar/documents/${d.id}/post`).expect(201); return d; };
    await issue({ state: 'FL' }, '1000.00'); await issue({ state: 'FL' }, '200.00', 'credit_note'); await issue({ state: 'PR' }, '500.00');
    const s = (await api('get', 'cp/reports/sales-tax-return?from=2026-03-01&to=2026-03-31').expect(200)).body; expect(s).toMatchObject({ form: 'SALES_TAX', region: 'US' }); expect(s.lines).toHaveLength(1); expect(s.lines[0]).toMatchObject({ jurisdiction: 'US-FL', taxableSales: '800.00', taxCollected: '48.00' }); expect(s.totals).toMatchObject({ grossSales: '800.00', taxCollected: '48.00', taxPayable: '48.00' });
    const i = (await api('get', 'cp/reports/ivu-return?from=2026-03-01&to=2026-03-31').expect(200)).body; expect(i).toMatchObject({ form: 'IVU', region: 'PR' }); expect(i.totals).toMatchObject({ grossSales: '500.00' });
    expect((await api('get', 'cp/reports/sales-tax-return?from=2026-04-01&to=2026-04-30').expect(200)).body.totals).toMatchObject({ grossSales: '0.00', taxPayable: '0.00' });
    await api('get', 'cp/reports/sales-tax-return?from=2026-04-01&to=2026-03-01').expect(400); await api('get', 'cp/reports/sales-tax-return?from=2026-03-01&to=2026-03-31', undefined, pr).expect(200);
    const f = (await api('get', 'cp/reports/form-940?year=2026').expect(200)).body; expect(f).toMatchObject({ form: '940', employees: 0, futaTax: '0.00', futaWageBase: '7000.00' }); await api('get', 'cp/reports/form-940').expect(400);
  });
  it('refuses a pack whose currency differs from the company base currency', async () => {
    expect(msg(await api('post', 'cp/packs/US/install', {}, eu).expect(400))).toMatch(/base currency EUR differs/); expect((await api('get', 'cp/installs', undefined, eu).expect(200)).body).toEqual([]);
    await http().get('/api/v1/cp/packs').set({ 'X-Company-Id': us }).expect(401);
  });
});
