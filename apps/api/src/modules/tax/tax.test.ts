import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { TaxProviderRegistry } from './tax-provider';
import { calculate, candidateCodes, overlaps, type CalcContext, type RateRow } from './tax-rules';

const rate = (o: Partial<RateRow> & { id: string; jurisdictionCode: string; rate: string }): RateRow => ({ jurisdictionId: o.jurisdictionCode, jurisdictionName: o.jurisdictionCode, taxType: 'sales', name: o.id, validFrom: '2020-01-01', validTo: null, categoryCodes: null, accountId: null, ...o });
const ctx = (o: Partial<CalcContext>): CalcContext => ({ date: '2026-03-01', direction: 'sale', decimals: 2, currency: 'USD', rates: [], codes: new Map([['standard', { taxable: true }], ['food', { taxable: false }]]), exemptions: [], ...o });

describe('tax rules', () => {
  it('derives jurisdiction codes from a location', () => {
    expect(candidateCodes({ state: 'FL', county: 'Miami-Dade', city: 'Miami' })).toEqual(['US', 'US-FL', 'US-FL-MIAMI-DADE', 'US-FL-MIAMI-DADE-MIAMI']);
    expect(candidateCodes({ state: 'pr' })).toEqual(['US', 'US-PR', 'US-PR-MUNICIPAL']);
    expect(candidateCodes({})).toEqual(['US']);
  });
  it('detects overlapping validity windows', () => {
    expect(overlaps({ from: '2026-01-01', to: '2026-06-30' }, { from: '2026-06-30', to: null })).toBe(true);
    expect(overlaps({ from: '2026-01-01', to: '2026-06-30' }, { from: '2026-07-01', to: null })).toBe(false);
    expect(overlaps({ from: '2026-01-01', to: null }, { from: '2020-01-01', to: '2026-01-01' })).toBe(true);
  });
  it('stacks state + county rates, rounds half-even per line and rate, and honours dates and categories', () => {
    const rates = [rate({ id: 'st', jurisdictionCode: 'US-FL', rate: '0.06', validFrom: '2026-01-01' }), rate({ id: 'co', jurisdictionCode: 'US-FL-MD', rate: '0.01' }), rate({ id: 'old', jurisdictionCode: 'US-FL', rate: '0.05', validTo: '2025-12-31' }), rate({ id: 'use', jurisdictionCode: 'US-FL', rate: '0.06', taxType: 'use' })];
    const r = calculate([{ amount: '100.00' }, { amount: '0.25' }, { amount: '50', taxCode: 'food' }], ctx({ rates }));
    expect(r.lines[0]).toMatchObject({ tax: '7.00', taxable: true }); expect(r.lines[0]!.taxes.map((t) => t.rateId)).toEqual(['st', 'co']);
    expect(r.lines[1]!.tax).toBe('0.02'); // 0.015 -> 0.02 (half-even: 0.0150 -> 0.02), 0.0025 -> 0.00
    expect(r.lines[2]).toMatchObject({ tax: '0.00', taxable: false, taxes: [] });
    expect(r).toMatchObject({ subtotal: '150.25', totalTax: '7.02', total: '157.27' });
    expect(r.byJurisdiction).toEqual([{ jurisdiction: 'US-FL', jurisdictionName: 'US-FL', taxType: 'sales', base: '100.25', tax: '6.02' }, { jurisdiction: 'US-FL-MD', jurisdictionName: 'US-FL-MD', taxType: 'sales', base: '100.25', tax: '1.00' }]);
    expect(calculate([{ amount: '100' }], ctx({ rates, date: '2025-06-01' })).totalTax).toBe('6.00'); // 5% + 1%
    expect(calculate([{ amount: '100' }], ctx({ rates, direction: 'purchase' })).lines[0]!.taxes.map((t) => t.rateId)).toEqual(['use']);
    const reduced = [rate({ id: 'rf', jurisdictionCode: 'US-X', rate: '0.02', categoryCodes: ['food'] })];
    expect(calculate([{ amount: '50', taxCode: 'food' }, { amount: '50' }], ctx({ rates: reduced })).totalTax).toBe('1.00');
  });
  it('applies exemption certificates per jurisdiction and handles credit memos', () => {
    const rates = [rate({ id: 'st', jurisdictionId: 'J1', jurisdictionCode: 'US-FL', rate: '0.06' }), rate({ id: 'co', jurisdictionId: 'J2', jurisdictionCode: 'US-FL-MD', rate: '0.01' })];
    const ex = { id: 'e', jurisdictionId: 'J1', certificateNo: 'RES-1', kind: 'resale', validFrom: '2026-01-01', validTo: null };
    const r = calculate([{ amount: '1000' }], ctx({ rates, exemptions: [ex] }));
    expect(r.totalTax).toBe('10.00'); expect(r.lines[0]!.taxes[0]).toMatchObject({ amount: '0.00', exemptCertificate: 'RES-1' });
    expect(calculate([{ amount: '1000' }], ctx({ rates, exemptions: [{ ...ex, jurisdictionId: null }] })).lines[0]!.taxable).toBe(false);
    expect(calculate([{ amount: '1000' }], ctx({ rates, exemptions: [{ ...ex, validTo: '2026-02-28' }] })).totalTax).toBe('70.00'); // expired
    expect(calculate([{ amount: '-100' }], ctx({ rates })).totalTax).toBe('-7.00');
    expect(calculate([{ amount: '10', taxCode: 'nope' }], ctx({ rates })).warnings[0]).toMatch(/unknown tax code/);
  });
});

describe('tax API', () => {
  let tctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string, party: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c }).send(body);
  const calc = async (o: object, c = c1) => (await api('post', 'tax/calculate', { date: '2026-03-01', direction: 'sale', lines: [{ amount: '100.00' }], ...o }, c).expect(201)).body;

  beforeAll(async () => {
    tctx = await createTestApp(); app = tctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    party = (await api('post', 'parties', { code: 'C-1', legalName: 'Reseller Inc', isCustomer: true }).expect(201)).body.id;
  });
  afterAll(async () => { await tctx.close(); });

  it('seeds jurisdictions and rates (idempotent) and computes US sales tax by state and county', async () => {
    expect((await api('post', 'tax/seed-standard').expect(201)).body).toMatchObject({ jurisdictions: 9, codes: 3 });
    expect((await api('post', 'tax/seed-standard').expect(201)).body).toEqual({ jurisdictions: 0, rates: 0, codes: 0 });
    const fl = await calc({ shipTo: { state: 'FL', county: 'Miami-Dade' } });
    expect(fl).toMatchObject({ provider: 'internal', totalTax: '7.00', total: '107.00', currency: 'USD' });
    expect(fl.byJurisdiction.map((j: { jurisdiction: string }) => j.jurisdiction)).toEqual(['US-FL', 'US-FL-MIAMI-DADE']);
    expect((await calc({ shipTo: { state: 'FL', county: 'Broward' } })).totalTax).toBe('6.00'); // unknown county: state only
    expect((await calc({ shipTo: { state: 'TX' }, lines: [{ amount: '19.99' }, { amount: '5.01' }] })).totalTax).toBe('1.56'); // 1.249375 -> 1.25 + 0.313125 -> 0.31
    const oregon = await calc({ shipTo: { state: 'OR' } });
    expect(oregon.totalTax).toBe('0.00'); expect(oregon.warnings[0]).toMatch(/US-OR/);
    expect((await calc({ shipTo: { state: 'FL' }, direction: 'purchase' })).lines[0].taxes[0]).toMatchObject({ taxType: 'use', amount: '6.00' });
  });

  it('computes the Puerto Rico IVU (state 10.5% + municipal 1%) and links the IVU payable account', async () => {
    const r = await calc({ shipTo: { state: 'PR', city: 'San Juan' }, lines: [{ amount: '200.00' }, { amount: '80.00', taxCode: 'food' }, { amount: '20', taxCode: 'exempt' }] });
    expect(r.lines[0].taxes.map((t: { name: string; amount: string }) => [t.name, t.amount])).toEqual([['IVU estatal', '21.00'], ['IVU municipal', '2.00']]);
    expect(r).toMatchObject({ totalTax: '23.00', subtotal: '300.00', total: '323.00' });
    const ivuAccount = (await api('get', 'gl/accounts').expect(200)).body.find((a: { code: string }) => a.code === '2310').id;
    expect(r.lines[0].taxes[0].accountId).toBe(ivuAccount);
  });

  it('validates rate maintenance: no overlaps, history preserved, effective dating', async () => {
    const tx = (await api('get', 'tax/jurisdictions').expect(200)).body.find((j: { code: string }) => j.code === 'US-TX').id;
    const dup = { jurisdictionId: tx, taxType: 'sales', name: 'Dup', rate: '0.07', validFrom: '2026-06-01' };
    await api('post', 'tax/rates', dup).expect(409);
    const cur = (await api('get', `tax/rates?jurisdictionId=${tx}`).expect(200)).body.find((r: { taxType: string }) => r.taxType === 'sales');
    await api('patch', `tax/rates/${cur.id}`, { validTo: '2026-05-31' }).expect(200);
    await api('post', 'tax/rates', { ...dup, name: 'Texas 7%' }).expect(201);
    expect((await calc({ shipTo: { state: 'TX' }, date: '2026-05-31' })).totalTax).toBe('6.25');
    expect((await calc({ shipTo: { state: 'TX' }, date: '2026-06-01' })).totalTax).toBe('7.00');
    await api('post', 'tax/rates', { ...dup, validFrom: '2026-07-01', validTo: '2026-01-01' }).expect(400);
    await api('post', 'tax/rates', { ...dup, validFrom: '2030-01-01', rate: '1.5' }).expect(400);
    await api('post', 'tax/rates', { ...dup, validFrom: '2030-01-01', liabilityAccountId: (await api('get', 'gl/accounts').expect(200)).body.find((a: { type: string; is_postable: boolean }) => a.type === 'asset' && a.is_postable).id }).expect(400);
    expect((await api('get', 'tax/rates?activeOn=2026-03-01').expect(200)).body.every((r: { validFrom: string }) => r.validFrom <= '2026-03-01')).toBe(true);
  });

  it('applies exemption certificates until they are revoked or expire', async () => {
    const ex = (await api('post', 'tax/exemptions', { partyId: party, kind: 'resale', certificateNo: 'FL-RES-77', validFrom: '2026-01-01', validTo: '2026-12-31' }).expect(201)).body;
    const r = await calc({ shipTo: { state: 'FL', county: 'Miami-Dade' }, partyId: party });
    expect(r).toMatchObject({ totalTax: '0.00' }); expect(r.lines[0]).toMatchObject({ taxable: false }); expect(r.lines[0].taxes[0].exemptCertificate).toBe('FL-RES-77');
    expect((await calc({ shipTo: { state: 'FL' }, partyId: party, date: '2027-02-01' })).totalTax).toBe('6.00');
    expect((await api('get', `tax/exemptions?partyId=${party}`).expect(200)).body).toHaveLength(1);
    await api('delete', `tax/exemptions/${ex.id}`).expect(200);
    await api('delete', `tax/exemptions/${ex.id}`).expect(404);
    expect((await calc({ shipTo: { state: 'FL' }, partyId: party })).totalTax).toBe('6.00');
    await api('post', 'tax/exemptions', { partyId: '01a27a38-e8b8-74d1-8b83-8394ae5350b1', kind: 'resale', certificateNo: 'X', validFrom: '2026-01-01' }).expect(400);
  });

  it('is isolated per company', async () => {
    const r = await calc({ shipTo: { state: 'FL' } }, c2);
    expect(r.totalTax).toBe('0.00'); expect(r.warnings.join()).toMatch(/No tax jurisdictions/);
    expect((await api('get', 'tax/jurisdictions', undefined, c2).expect(200)).body).toEqual([]);
    await api('post', 'tax/exemptions', { partyId: party, kind: 'resale', certificateNo: 'Z', validFrom: '2026-01-01' }, c2).expect(400);
  });

  it('supports an optional external provider with fallback to the internal engine', async () => {
    const reg = tctx.app.get(TaxProviderRegistry);
    let fail = false;
    reg.register({ id: 'fake-avalara', async calculate(_c, req) { if (fail) throw new Error('timeout'); return { date: req.date, currency: 'USD', direction: req.direction, lines: [], byJurisdiction: [], subtotal: '100.00', totalTax: '9.99', total: '109.99', warnings: [] }; } });
    await api('put', 'tax/settings', { provider: 'nope' }).expect(400);
    expect((await api('put', 'tax/settings', { provider: 'fake-avalara' }).expect(200)).body).toMatchObject({ provider: 'fake-avalara', availableProviders: ['internal', 'fake-avalara'] });
    expect(await calc({ shipTo: { state: 'FL' } })).toMatchObject({ provider: 'fake-avalara', totalTax: '9.99' });
    fail = true;
    expect(await calc({ shipTo: { state: 'FL' } })).toMatchObject({ provider: 'internal', fallbackFrom: 'fake-avalara', totalTax: '6.00' });
    await api('put', 'tax/settings', { provider: 'fake-avalara', fallbackToInternal: false }).expect(200);
    await api('post', 'tax/calculate', { date: '2026-03-01', direction: 'sale', shipTo: { state: 'FL' }, lines: [{ amount: '1' }] }).expect(409);
    await api('put', 'tax/settings', { provider: 'internal' }).expect(200);
    expect((await calc({ shipTo: { state: 'FL' } })).provider).toBe('internal');
  });
});
