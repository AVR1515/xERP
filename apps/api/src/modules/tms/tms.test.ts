import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { addDays, canMove, charge, onTime, quote, type Rate } from './tms-rules';

const rate = (o: Partial<Rate>): Rate => ({ id: 'r', carrierId: 'c1', routeId: null, basis: 'per_kg', rate: '2', minCharge: '0', validFrom: '2026-01-01', validTo: null, ...o });

describe('TMS rules', () => {
  it('charges flat, per kg and per km with a minimum', () => {
    expect(charge(rate({ basis: 'flat', rate: '75' }), '500', '100')).toBe('75.0000');
    expect(charge(rate({ basis: 'per_kg', rate: '0.35' }), '120', '100')).toBe('42.0000');
    expect(charge(rate({ basis: 'per_km', rate: '1.25', minCharge: '200' }), '5', '100')).toBe('200.0000');
  });
  it('ranks carriers cheapest first, prefers route rates and honours validity', () => {
    const rs = [rate({ id: 'a', carrierId: 'A', rate: '1' }), rate({ id: 'a2', carrierId: 'A', routeId: 'R', rate: '3' }), rate({ id: 'b', carrierId: 'B', rate: '2' }), rate({ id: 'x', carrierId: 'X', rate: '0.1', validTo: '2026-02-01' }), rate({ id: 'o', carrierId: 'O', routeId: 'other', rate: '0.1' })];
    expect(quote(rs, 'R', '10', '0', '2026-06-01').map((q) => `${q.carrierId}:${q.amount}`)).toEqual(['B:20.0000', 'A:30.0000']); // A's route rate (3/kg) beats its general one; X expired; O is another route
  });
  it('validates lifecycle and on-time delivery', () => {
    expect(canMove('planned', 'in_transit')).toBe(true); expect(canMove('delivered', 'in_transit')).toBe(false); expect(canMove('in_transit', 'cancelled')).toBe(false);
    expect(addDays('2026-02-27', 2)).toBe('2026-03-01'); expect(onTime('2026-03-01', 2, '2026-03-03')).toBe(true); expect(onTime('2026-03-01', 2, '2026-03-04')).toBe(false);
  });
});

describe('TMS API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, c1: string, c2: string, fast: string, slow: string, route: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const today = new Date().toISOString().slice(0, 10);
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'T1', name: 'Tms One' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'T2', name: 'Tms Two' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('manages carriers, routes and rate cards, and quotes freight', async () => {
    fast = (await api('post', 'tms/carriers', { code: 'FAST', name: 'Fast Freight', mode: 'road' }).expect(201)).body.id;
    slow = (await api('post', 'tms/carriers', { code: 'SLOW', name: 'Slow Haul' }).expect(201)).body.id;
    await api('post', 'tms/carriers', { code: 'FAST', name: 'Dup' }).expect(409);
    route = (await api('post', 'tms/routes', { code: 'SJU-MIA', name: 'San Juan to Miami', origin: 'San Juan', destination: 'Miami', distanceKm: '1600', transitDays: 3 }).expect(201)).body.id;
    await api('post', 'tms/rates', { carrierId: fast, basis: 'per_kg', rate: '0.80', minCharge: '150', validFrom: '2020-01-01' }).expect(201);
    await api('post', 'tms/rates', { carrierId: slow, routeId: route, basis: 'flat', rate: '400', validFrom: '2020-01-01' }).expect(201);
    await api('post', 'tms/rates', { carrierId: slow, basis: 'flat', rate: '1', validFrom: '2020-01-01', validTo: '2019-01-01' }).expect(400);
    const q = (await api('get', `tms/quote?routeId=${route}&weightKg=300`).expect(200)).body;
    expect(q.map((x: { carrierCode: string; amount: string }) => `${x.carrierCode}:${x.amount}`)).toEqual(['FAST:240.0000', 'SLOW:400.0000']);
    expect((await api('get', `tms/quote?routeId=${route}&weightKg=10`).expect(200)).body[0]).toMatchObject({ carrierCode: 'FAST', amount: '150.0000' }); // minimum charge
    expect((await api('get', 'tms/carriers', undefined, admin, c2).expect(200)).body).toEqual([]);
  });

  it('runs a shipment through tracking events with an estimate and records actual freight', async () => {
    const s = (await api('post', 'tms/shipments', { carrierId: fast, routeId: route, weightKg: '300', plannedDate: today, trackingNo: 'TRK123' }).expect(201)).body;
    expect(s).toMatchObject({ status: 'planned', freight_estimated: '240.0000' }); expect(s.number).toMatch(/^SH-\d{5}$/);
    await api('post', `tms/shipments/${s.id}/track`, { status: 'delivered' }).expect(409); // must ship first
    await api('post', `tms/shipments/${s.id}/track`, { status: 'in_transit', location: 'San Juan hub' }).expect(201);
    await api('post', `tms/shipments/${s.id}/cancel`).expect(409);
    await api('post', `tms/shipments/${s.id}/track`, { status: 'exception', note: 'Weather delay' }).expect(201);
    const d = (await api('post', `tms/shipments/${s.id}/track`, { status: 'delivered', date: today }).expect(201)).body;
    expect(d.status).toBe('delivered'); expect(d.delivered_date).toBe(today);
    expect(d.events.map((e: { status: string }) => e.status)).toEqual(['planned', 'in_transit', 'exception', 'delivered']);
    await api('post', `tms/shipments/${s.id}/track`, { status: 'in_transit' }).expect(409);
    expect((await api('put', `tms/shipments/${s.id}/freight`, { amount: '262.5' }).expect(200)).body.freight_actual).toBe('262.5000');
    await api('get', `tms/shipments/${s.id}`, undefined, admin, c2).expect(404);
    await api('post', 'tms/shipments', { carrierId: fast, plannedDate: today, deliveryId: '019a0000-0000-7000-8000-000000000000' }).expect(400);
  });

  it('cancels planned shipments, scores carriers and protects the event log', async () => {
    const s2 = (await api('post', 'tms/shipments', { carrierId: slow, routeId: route, plannedDate: addDays(today, -10) }).expect(201)).body;
    await api('post', `tms/shipments/${s2.id}/track`, { status: 'in_transit' }).expect(201);
    await api('post', `tms/shipments/${s2.id}/track`, { status: 'delivered', date: today }).expect(201); // 10 days after plan, transit 3: late
    const s3 = (await api('post', 'tms/shipments', { carrierId: slow, plannedDate: today }).expect(201)).body;
    expect((await api('post', `tms/shipments/${s3.id}/cancel`).expect(201)).body.status).toBe('cancelled');
    const rep = (await api('get', 'tms/report').expect(200)).body;
    expect(rep.find((r: { carrier: string }) => r.carrier === 'FAST')).toMatchObject({ shipments: 1, delivered: 1, onTimeRate: '100.0', freightEstimated: '240.0000', freightActual: '262.5000', freightVariance: '22.5000' });
    expect(rep.find((r: { carrier: string }) => r.carrier === 'SLOW')).toMatchObject({ shipments: 1, onTimeRate: '0.0' });
    expect((await api('get', 'tms/shipments?status=cancelled').expect(200)).body).toHaveLength(1);
    await expect(ctx.pool.query('DELETE FROM tms_shipment_events')).rejects.toThrow(/append-only/);
    await http().get('/api/v1/tms/report').set({ 'X-Company-Id': c1 }).expect(401);
  });
});
