import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { borneBy, customsFees, dutyOf, landedByLine, lineValue, missingDocs, pickTariff, termFitsMode } from './trade-rules';

describe('Trade rules', () => {
  it('assigns costs by incoterm and restricts sea-only terms', () => {
    expect(borneBy('EXW', 'origin')).toBe('buyer'); expect(borneBy('FOB', 'origin')).toBe('seller'); expect(borneBy('FOB', 'freight')).toBe('buyer');
    expect(borneBy('CIF', 'insurance')).toBe('seller'); expect(borneBy('DDP', 'brokerage')).toBe('seller'); expect(borneBy('DAP', 'brokerage')).toBe('buyer');
    expect(termFitsMode('FOB', 'air')).toBe(false); expect(termFitsMode('FOB', 'sea')).toBe(true); expect(termFitsMode('FCA', 'air')).toBe(true); expect(termFitsMode('XXX', 'sea')).toBe(false);
  });
  it('picks the effective tariff, preferring origin-specific entries', () => {
    const t = [{ htsCode: '8712.00', originCountry: null, dutyRate: '0.055', validFrom: '2020-01-01', validTo: null }, { htsCode: '8712.00', originCountry: 'CN', dutyRate: '0.255', validFrom: '2024-01-01', validTo: null }, { htsCode: '8712.00', originCountry: 'MX', dutyRate: '0', validFrom: '2020-01-01', validTo: '2021-01-01' }];
    expect(pickTariff(t, '8712.00', 'CN', '2026-01-01')?.dutyRate).toBe('0.255'); expect(pickTariff(t, '8712.00', 'VN', '2026-01-01')?.dutyRate).toBe('0.055'); expect(pickTariff(t, '8712.00', 'MX', '2026-01-01')?.dutyRate).toBe('0.055'); expect(pickTariff(t, '9999.00', 'CN', '2026-01-01')).toBeUndefined();
  });
  it('computes values, duty and customs fees exactly', () => {
    expect(lineValue('3', '10.005', '1.1')).toBe('33.02'); expect(dutyOf('1000.00', '0.025')).toBe('25.00');
    expect(customsFees('1000.00', 'sea')).toEqual({ mpf: '31.67', hmf: '1.25' }); expect(customsFees('1000000.00', 'air')).toEqual({ mpf: '614.35', hmf: '0.00' }); expect(customsFees('50000.00', 'sea').mpf).toBe('173.20');
  });
  it('allocates landed cost by value and checks documents', () => {
    const r = landedByLine([{ id: 'a', value: '600.00', qty: '10' }, { id: 'b', value: '400.00', qty: '4' }], '100.00');
    expect(r).toEqual([{ id: 'a', allocated: '60.00', landedValue: '660.00', unitLanded: '66.0000' }, { id: 'b', allocated: '40.00', landedValue: '440.00', unitLanded: '110.0000' }]);
    expect(missingDocs([{ docType: 'commercial_invoice', received: true }, { docType: 'packing_list', received: false }])).toEqual(['packing_list', 'transport_document']);
  });
});

describe('Trade API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, c1: string, c2: string, bike: string, helmet: string, loc: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const msg = (r: { body: { error: { message: string } } }) => r.body.error.message;
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'X1', name: 'Trade One' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'X2', name: 'Trade Two' }).expect(201)).body.id;
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    bike = (await api('post', 'catalog/products', { sku: 'BIKE', name: 'Bike', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    helmet = (await api('post', 'catalog/products', { sku: 'HELM', name: 'Helmet', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    const wh = (await api('post', 'inv/warehouses', { code: 'MAIN', name: 'Main' }).expect(201)).body.id;
    loc = (await api('get', `inv/locations?warehouseId=${wh}`).expect(200)).body[0].id;
  });
  afterAll(async () => { await ctx.close(); });
  const lines = () => [{ productId: bike, htsCode: '8712.00.15', qty: '10', unitValue: '60' }, { productId: helmet, htsCode: '6506.10', qty: '20', unitValue: '20' }];
  let imp: { id: string };

  it('lists incoterms and maintains the tariff schedule', async () => {
    expect((await api('get', 'trade/incoterms').expect(200)).body.find((t: { code: string }) => t.code === 'CIF')).toMatchObject({ seaOnly: true, sellerBears: ['origin', 'freight', 'insurance'] });
    await api('post', 'trade/tariffs', { htsCode: '8712.00.15', description: 'Bicycles', dutyPercent: '5.5', validFrom: '2020-01-01' }).expect(201);
    await api('post', 'trade/tariffs', { htsCode: '8712.00.15', description: 'Bicycles CN', originCountry: 'cn', dutyPercent: '25', validFrom: '2024-01-01' }).expect(201);
    await api('post', 'trade/tariffs', { htsCode: 'bad', description: 'x', dutyPercent: '1', validFrom: '2020-01-01' }).expect(400);
    expect((await api('get', 'trade/tariffs').expect(200)).body).toHaveLength(2);
    expect((await api('get', 'trade/tariffs', undefined, admin, c2).expect(200)).body).toEqual([]);
  });
  it('validates import files', async () => {
    const base = { incoterm: 'FOB', originCountry: 'CN', lines: lines() };
    expect(msg(await api('post', 'trade/imports', { ...base, mode: 'air' }).expect(400))).toMatch(/only for sea/);
    expect(msg(await api('post', 'trade/imports', { ...base, incoterm: 'ZZZ' }).expect(400))).toMatch(/Unknown incoterm/);
    await api('post', 'trade/imports', { ...base, originCountry: 'US' }).expect(400);
    await api('post', 'trade/imports', { ...base, currency: 'EUR', fxRate: '1.1', lines: [{ productId: '019a0000-0000-7000-8000-000000000000', htsCode: '8712.00', qty: '1', unitValue: '1' }] }).expect(400);
  });
  it('files, clears and lands an import with duty, fees and buyer-borne freight', async () => {
    imp = (await api('post', 'trade/imports', { incoterm: 'FOB', mode: 'sea', originCountry: 'CN', port: 'San Juan', lines: lines() }).expect(201)).body;
    expect(imp).toMatchObject({ status: 'draft', landed: { goodsValue: '1000.00' } });
    const c = (await api('post', `trade/imports/${imp.id}/costs`, { kind: 'freight', description: 'Ocean freight', amount: '200' }).expect(201)).body;
    await api('post', `trade/imports/${imp.id}/costs`, { kind: 'origin', description: 'Export clearance', amount: '50' }).expect(201); // seller pays under FOB: informational
    expect(c.costs[0]).toMatchObject({ borne_by: 'buyer' });
    expect(msg(await api('post', `trade/imports/${imp.id}/file`, {}).expect(400))).toMatch(/No tariff for HTS 6506.10/);
    await api('post', 'trade/tariffs', { htsCode: '6506.10', description: 'Helmets', dutyPercent: '0', validFrom: '2020-01-01' }).expect(201);
    await api('post', `trade/imports/${imp.id}/clear`).expect(409); // not filed
    const filed = (await api('post', `trade/imports/${imp.id}/file`, { entryNo: 'ENT-1' }).expect(201)).body;
    expect(filed.status).toBe('filed'); expect(filed.lines.map((l: { duty: string }) => l.duty).sort()).toEqual(['0.00', '150.00']); // bikes 600 × 25% (China rate); helmets 0%
    expect(filed.landed).toMatchObject({ duty: '150.00', mpf: '31.67', hmf: '1.25', buyerCosts: '200.00', sellerCosts: '50.00', totalLanded: '1382.92' });
    expect(msg(await api('post', `trade/imports/${imp.id}/clear`).expect(409))).toMatch(/Missing documents/);
    for (const d of ['commercial_invoice', 'packing_list', 'transport_document']) await api('put', `trade/imports/${imp.id}/documents`, { docType: d, reference: `${d}-1`, received: true }).expect(200);
    expect((await api('post', `trade/imports/${imp.id}/clear`).expect(201)).body.status).toBe('cleared');
    const a = (await api('post', 'inv/moves', { movementType: 'RECEIPT', date: '2026-05-01', lines: [{ productId: bike, locationId: loc, qty: '10', unitCost: '60' }] }).expect(201)).body.moveIds[0];
    const b = (await api('post', 'inv/moves', { movementType: 'RECEIPT', date: '2026-05-01', lines: [{ productId: helmet, locationId: loc, qty: '20', unitCost: '20' }] }).expect(201)).body.moveIds[0];
    const landed = (await api('post', `trade/imports/${imp.id}/land`, { moveIds: [a, b], date: '2026-05-02' }).expect(201)).body;
    expect(landed.status).toBe('landed'); expect(landed.landedCostId).toBeTruthy();
    const lc = (await api('get', `inv/landed-costs/${landed.landedCostId}`).expect(200)).body;
    expect(Number(lc.total)).toBeCloseTo(382.92, 2); // duty 150 + MPF 31.67 + HMF 1.25 + freight 200
    await api('post', `trade/imports/${imp.id}/land`, { moveIds: [a, b] }).expect(409);
    await api('post', `trade/imports/${imp.id}/costs`, { kind: 'other', description: 'late', amount: '1' }).expect(409);
    await api('get', `trade/imports/${imp.id}`, undefined, admin, c2).expect(404);
  });
  it('DDP leaves duty with the seller, and drafts can be cancelled', async () => {
    const d = (await api('post', 'trade/imports', { incoterm: 'DDP', mode: 'air', originCountry: 'VN', lines: [{ productId: helmet, htsCode: '6506.10', qty: '5', unitValue: '10' }] }).expect(201)).body;
    await api('post', `trade/imports/${d.id}/costs`, { kind: 'brokerage', description: 'Broker', amount: '40' }).expect(201);
    const f = (await api('post', `trade/imports/${d.id}/file`, {}).expect(201)).body;
    expect(f.landed).toMatchObject({ buyerCosts: '0.00', sellerCosts: '40.00', totalLanded: '50.00' });
    expect((await api('post', `trade/imports/${d.id}/cancel`).expect(201)).body.status).toBe('cancelled');
    await api('post', `trade/imports/${d.id}/cancel`).expect(409);
    expect((await api('get', 'trade/imports?status=landed').expect(200)).body).toHaveLength(1);
    await http().get('/api/v1/trade/imports').set({ 'X-Company-Id': c1 }).expect(401);
  });
});
