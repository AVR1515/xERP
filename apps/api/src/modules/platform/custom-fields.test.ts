import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { checkValue, validateConfig, type FieldDef } from './custom-fields';
import { CustomFieldsService } from './custom-fields.service';

const def = (o: Partial<FieldDef>): FieldDef => ({ key: 'f', label: 'F', type: 'text', required: false, config: {}, ...o });

describe('custom field value rules', () => {
  it('validates each type', () => {
    expect(checkValue(def({ type: 'text', config: { maxLength: 3 } }), 'abcd')).toMatchObject({ ok: false });
    expect(checkValue(def({ type: 'number', config: { min: 0, max: 10 } }), 11)).toMatchObject({ ok: false });
    expect(checkValue(def({ type: 'number' }), '5')).toMatchObject({ ok: false });
    expect(checkValue(def({ type: 'number' }), Number.NaN)).toMatchObject({ ok: false });
    expect(checkValue(def({ type: 'date' }), '2026-02-30')).toMatchObject({ ok: false });
    expect(checkValue(def({ type: 'date' }), '2026-02-28')).toMatchObject({ ok: true });
    expect(checkValue(def({ type: 'boolean' }), 'yes')).toMatchObject({ ok: false });
    expect(checkValue(def({ type: 'select', config: { options: ['a', 'b'] } }), 'c')).toMatchObject({ ok: false });
    expect(checkValue(def({ type: 'multiselect', config: { options: ['a', 'b'] } }), ['a', 'a', 'b'])).toEqual({ ok: true, value: ['a', 'b'] });
    expect(checkValue(def({ required: true }), null)).toMatchObject({ ok: false });
    expect(checkValue(def({}), null)).toEqual({ ok: true, value: null });
  });
  it('rejects incoherent configuration', () => {
    expect(validateConfig('select', {})).toMatch(/option/);
    expect(validateConfig('text', { min: 1 })).toMatch(/number/);
    expect(validateConfig('number', { min: 5, max: 1 })).toMatch(/exceed/);
    expect(validateConfig('select', { options: ['a', 'a'] })).toMatch(/unique/);
  });
});

describe('custom fields API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let admin: string;
  let c1: string;
  let c2: string;
  const http = () => request(app.getHttpServer());
  const as = (c = c1) => ({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c });
  const R1 = '0190a1b2-0000-7000-8000-000000000001';
  const R2 = '0190a1b2-0000-7000-8000-000000000002';
  const rec = (id = R1) => `/api/v1/records/customer/${id}/custom-fields`;

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('defines fields per company and record type', async () => {
    const f = { entityType: 'customer', key: 'tier', label: 'Tier', type: 'select', config: { options: ['gold', 'silver'] } };
    await http().post('/api/v1/custom-fields').set(as()).send(f).expect(201);
    await http().post('/api/v1/custom-fields').set(as()).send(f).expect(409);
    await http().post('/api/v1/custom-fields').set(as()).send({ ...f, key: 'Bad Key' }).expect(400);
    await http().post('/api/v1/custom-fields').set(as()).send({ ...f, key: 'nooptions', config: {} }).expect(400);
    await http().post('/api/v1/custom-fields').set(as(c2)).send(f).expect(201); // same key in another company
    await http().post('/api/v1/custom-fields').set(as()).send({ entityType: 'customer', key: 'credit_limit', label: 'Credit limit', type: 'number', config: { min: 0 } }).expect(201);
    await http().post('/api/v1/custom-fields').set(as()).send({ entityType: 'customer', key: 'region', label: 'Region', type: 'text', required: true }).expect(201);
    expect((await http().get('/api/v1/custom-fields?entityType=customer').set(as()).expect(200)).body.map((d: { key: string }) => d.key)).toEqual(['credit_limit', 'region', 'tier']);
  });

  it('validates and stores values, enforcing required fields and isolation', async () => {
    const bad = await http().put(rec()).set(as()).send({ tier: 'bronze', credit_limit: -5, ghost: 1 }).expect(400);
    expect(JSON.stringify(bad.body)).toMatch(/tier.*configured options/);
    expect(JSON.stringify(bad.body)).toMatch(/credit_limit.*>= 0/);
    expect(JSON.stringify(bad.body)).toMatch(/ghost.*unknown/);
    await http().put(rec()).set(as()).send({ tier: 'gold' }).expect(400); // region is required
    const saved = (await http().put(rec()).set(as()).send({ tier: 'gold', region: 'PR', credit_limit: 5000 }).expect(200)).body;
    expect(saved).toEqual({ tier: 'gold', region: 'PR', credit_limit: 5000 });
    expect((await http().put(rec()).set(as()).send({ tier: 'silver' }).expect(200)).body).toEqual({ tier: 'silver', region: 'PR', credit_limit: 5000 }); // partial update merges
    expect((await http().put(rec()).set(as()).send({ credit_limit: null }).expect(200)).body).toEqual({ tier: 'silver', region: 'PR' }); // null clears
    await http().put(rec()).set(as()).send({ region: null }).expect(400); // cannot clear a required value
    expect((await http().get(rec()).set(as(c2)).expect(200)).body).toEqual({}); // other company sees nothing
    const audit = await ctx.pool.query("SELECT count(*)::int AS n FROM audit_log WHERE entity = 'customer' AND action = 'custom_fields'");
    expect(audit.rows[0].n).toBe(3);
  });

  it('supports bulk reads for reports and hides inactive fields', async () => {
    await http().put(rec(R2)).set(as()).send({ region: 'US', tier: 'gold' }).expect(200);
    const svc = app.get(CustomFieldsService);
    const m = await svc.getMany(c1, 'customer', [R1, R2]);
    expect(m.get(R2)).toEqual({ region: 'US', tier: 'gold' });
    const tier = (await http().get('/api/v1/custom-fields?entityType=customer').set(as()).expect(200)).body.find((d: { key: string }) => d.key === 'tier');
    await http().patch(`/api/v1/custom-fields/${tier.id}`).set(as()).send({ active: false, version: tier.version }).expect(200);
    expect((await http().get(rec(R2)).set(as()).expect(200)).body).toEqual({ region: 'US' });
    await http().patch(`/api/v1/custom-fields/${tier.id}`).set(as()).send({ label: 'x', version: tier.version }).expect(409); // stale
    await http().patch(`/api/v1/custom-fields/${tier.id}`).set(as(c2)).send({ label: 'x', version: 2 }).expect(404); // other company's field
  });
});
