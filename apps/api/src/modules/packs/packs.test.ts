import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { componentsOf, summarize, upgradeAvailable, validatePack } from './pack-rules';
import type { CountryPack } from './pack-types';
import { PR_PACK } from './pr.pack';
import { PacksService } from './packs.service';
import { US_PACK } from './us.pack';

const base: CountryPack = { code: 'XX', name: 'Test', country: 'XX', currency: 'USD', languages: ['en'], version: '1.0.0', description: 't' };

describe('Country pack rules', () => {
  it('accepts the shipped packs', () => { expect(validatePack(US_PACK)).toEqual([]); expect(validatePack(PR_PACK)).toEqual([]); expect(componentsOf(US_PACK)).toEqual(['coa', 'tax', 'payroll', 'reports', 'payments', 'documents', 'settings']); expect(summarize(PR_PACK)).toMatchObject({ jurisdictions: 2, rates: 2 }); });
  it('rejects dangling references, duplicates and bad values', () => {
    const e = validatePack({ ...base, code: 'usa', version: '1', currency: 'dollars', languages: [],
      coa: { accounts: [['1000', 'A', 'asset', null, true], ['1000', 'B', 'asset', null, true], ['1100', 'C', 'bogus' as 'asset', '9999', true]] },
      tax: { jurisdictions: [{ code: 'J1', name: 'J', level: 'state' }], codes: [], rates: [{ jurisdiction: 'J2', rate: '1.5', name: 'r', types: ['sales'] }, { jurisdiction: 'J1', rate: '0.05', name: 's', types: [] }], liabilityAccounts: { sales: '2300' } },
      reports: [{ code: 'r', name: 'R', implemented: true }, { code: 'r', name: 'R2', implemented: false }] }).join('\n');
    for (const m of ['must look like', 'MAJOR.MINOR.PATCH', 'ISO 4217', 'at least one language', 'duplicate 1000', 'unknown type bogus', 'unknown parent 9999', 'unknown jurisdiction J2', 'between 0 and 1', 'no tax type', 'liability account 2300', 'names no handler', 'duplicate r']) expect(e).toContain(m);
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
  const api = (m: 'get' | 'post', path: string, body?: object, co = us) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': co }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join(' ');
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app; admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken; const h = { Authorization: `Bearer ${admin}` };
    us = (await http().post('/api/v1/org/companies').set(h).send({ code: 'USCO', name: 'US Co' }).expect(201)).body.id; pr = (await http().post('/api/v1/org/companies').set(h).send({ code: 'PRCO', name: 'PR Co' }).expect(201)).body.id; eu = (await http().post('/api/v1/org/companies').set(h).send({ code: 'EUCO', name: 'EU Co', baseCurrency: 'EUR' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('lists the catalogue and a pack in detail', async () => {
    const c = (await api('get', 'cp/packs').expect(200)).body; expect(c.map((p: { code: string }) => p.code)).toEqual(['US', 'PR']); expect(c[0]).toMatchObject({ installed: false, upgradeAvailable: false, version: '0.1.0' });
    const d = (await api('get', 'cp/packs/pr').expect(200)).body; expect(d).toMatchObject({ code: 'PR', payrollRegion: 'PR', accountCount: expect.any(Number) }); expect(d.tax.rates.map((r: { name: string }) => r.name)).toEqual(['IVU estatal', 'IVU municipal']); await api('get', 'cp/packs/ZZ').expect(404);
  });
  it('installs the US pack: chart, taxes, payroll, catalogues and settings', async () => {
    await api('post', 'cp/packs/US/install', { components: ['bogus'] }).expect(400);
    const r0 = await api('post', 'cp/packs/US/install', {}); if (r0.status !== 201) throw new Error(JSON.stringify(r0.body)); const r = r0.body; expect(r.components).toHaveLength(7); expect(r.result.coa.added).toBeGreaterThan(30); expect(r.result.coa.bookCreated).toBe(true); expect(r.result).toMatchObject({ tax: { jurisdictions: 7, codes: 3, rates: 12 }, reports: { added: 6 }, payments: { added: 1 }, documents: { added: 3 } }); expect(r.warnings).toEqual([]);
    expect((await api('get', 'gl/accounts').expect(200)).body.map((a: { code: string }) => a.code)).toContain('2300'); expect((await api('get', 'gl/books').expect(200)).body).toHaveLength(1);
    const rates = (await api('get', 'tax/rates').expect(200)).body; expect(rates).toHaveLength(12); expect(rates.every((x: { accountId: string | null }) => x.accountId)).toBe(true);
    const s = (await api('get', 'cp/settings').expect(200)).body; expect(s).toMatchObject({ taxIdLabel: 'EIN', dateFormat: 'MM/DD/YYYY', defaultLanguage: 'en' });
    const reports = (await api('get', 'cp/items?kind=report').expect(200)).body; expect(reports).toHaveLength(6); expect(reports.find((x: { code: string }) => x.code === 'us.financial-statements').data).toMatchObject({ implemented: true, handler: 'finreports' }); expect(reports.find((x: { code: string }) => x.code === 'us.w2').data.implemented).toBe(false);
    const inst = (await api('get', 'cp/installs').expect(200)).body; expect(inst).toHaveLength(1); expect(Object.keys(inst[0].components).sort()).toEqual(['coa', 'documents', 'payments', 'payroll', 'reports', 'settings', 'tax']);
    expect((await api('get', 'cp/packs').expect(200)).body[0]).toMatchObject({ installed: true, installedVersion: '0.1.0', upgradeAvailable: false });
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
  it('refuses a pack whose currency differs from the company base currency', async () => {
    expect(msg(await api('post', 'cp/packs/US/install', {}, eu).expect(400))).toMatch(/base currency EUR differs/); expect((await api('get', 'cp/installs', undefined, eu).expect(200)).body).toEqual([]);
    await http().get('/api/v1/cp/packs').set({ 'X-Company-Id': us }).expect(401);
  });
});
