import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { generatePeriods, postable, transition } from './period-rules';

describe('period rules', () => {
  it('generates calendar and offset fiscal years', () => {
    const cal = generatePeriods(2026, 1, false);
    expect(cal).toMatchObject({ start: '2026-01-01', end: '2026-12-31', code: 'FY2026' });
    expect(cal.periods).toHaveLength(12); expect(cal.periods[1]).toMatchObject({ name: 'Feb 2026', start: '2026-02-01', end: '2026-02-28' });
    expect(generatePeriods(2028, 1, false).periods[1]!.end).toBe('2028-02-29');
    const fy = generatePeriods(2025, 7, true);
    expect(fy).toMatchObject({ start: '2025-07-01', end: '2026-06-30', code: 'FY2026' });
    expect(fy.periods).toHaveLength(13);
    expect(fy.periods[12]).toMatchObject({ number: 13, start: '2026-06-30', end: '2026-06-30', isAdjustment: true });
    for (let i = 1; i < 12; i++) { const prev = new Date(fy.periods[i - 1]!.end + 'T00:00:00Z'); prev.setUTCDate(prev.getUTCDate() + 1); expect(prev.toISOString().slice(0, 10)).toBe(fy.periods[i]!.start); }
  });
  it('limits state transitions', () => {
    expect(transition('future', 'open')).toEqual({ to: 'open' });
    expect(transition('open', 'close')).toEqual({ to: 'closed' });
    expect(transition('closed', 'reopen')).toEqual({ to: 'open' });
    expect(transition('closed', 'lock')).toEqual({ to: 'locked' });
    for (const a of ['open', 'close', 'reopen', 'lock'] as const) expect(transition('locked', a)).toHaveProperty('error');
    expect(transition('open', 'lock')).toHaveProperty('error'); expect(transition('future', 'close')).toHaveProperty('error'); expect(transition('open', 'reopen')).toHaveProperty('error');
  });
  it('decides postability', () => {
    expect(postable('open', undefined)).toBeNull(); expect(postable('open', 'open')).toBeNull();
    expect(postable('open', 'closed')).toMatch(/module/); expect(postable('closed', 'open')).toMatch(/closed/); expect(postable('future', undefined)).toMatch(/opened/);
  });
});

describe('fiscal periods API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string;
  const http = () => request(app.getHttpServer());
  const as = (c = c1) => ({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c });
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set(as(c)).send(body);
  const chk = async (date: string, extra = '') => (await api('get', `gl/period-check?date=${date}${extra}`).expect(200)).body;

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('creates fiscal years without overlap and isolates companies', async () => {
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2026, adjustmentPeriod: true }).expect(201)).body;
    expect(fy).toMatchObject({ code: 'FY2026', status: 'open' }); expect(fy.periods).toHaveLength(13);
    expect(fy.periods.every((p: { status: string }) => p.status === 'future')).toBe(true);
    await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(409);
    await api('post', 'gl/fiscal-years', { startYear: 2026, startMonth: 7 }).expect(409); // overlaps
    await api('post', 'gl/fiscal-years', { startYear: 2027 }).expect(201);
    expect((await api('get', 'gl/fiscal-years', undefined, c2).expect(200)).body).toHaveLength(0);
    await api('post', 'gl/fiscal-years', { startYear: 2026 }, c2).expect(201);
  });

  it('opens, closes (in order), reopens and locks periods', async () => {
    const years = (await api('get', 'gl/fiscal-years').expect(200)).body;
    const ps = years[0].periods as { id: string; number: number; status: string }[];
    const [jan, feb] = [ps[0]!, ps[1]!];
    expect((await chk('2026-01-15')).reason).toMatch(/not been opened/);
    expect((await chk('2030-01-15')).reason).toMatch(/No fiscal period/);
    await api('post', `gl/periods/${jan.id}/close`).expect(409); // future cannot close
    await api('post', `gl/periods/${jan.id}/open`).expect(201);
    await api('post', `gl/periods/${jan.id}/open`).expect(409);
    await api('post', `gl/periods/${feb.id}/open`).expect(201);
    expect(await chk('2026-01-15')).toMatchObject({ ok: true, period: { name: 'Jan 2026' } });
    await api('post', `gl/periods/${feb.id}/close`).expect(409); // January still open
    await api('post', `gl/periods/${jan.id}/close`).expect(201);
    expect((await chk('2026-01-15')).reason).toBe('The period is closed');
    await api('post', `gl/periods/${feb.id}/close`).expect(201);
    await api('post', `gl/periods/${jan.id}/reopen`).expect(201);
    expect((await chk('2026-01-31')).ok).toBe(true);
    await api('post', `gl/periods/${jan.id}/close`).expect(201);
    await api('post', `gl/periods/${jan.id}/lock`).expect(201);
    await api('post', `gl/periods/${jan.id}/reopen`).expect(409);
    await api('post', `gl/periods/${jan.id}/lock`).expect(409);
    expect((await chk('2026-01-31')).reason).toBe('The period is locked');
    await api('post', `gl/periods/${jan.id}/open`, undefined, c2).expect(404);
  });

  it('closes a period per module and handles the adjustment period', async () => {
    const ps = (await api('get', 'gl/fiscal-years').expect(200)).body[0].periods as { id: string; number: number }[];
    const mar = ps[2]!;
    await api('post', `gl/periods/${mar.id}/open`).expect(201);
    await api('put', `gl/periods/${mar.id}/modules/ap`, { status: 'closed' }).expect(200);
    await api('put', `gl/periods/${mar.id}/modules/Bad-Name`, { status: 'closed' }).expect(400);
    expect((await chk('2026-03-10', '&module=ap')).reason).toMatch(/module/);
    expect((await chk('2026-03-10', '&module=ar')).ok).toBe(true);
    expect((await chk('2026-03-10')).ok).toBe(true);
    await api('put', `gl/periods/${mar.id}/modules/ap`, { status: 'open' }).expect(200);
    expect((await chk('2026-03-10', '&module=ap')).ok).toBe(true);
    // Dec 31 is covered by both December and the adjustment period; the flag picks.
    expect((await chk('2026-12-31')).period.name).toBe('Dec 2026');
    expect((await chk('2026-12-31', '&adjustment=1')).reason).toMatch(/not been opened/);
    await api('post', `gl/periods/${ps[12]!.id}/open`).expect(201);
    expect(await chk('2026-12-31', '&adjustment=1')).toMatchObject({ ok: true, period: { name: 'Adjustments 2026' } });
    expect((await chk('2026-06-30', '&adjustment=1')).reason).toMatch(/No adjustment/);
  });

  it('closes periods in order across years and locks a year only when every period is closed', async () => {
    const [fy, fy27] = (await api('get', 'gl/fiscal-years').expect(200)).body;
    await api('post', `gl/fiscal-years/${fy.id}/lock`).expect(409);
    await api('post', `gl/periods/${fy27.periods[0].id}/open`).expect(201);
    await api('post', `gl/periods/${fy27.periods[0].id}/close`).expect(409); // 2026 periods still pending
    for (const p of fy.periods as { id: string; status: string }[]) {
      if (p.status === 'locked') continue;
      const cur = (await api('get', 'gl/fiscal-years').expect(200)).body[0].periods.find((x: { id: string }) => x.id === p.id).status;
      if (cur === 'future') await api('post', `gl/periods/${p.id}/open`).expect(201);
      if (cur !== 'closed') await api('post', `gl/periods/${p.id}/close`).expect(201);
    }
    expect((await api('post', `gl/fiscal-years/${fy.id}/lock`).expect(201)).body.periods.every((p: { status: string }) => p.status === 'locked')).toBe(true);
    for (const p of fy27.periods as { id: string }[]) { if (p.id !== fy27.periods[0].id) await api('post', `gl/periods/${p.id}/open`).expect(201); await api('post', `gl/periods/${p.id}/close`).expect(201); }
    const locked = (await api('post', `gl/fiscal-years/${fy27.id}/lock`).expect(201)).body;
    expect(locked.periods.every((p: { status: string }) => p.status === 'locked')).toBe(true);
    await api('put', `gl/periods/${fy27.periods[0].id}/modules/ap`, { status: 'closed' }).expect(409);
  });
});
