import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';

describe('locale', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let admin: string;
  let A: string;
  let B: string;
  const http = () => request(app.getHttpServer());
  const h = (t: string, c?: string) => ({ Authorization: `Bearer ${t}`, ...(c ? { 'X-Company-Id': c } : {}) });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    A = (await http().post('/api/v1/org/companies').set(h(admin)).send({ code: 'AA', name: 'A Corp', fiscalYearStartMonth: 7 }).expect(201)).body.id;
    B = (await http().post('/api/v1/org/companies').set(h(admin)).send({ code: 'BB', name: 'B Corp' }).expect(201)).body.id;
  });
  afterAll(async () => ctx.close());

  it('lists the currency catalogue and rejects unknown base currencies', async () => {
    const c = (await http().get('/api/v1/locale/currencies').set(h(admin)).expect(200)).body;
    expect(c.find((x: { code: string }) => x.code === 'JPY').decimals).toBe(0);
    await http().post('/api/v1/org/companies').set(h(admin)).send({ code: 'ZZ', name: 'Z', baseCurrency: 'XXX' }).expect(400);
    await http().get('/api/v1/locale/currencies').expect(401);
  });

  describe('exchange rates', () => {
    const put = (company: string, body: object) => http().put('/api/v1/locale/rates').set(h(admin, company)).send(body);

    beforeAll(async () => {
      await put(A, { from: 'EUR', to: 'USD', date: '2026-12-01', rate: '1.0850000000' }).expect(200);
      await put(A, { from: 'EUR', to: 'USD', date: '2026-12-10', rate: '1.0900' }).expect(200);
      await put(A, { from: 'USD', to: 'JPY', date: '2026-12-01', rate: '150.5' }).expect(200);
    });

    it('rejects invalid input', async () => {
      await put(A, { from: 'EUR', to: 'EUR', date: '2026-12-01', rate: '1' }).expect(400);
      await put(A, { from: 'EUR', to: 'USD', date: '2026-12-01', rate: '0' }).expect(400);
      await put(A, { from: 'EUR', to: 'USD', date: '2026-12-01', rate: '-1.2' }).expect(400);
      await put(A, { from: 'EUR', to: 'QQQ', date: '2026-12-01', rate: '1.2' }).expect(400);
      await put(A, { from: 'EUR', to: 'USD', date: 'yesterday', rate: '1.2' }).expect(400);
    });

    it('uses the latest rate on or before the date, with exact decimal math', async () => {
      const conv = (q: object) => http().get('/api/v1/locale/convert').query(q).set(h(admin, A));
      expect((await conv({ amount: '100', from: 'EUR', to: 'USD', date: '2026-12-05' }).expect(200)).body.result).toBe('108.50');
      expect((await conv({ amount: '100', from: 'EUR', to: 'USD', date: '2026-12-10' }).expect(200)).body.result).toBe('109.00');
      expect((await conv({ amount: '100', from: 'EUR', to: 'USD', date: '2026-12-31' }).expect(200)).body.rateDate).toBe('2026-12-10');
      await conv({ amount: '100', from: 'EUR', to: 'USD', date: '2026-11-30' }).expect(404);
    });

    it('falls back to the inverse rate and rounds to the target currency decimals (half-even)', async () => {
      const r = (await http().get('/api/v1/locale/convert').query({ amount: '150.5', from: 'JPY', to: 'USD', date: '2026-12-05' }).set(h(admin, A)).expect(200)).body;
      expect(r.inverse).toBe(true);
      expect(r.result).toBe('1.00'); // 150.5 / 150.5
      const jpy = (await http().get('/api/v1/locale/convert').query({ amount: '1', from: 'USD', to: 'JPY', date: '2026-12-05' }).set(h(admin, A)).expect(200)).body;
      expect(jpy.result).toBe('150'); // 150.5 -> 150 (half to even), zero decimals
      const same = (await http().get('/api/v1/locale/convert').query({ amount: '10.005', from: 'USD', to: 'USD' }).set(h(admin, A)).expect(200)).body;
      expect(same.result).toBe('10.00'); // 10.005 -> 10.00 (half to even)
    });

    it('never mixes floating point: 0.1 + 0.2 style amounts stay exact', async () => {
      await put(A, { from: 'EUR', to: 'USD', date: '2027-01-01', rate: '1.1' }).expect(200);
      const r = (await http().get('/api/v1/locale/convert').query({ amount: '0.30', from: 'EUR', to: 'USD', date: '2027-01-02' }).set(h(admin, A)).expect(200)).body;
      expect(r.result).toBe('0.33');
    });

    it('rates are private to a company', async () => {
      expect((await http().get('/api/v1/locale/rates').set(h(admin, B)).expect(200)).body).toEqual([]);
      await http().get('/api/v1/locale/convert').query({ amount: '1', from: 'EUR', to: 'USD', date: '2026-12-10' }).set(h(admin, B)).expect(404);
      const mine = (await http().get('/api/v1/locale/rates').query({ from: 'EUR' }).set(h(admin, A)).expect(200)).body;
      expect(mine.length).toBe(3);
      expect(mine[0].rate).toBe('1.1000000000');
    });

    it('updating a date replaces the rate and is audited; requires company header and permission', async () => {
      await put(A, { from: 'EUR', to: 'USD', date: '2026-12-01', rate: '1.0800' }).expect(200);
      const a = (await http().get('/api/v1/audit').query({ entity: 'exchange_rate', action: 'update' }).set(h(admin)).expect(200)).body.items;
      expect(a[0].before.rate).toBe('1.0850000000');
      expect(a[0].after.rate).toBe('1.0800000000');
      await http().put('/api/v1/locale/rates').set(h(admin)).send({ from: 'EUR', to: 'USD', date: '2026-12-01', rate: '1' }).expect(400);
      const u = (await http().post('/api/v1/iam/users').set(h(admin)).send({ email: 'x@test.local', fullName: 'X', password: 'Another-Strong-Pw-1' }).expect(201)).body;
      expect(u.id).toBeTruthy();
      const tok = (await http().post('/api/v1/auth/login').send({ email: 'x@test.local', password: 'Another-Strong-Pw-1' }).expect(201)).body.accessToken;
      await http().get('/api/v1/locale/rates').set(h(tok, A)).expect(403);
    });
  });

  it('exposes the fiscal calendar of the active company', async () => {
    const r = (await http().get('/api/v1/locale/fiscal-calendar').query({ date: '2026-12-15' }).set(h(admin, A)).expect(200)).body;
    expect(r.startMonth).toBe(7);
    expect(r.current).toEqual({ fiscalYear: 2027, period: 6 });
    expect(r.year.start).toBe('2026-07-01');
    const b = (await http().get('/api/v1/locale/fiscal-calendar').query({ year: '2026' }).set(h(admin, B)).expect(200)).body;
    expect(b.year.start).toBe('2026-01-01');
    expect(b.year.periods).toHaveLength(12);
  });

  it('stores and validates personal preferences', async () => {
    expect((await http().get('/api/v1/locale/preferences').set(h(admin)).expect(200)).body).toEqual({ locale: null, timezone: null });
    const p = (await http().patch('/api/v1/locale/preferences').set(h(admin)).send({ locale: 'es-PR', timezone: 'America/Puerto_Rico' }).expect(200)).body;
    expect(p).toEqual({ locale: 'es-PR', timezone: 'America/Puerto_Rico' });
    await http().patch('/api/v1/locale/preferences').set(h(admin)).send({ locale: 'fr-FR' }).expect(400);
    await http().patch('/api/v1/locale/preferences').set(h(admin)).send({ timezone: 'Mars/Olympus' }).expect(400);
    expect((await http().patch('/api/v1/locale/preferences').set(h(admin)).send({ timezone: null }).expect(200)).body.locale).toBe('es-PR');
  });
});
