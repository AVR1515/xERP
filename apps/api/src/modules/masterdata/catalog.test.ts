import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { convertQty, validateBarcode, type UomNode } from './catalog-rules';

describe('catalog rules', () => {
  it('validates barcode check digits', () => {
    expect(validateBarcode('4006381333931', 'ean13')).toBeNull();
    expect(validateBarcode('4006381333932', 'ean13')).not.toBeNull();
    expect(validateBarcode('036000291452', 'upca')).toBeNull();
    expect(validateBarcode('036000291453', 'upca')).not.toBeNull();
    expect(validateBarcode('ABC-123', 'code128')).toBeNull();
    expect(validateBarcode('', 'code128')).not.toBeNull();
  });
  it('converts exactly within a unit family and refuses across families', () => {
    const u = new Map<string, UomNode>([
      ['ea', { id: 'ea', baseId: null, factor: '1' }], ['doz', { id: 'doz', baseId: 'ea', factor: '12' }],
      ['kg', { id: 'kg', baseId: null, factor: '1' }], ['g', { id: 'g', baseId: 'kg', factor: '0.001' }], ['case', { id: 'case', baseId: null, factor: '1' }],
    ]);
    expect(convertQty('2', 'doz', 'ea', u)).toBe('24');
    expect(convertQty('500', 'g', 'kg', u)).toBe('0.5');
    expect(convertQty('0.1', 'g', 'kg', u)).toBe('0.0001');
    expect(() => convertQty('1', 'kg', 'ea', u)).toThrow();
    expect(convertQty('3', 'case', 'ea', u, { baseUomId: 'ea', packs: new Map([['case', '24']]) })).toBe('72');
    expect(convertQty('72', 'ea', 'case', u, { baseUomId: 'ea', packs: new Map([['case', '24']]) })).toBe('3');
  });
});

describe('catalog API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string;
  const http = () => request(app.getHttpServer());
  const as = (c = c1) => ({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c });
  const post = (path: string, body: object, c = c1) => http().post(`/api/v1/catalog/${path}`).set(as(c)).send(body);
  let ea: string, doz: string, caseU: string, cat: string;

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('defines units, conversions, categories and attributes', async () => {
    ea = (await post('uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    doz = (await post('uoms', { code: 'DOZ', name: 'Dozen', baseUomId: ea, factor: '12' }).expect(201)).body.id;
    caseU = (await post('uoms', { code: 'CASE', name: 'Case', baseUomId: ea, factor: '1' }).expect(201)).body.id;
    await post('uoms', { code: 'ea', name: 'dup' }).expect(409);
    await post('uoms', { code: 'GRS', name: 'Gross', baseUomId: doz, factor: '12' }).expect(400); // no chains
    await post('uoms', { code: 'X', name: 'x', factor: '2' }).expect(400);
    expect((await http().get(`/api/v1/catalog/convert?qty=2&from=${doz}&to=${ea}`).set(as()).expect(200)).body.qty).toBe('24');
    await http().get(`/api/v1/catalog/convert?qty=2&from=${doz}&to=${ea}`).set(as(c2)).expect(404);
    const parent = (await post('categories', { code: 'FOOD', name: 'Food' }).expect(201)).body.id;
    cat = (await post('categories', { code: 'SNACK', name: 'Snacks', parentId: parent }).expect(201)).body.id;
    await post('categories', { code: 'X', name: 'x', parentId: '0190a1b2-0000-7000-8000-000000000001' }).expect(400);
    await post('attributes', { code: 'size', name: 'Size', options: ['S', 'M', 'L'] }).expect(201);
    await post('attributes', { code: 'color', name: 'Color', options: ['red', 'blue'] }).expect(201);
    await post('attributes', { code: 'bad', name: 'Bad', options: ['a', 'a'] }).expect(400);
  });

  it('creates products, variants (validated against attributes) and packaging', async () => {
    const p = (await post('products', { sku: 'TSHIRT', name: 'T-shirt', categoryId: cat, baseUomId: ea, variantAttrs: ['size', 'color'] }).expect(201)).body;
    await post('products', { sku: 'tshirt', name: 'dup', baseUomId: ea }).expect(409);
    await post('products', { sku: 'NOUOM', name: 'x', baseUomId: '0190a1b2-0000-7000-8000-000000000001' }).expect(400);
    await post(`products/${p.id}/variants`, { sku: 'TS-S-RED', attributes: { size: 'S' } }).expect(400); // missing color
    await post(`products/${p.id}/variants`, { sku: 'TS-XL-RED', attributes: { size: 'XL', color: 'red' } }).expect(400); // bad option
    await post(`products/${p.id}/variants`, { sku: 'TS-S-RED', attributes: { size: 'S', color: 'red' } }).expect(201);
    await post(`products/${p.id}/variants`, { sku: 'TS-S-RED-2', attributes: { color: 'red', size: 'S' } }).expect(409); // same combination
    await post(`products/${p.id}/variants`, { sku: 'ts-s-red', attributes: { size: 'M', color: 'red' } }).expect(409); // sku taken (case-insensitive)
    await http().patch(`/api/v1/catalog/products/${p.id}`).set(as()).send({ variantAttrs: ['size'], version: 1 }).expect(409); // frozen once variants exist
    await http().put(`/api/v1/catalog/products/${p.id}/packaging/${caseU}`).set(as()).send({ factor: '24' }).expect(200);
    expect((await http().get(`/api/v1/catalog/convert?qty=3&from=${caseU}&to=${ea}&productId=${p.id}`).set(as()).expect(200)).body.qty).toBe('72');
    expect((await http().get(`/api/v1/catalog/convert?qty=3&from=${caseU}&to=${ea}`).set(as()).expect(200)).body.qty).toBe('3'); // generic case = 1 each
    await http().put(`/api/v1/catalog/products/${p.id}/packaging/${ea}`).set(as()).send({ factor: '2' }).expect(400);
  });

  it('manages barcodes with check digits and scanner lookup', async () => {
    const p = (await post('products', { sku: 'COOKIE', name: 'Cookies', baseUomId: ea, type: 'goods' }).expect(201)).body;
    await post(`products/${p.id}/barcodes`, { code: '4006381333932', symbology: 'ean13' }).expect(400);
    await post(`products/${p.id}/barcodes`, { code: '4006381333931', symbology: 'ean13', uomId: caseU }).expect(201);
    const other = (await post('products', { sku: 'OTHER', name: 'Other', baseUomId: ea }).expect(201)).body;
    await post(`products/${other.id}/barcodes`, { code: '4006381333931', symbology: 'ean13' }).expect(409);
    expect((await http().get('/api/v1/catalog/barcodes/4006381333931').set(as()).expect(200)).body).toMatchObject({ sku: 'COOKIE', uom_id: caseU });
    await http().get('/api/v1/catalog/barcodes/4006381333931').set(as(c2)).expect(404);
    expect((await http().get('/api/v1/catalog/products?q=4006381333931').set(as()).expect(200)).body.map((x: { sku: string }) => x.sku)).toEqual(['COOKIE']);
    const full = (await http().get(`/api/v1/catalog/products/${p.id}`).set(as()).expect(200)).body;
    await http().delete(`/api/v1/catalog/products/${p.id}/barcodes/${full.barcodes[0].id}`).set(as()).expect(200);
    await http().get('/api/v1/catalog/barcodes/4006381333931').set(as()).expect(404);
  });

  it('filters, locks and soft-deletes', async () => {
    expect((await http().get('/api/v1/catalog/products?type=goods').set(as()).expect(200)).body.length).toBeGreaterThanOrEqual(3);
    expect((await http().get(`/api/v1/catalog/products?categoryId=${cat}`).set(as()).expect(200)).body).toHaveLength(1);
    const p = (await http().get('/api/v1/catalog/products?q=OTHER').set(as()).expect(200)).body[0];
    await http().patch(`/api/v1/catalog/products/${p.id}`).set(as()).send({ name: 'Other 2', version: p.version }).expect(200);
    await http().patch(`/api/v1/catalog/products/${p.id}`).set(as()).send({ name: 'stale', version: p.version }).expect(409);
    await http().delete(`/api/v1/catalog/products/${p.id}`).set(as()).expect(200);
    await http().get(`/api/v1/catalog/products/${p.id}`).set(as()).expect(404);
    await http().get(`/api/v1/catalog/products/${p.id}`).set(as(c2)).expect(404);
  });
});
