import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { pickPrice, termDates } from './terms-rules';

describe('payment term dates', () => {
  const net30 = { dueDays: 30, endOfMonth: false, discountPercent: '0', discountDays: 0 };
  it('computes due and discount dates', () => {
    expect(termDates('2026-01-31', net30).dueDate).toBe('2026-03-02');
    expect(termDates('2026-02-10', { ...net30, endOfMonth: true }).dueDate).toBe('2026-03-30'); // EOM Feb 28 + 30
    expect(termDates('2028-02-10', { ...net30, dueDays: 0, endOfMonth: true }).dueDate).toBe('2028-02-29'); // leap year
    const t = termDates('2026-05-01', { dueDays: 30, endOfMonth: false, discountPercent: '2.0000', discountDays: 10 });
    expect(t).toEqual({ dueDate: '2026-05-31', discountDate: '2026-05-11', discountPercent: '2' });
  });
});

describe('price picking', () => {
  const t = (id: string, o: object) => ({ id, variantId: null, uomId: 'ea', minQty: '1', price: '10', ...o });
  const ratio = (from: string) => (from === 'doz' ? '12' : null);
  it('prefers variant rows, then the highest reached quantity tier', () => {
    const items = [t('base', {}), t('t10', { minQty: '10', price: '9' }), t('t100', { minQty: '100', price: '8' }), t('v', { variantId: 'red', price: '12' })];
    expect(pickPrice(items, { qty: '5', uomId: 'ea', ratio })).toMatchObject({ itemId: 'base', price: '10' });
    expect(pickPrice(items, { qty: '10', uomId: 'ea', ratio })).toMatchObject({ itemId: 't10', price: '9' });
    expect(pickPrice(items, { qty: '500', uomId: 'ea', ratio })).toMatchObject({ itemId: 't100', price: '8' });
    expect(pickPrice(items, { qty: '5', variantId: 'red', uomId: 'ea', ratio })).toMatchObject({ itemId: 'v', price: '12' });
    expect(pickPrice(items, { qty: '5', variantId: 'blue', uomId: 'ea', ratio })).toMatchObject({ itemId: 'base' });
    expect(pickPrice([t('x', { minQty: '50' })], { qty: '5', uomId: 'ea', ratio })).toBeNull();
  });
  it('scales prices across units with exact ratios', () => {
    expect(pickPrice([t('dz', { uomId: 'doz', price: '120' })], { qty: '12', uomId: 'ea', ratio })).toMatchObject({ price: '10' });
    expect(pickPrice([t('dz', { uomId: 'doz', price: '120' })], { qty: '1', uomId: 'ea', ratio })).toBeNull(); // below one dozen
    expect(pickPrice([t('dz', { uomId: 'doz', price: '100' })], { qty: '12', uomId: 'ea', ratio })).toMatchObject({ price: '8.333333' });
    expect(pickPrice([t('dz', { uomId: 'doz', minQty: '2', price: '120' })], { qty: '12', uomId: 'ea', ratio })).toBeNull(); // needs 2 dozen (24)
    expect(pickPrice([t('kg', { uomId: 'kg' })], { qty: '1', uomId: 'ea', ratio })).toBeNull(); // not convertible
  });
});

describe('commercial terms API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string, ea: string, doz: string, prod: string, listId: string;
  const http = () => request(app.getHttpServer());
  const as = (c = c1) => ({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c });
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set(as(c)).send(body);

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' })).body.id;
    doz = (await api('post', 'catalog/uoms', { code: 'DOZ', name: 'Dozen', baseUomId: ea, factor: '12' })).body.id;
    prod = (await api('post', 'catalog/products', { sku: 'WIDGET', name: 'Widget', baseUomId: ea })).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('manages payment terms, methods and delivery terms', async () => {
    const t = (await api('post', 'commercial/payment-terms', { code: '2/10N30', name: '2% 10, net 30', dueDays: 30, discountPercent: '2', discountDays: 10 }).expect(201)).body;
    await api('post', 'commercial/payment-terms', { code: '2/10N30', name: 'dup', dueDays: 30 }).expect(409);
    await api('post', 'commercial/payment-terms', { code: 'BAD', name: 'bad', dueDays: 5, discountPercent: '2', discountDays: 10 }).expect(400);
    expect((await api('get', `commercial/payment-terms/${t.id}/dates?date=2026-05-01`).expect(200)).body).toMatchObject({ dueDate: '2026-05-31', discountDate: '2026-05-11' });
    await api('get', `commercial/payment-terms/${t.id}/dates?date=2026-05-01`, undefined, c2).expect(404);
    await api('post', 'commercial/payment-methods', { code: 'ACH', name: 'ACH transfer', type: 'ach' }).expect(201);
    await api('post', 'commercial/payment-methods', { code: 'X', name: 'x', type: 'bitcoin' }).expect(400);
    expect((await api('post', 'commercial/delivery-terms/seed-incoterms').expect(201)).body.added).toBe(11);
    expect((await api('post', 'commercial/delivery-terms/seed-incoterms').expect(201)).body.added).toBe(0);
  });

  it('resolves prices by list, validity window, quantity tier and unit', async () => {
    listId = (await api('post', 'commercial/price-lists', { code: 'RETAIL', name: 'Retail', kind: 'sales', isDefault: true, validFrom: '2026-01-01', validTo: '2026-12-31' }).expect(201)).body.id;
    await api('post', 'commercial/price-lists', { code: 'BAD', name: 'bad', kind: 'sales', validFrom: '2026-02-01', validTo: '2026-01-01' }).expect(400);
    await api('put', `commercial/price-lists/${listId}/items`, { productId: prod, price: '10.00' }).expect(200);
    await api('put', `commercial/price-lists/${listId}/items`, { productId: prod, minQty: '100', price: '8.50' }).expect(200);
    await api('put', `commercial/price-lists/${listId}/items`, { productId: prod, uomId: doz, price: '108' }).expect(200);
    const q = (s: string) => api('get', `commercial/price?productId=${prod}&${s}`);
    expect((await q('qty=1&date=2026-06-01').expect(200)).body).toMatchObject({ price: '10', currency: 'USD' });
    expect((await q('qty=150&date=2026-06-01').expect(200)).body.price).toBe('8.5');
    expect((await q(`qty=1&uomId=${doz}&date=2026-06-01`).expect(200)).body.price).toBe('108');
    await q('qty=1&date=2027-06-01').expect(404); // outside validity
    await api('get', `commercial/price?productId=${prod}&qty=1&date=2026-06-01`, undefined, c2).expect(404);
    // updating the same tier replaces the price rather than duplicating
    const items = (await api('put', `commercial/price-lists/${listId}/items`, { productId: prod, price: '11.00' }).expect(200)).body;
    expect(items).toHaveLength(3);
    expect((await q('qty=1&date=2026-06-01').expect(200)).body.price).toBe('11');
    await api('put', `commercial/price-lists/${listId}/items`, { productId: '0190a1b2-0000-7000-8000-000000000001', price: '1' }).expect(400);
    // a newer default replaces the old one
    await api('post', 'commercial/price-lists', { code: 'NEWDEF', name: 'New default', kind: 'sales', isDefault: true }).expect(201);
    expect((await api('get', 'commercial/price-lists?kind=sales').expect(200)).body.filter((l: { is_default: boolean }) => l.is_default)).toHaveLength(1);
  });

  it('applies party defaults and uses the party price list', async () => {
    const special = (await api('post', 'commercial/price-lists', { code: 'VIP', name: 'VIP', kind: 'sales' }).expect(201)).body.id;
    await api('put', `commercial/price-lists/${special}/items`, { productId: prod, price: '7' }).expect(200);
    const party = (await api('post', 'parties', { code: 'C1', legalName: 'VIP Customer', isCustomer: true }).expect(201)).body.id;
    const terms = (await api('get', 'commercial/payment-terms').expect(200)).body[0].id;
    await api('put', `commercial/parties/${party}/defaults`, { paymentTermsId: terms, salesPriceListId: special }).expect(200);
    await api('put', `commercial/parties/${party}/defaults`, { paymentTermsId: '0190a1b2-0000-7000-8000-000000000001' }).expect(400);
    await api('put', `commercial/parties/${party}/defaults`, { paymentTermsId: null }, c2).expect(404);
    expect((await api('get', `commercial/price?productId=${prod}&partyId=${party}&qty=1`).expect(200)).body.price).toBe('7');
  });
});
