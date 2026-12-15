import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { lateFee, reminderLevel, renderReminder, validSchedule } from './collections-rules';

describe('collections rules', () => {
  const sched = [{ level: 1, days: 1 }, { level: 2, days: 15 }, { level: 3, days: 30 }];
  it('maps days past due to the highest reached level', () => {
    expect([0, 1, 14, 15, 29, 30, 400].map((d) => reminderLevel(d, sched))).toEqual([0, 1, 1, 2, 2, 3, 3]);
  });
  it('validates schedules', () => {
    expect(validSchedule(sched)).toEqual([]);
    expect(validSchedule([])).toHaveLength(1);
    expect(validSchedule([{ level: 1, days: 10 }, { level: 1, days: 20 }]).join()).toMatch(/unique/);
    expect(validSchedule([{ level: 1, days: 30 }, { level: 2, days: 10 }]).join()).toMatch(/later/);
    expect(validSchedule([{ level: 0, days: 5 }]).join()).toMatch(/positive/);
  });
  it('computes late fees: max(flat, percent), capped, half-even', () => {
    expect(lateFee('300.00', { percent: '2', flat: '25', max: '100' }, 2)).toBe('25.00');
    expect(lateFee('10000.00', { percent: '2', flat: '25', max: '100' }, 2)).toBe('100.00');
    expect(lateFee('10000.00', { percent: '2', flat: '25', max: null }, 2)).toBe('200.00');
    expect(lateFee('100.25', { percent: '1.5', flat: '0', max: null }, 2)).toBe('1.50'); // 1.50375
    expect(lateFee('1.00', { percent: '0.5', flat: '0', max: null }, 2)).toBe('0.00'); // 0.005 rounds half-even to 0.00
  });
  it('renders reminders in English and Spanish with escalating tone', () => {
    const o = { customer: 'Acme', number: 'INV-1', dueDate: '2026-03-01', open: '10.00', currency: 'USD', days: 5, company: 'Alpha' };
    expect(renderReminder(1, { ...o, locale: 'en' }).subject).toMatch(/friendly reminder/);
    expect(renderReminder(4, { ...o, locale: 'en' }).subject).toMatch(/urgent/);
    expect(renderReminder(2, { ...o, locale: 'es' })).toMatchObject({ subject: expect.stringMatching(/está vencida.*segundo aviso/), body: expect.stringMatching(/Estimado\/a Acme/) });
  });
});

describe('collections API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string, k1: string, k2: string, other: string;
  const acct: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  const draft = async (customerId: string, amount: string, dueDate: string, o: object = {}) => (await api('post', 'ar/documents', { customerId, kind: 'invoice', docDate: '2026-01-02', dueDate, taxMode: 'none', lines: [{ accountId: acct['4100'], amount }], ...o }).expect(201)).body;
  const issue = async (customerId: string, amount: string, dueDate: string, o: object = {}) => { const d = await draft(customerId, amount, dueDate, o); await api('post', `ar/documents/${d.id}/submit`).expect(201); return (await api('post', `ar/documents/${d.id}/post`).expect(201)).body; };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('put', 'ar/settings', { controlAccountId: acct['1200'] }).expect(200);
    k1 = (await api('post', 'parties', { code: 'K-1', legalName: 'Credit Customer', isCustomer: true }).expect(201)).body.id;
    k2 = (await api('post', 'parties', { code: 'K-2', legalName: 'Slow Payer', isCustomer: true }).expect(201)).body.id;
    other = (await api('post', 'parties', { code: 'K-9', legalName: 'Other tenant', isCustomer: true }, c2).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('enforces credit limits and holds when documents are submitted', async () => {
    expect((await api('get', `ar/customers/${k1}/credit`).expect(200)).body).toMatchObject({ creditLimit: null, onHold: false, exposure: '0', allowed: true });
    await api('put', `ar/customers/${k1}/credit`, { creditLimit: '1000' }).expect(200);
    const a = await issue(k1, '600.00', '2026-12-31');
    expect((await api('get', `ar/customers/${k1}/credit`).expect(200)).body).toMatchObject({ creditLimit: '1000', exposure: '600', available: '400', allowed: true });
    const b = await draft(k1, '500.00', '2026-12-31');
    expect(msg(await api('post', `ar/documents/${b.id}/submit`).expect(400))).toMatch(/Credit limit exceeded: exposure 1100\.00 would exceed the limit of 1000\.00/);
    expect((await api('get', `ar/documents/${b.id}/check`).expect(200)).body.ok).toBe(false);
    // a partial payment frees up credit
    const bank = (await api('post', 'ap/bank-accounts', { code: 'OP', name: 'Operating', bankName: 'Chase', glAccountId: acct['1110'] }).expect(201)).body.id;
    await api('post', 'ar/receipts', { customerId: k1, receiptDate: '2026-01-20', method: 'ach', bankAccountId: bank, amount: '200.00', applications: [{ invoiceId: a.id, amount: '200.00' }] }).expect(201);
    expect((await api('get', `ar/customers/${k1}/credit`).expect(200)).body).toMatchObject({ exposure: '400', available: '600' });
    await api('post', `ar/documents/${b.id}/submit`).expect(201);
    // holds block regardless of the limit; they lift again
    const c = await draft(k1, '1.00', '2026-12-31');
    await api('put', `ar/customers/${k1}/credit`, { onHold: true, holdReason: 'Disputed balance' }).expect(200);
    expect(msg(await api('post', `ar/documents/${c.id}/submit`).expect(400))).toMatch(/credit hold: Disputed balance/);
    await api('put', `ar/customers/${k1}/credit`, { onHold: false }).expect(200);
    expect((await api('get', `ar/customers/${k1}/credit`).expect(200)).body).toMatchObject({ onHold: false, holdReason: null, creditLimit: '1000' });
    // credit notes are not blocked, and enforcement can be switched off
    await api('put', `ar/customers/${k1}/credit`, { creditLimit: '0' }).expect(200);
    const cn = await draft(k1, '5.00', '2026-12-31', { kind: 'credit_note' }); await api('post', `ar/documents/${cn.id}/submit`).expect(201);
    await api('put', 'ar/collections/settings', { creditEnforcement: false }).expect(200);
    await api('post', `ar/documents/${c.id}/submit`).expect(201);
    await api('put', 'ar/collections/settings', { creditEnforcement: true }).expect(200);
    await api('put', `ar/customers/${k1}/credit`, { creditLimit: '-1' }).expect(400);
    await api('put', `ar/customers/${other}/credit`, { creditLimit: '5' }).expect(404);
  });

  it('ages receivables by customer with unapplied credits and totals', async () => {
    await issue(k2, '1000.00', '2026-04-10'); // current
    await issue(k2, '500.00', '2026-03-20'); // 11 days
    await issue(k2, '300.00', '2026-02-10'); // 49 days
    await issue(k2, '200.00', '2026-01-10'); // 80 days
    await issue(k2, '10000.00', '2026-02-01'); // 58 days
    const bank = (await api('get', 'ap/bank-accounts').expect(200)).body[0].id;
    await api('post', 'ar/receipts', { customerId: k2, receiptDate: '2026-03-01', method: 'check', bankAccountId: bank, amount: '120.00' }).expect(201);
    const r = (await api('get', `ar/aging?asOf=2026-03-31&customerId=${k2}`).expect(200)).body;
    expect(r.customers).toHaveLength(1);
    expect(r.customers[0]).toMatchObject({ code: 'K-2', currency: 'USD', invoices: 5, current: '1000', d1_30: '500', d31_60: '10300', d61_90: '200', d90_plus: '0', total: '12000', unapplied: '120' });
    expect(r.totals).toEqual([expect.objectContaining({ currency: 'USD', total: '12000' })]);
    const all = (await api('get', 'ar/aging?asOf=2026-03-31').expect(200)).body;
    expect(all.customers.map((c: { code: string }) => c.code).sort()).toEqual(['K-1', 'K-2']);
    expect((await api('get', 'ar/aging?asOf=2026-03-31', undefined, c2).expect(200)).body.customers).toEqual([]);
  });

  it('builds a collections worklist ordered by days past due', async () => {
    const w = (await api('get', 'ar/collections/worklist?asOf=2026-03-31').expect(200)).body;
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ code: 'K-2', maxDaysPastDue: 80, overdueInvoices: 4, overdueBase: '11000', dunningLevel: 4, lastReminderLevel: 0, onHold: false });
  });

  it('queues dunning reminders once per invoice and level, escalating over time', async () => {
    await api('put', 'ar/collections/settings', { reminderSchedule: [{ level: 1, days: 5 }, { level: 1, days: 6 }] }).expect(400);
    const dry = (await api('post', 'ar/collections/reminders/run', { asOf: '2026-03-31', dryRun: true }).expect(201)).body;
    expect(dry).toMatchObject({ dryRun: true, count: 4 });
    expect((await api('get', 'ar/collections/reminders').expect(200)).body).toHaveLength(0);
    const run = (await api('post', 'ar/collections/reminders/run', { asOf: '2026-03-31', locale: 'es' }).expect(201)).body;
    expect(run.count).toBe(4);
    expect(run.reminders.map((x: { level: number; daysPastDue: number }) => [x.daysPastDue, x.level]).sort((a: number[], b: number[]) => a[0]! - b[0]!)).toEqual([[11, 1], [49, 3], [58, 3], [80, 4]]);
    expect((await api('post', 'ar/collections/reminders/run', { asOf: '2026-03-31' }).expect(201)).body.count).toBe(0); // idempotent
    const q = (await api('get', 'ar/collections/reminders?status=queued').expect(200)).body;
    expect(q).toHaveLength(4);
    expect(q.find((x: { level: number }) => x.level === 4)).toMatchObject({ customer_name: 'Slow Payer', subject: expect.stringMatching(/está vencida/), open_amount: '200.000000' });
    // a month later: the 11-day invoice escalates to level 3, 49/58-day ones to level 4 and the current one gets its first (level 2)
    const later = (await api('post', 'ar/collections/reminders/run', { asOf: '2026-04-30' }).expect(201)).body;
    expect(later.reminders.map((x: { level: number; daysPastDue: number }) => [x.daysPastDue, x.level]).sort((a: number[], b: number[]) => a[0]! - b[0]!)).toEqual([[20, 2], [41, 3], [79, 4], [88, 4]]);
    const first = q[0];
    expect((await api('post', `ar/collections/reminders/${first.id}/sent`).expect(201)).body).toMatchObject({ status: 'sent' });
    await api('post', `ar/collections/reminders/${first.id}/sent`).expect(404);
    const second = q[1];
    expect((await api('post', `ar/collections/reminders/${second.id}/cancel`).expect(201)).body.status).toBe('cancelled');
    expect((await api('get', `ar/collections/reminders?customerId=${k2}&status=sent`).expect(200)).body).toHaveLength(1);
  });

  it('assesses monthly late fees as draft debit notes, once per invoice and month', async () => {
    expect(msg(await api('post', 'ar/collections/late-fees/run', { asOf: '2026-03-31' }).expect(400))).toMatch(/not enabled/);
    expect(msg(await api('put', 'ar/collections/settings', { lateFeeEnabled: true, lateFeePercent: '2' }).expect(400))).toMatch(/revenue account/);
    await api('put', 'ar/collections/settings', { lateFeeEnabled: true, lateFeeAccountId: acct['4000'], lateFeePercent: '2' }).expect(400); // header account
    await api('put', 'ar/collections/settings', { lateFeeEnabled: true, lateFeeAccountId: acct['4200'], lateFeePercent: '2', lateFeeFlat: '25', lateFeeMax: '100', graceDays: 15 }).expect(200);
    const dry = (await api('post', 'ar/collections/late-fees/run', { asOf: '2026-03-31', dryRun: true }).expect(201)).body;
    expect(dry).toMatchObject({ dryRun: true, period: '2026-03', count: 3, total: '150' });
    expect((await api('get', 'ar/documents?kind=debit_note').expect(200)).body).toHaveLength(0);
    const run = (await api('post', 'ar/collections/late-fees/run', { asOf: '2026-03-31' }).expect(201)).body;
    expect(run.fees.map((f: { basis: string; fee: string }) => [f.basis, f.fee]).sort()).toEqual([['10000.00', '100.00'], ['200.00', '25.00'], ['300.00', '25.00']]);
    const notes = (await api('get', 'ar/documents?kind=debit_note').expect(200)).body;
    expect(notes).toHaveLength(3);
    expect(notes[0]).toMatchObject({ status: 'draft', customer_name: 'Slow Payer' });
    expect((await api('post', 'ar/collections/late-fees/run', { asOf: '2026-03-31' }).expect(201)).body.count).toBe(0); // same month: no duplicates
    // posted fee notes never attract fees of their own; the next month assesses the invoices again
    const note = run.fees[0].documentId; await api('post', `ar/documents/${note}/submit`).expect(201); await api('post', `ar/documents/${note}/post`).expect(201);
    const apr = (await api('post', 'ar/collections/late-fees/run', { asOf: '2026-04-30' }).expect(201)).body;
    expect(apr).toMatchObject({ period: '2026-04', count: 5 });
    expect(apr.fees.every((f: { documentId: string }) => f.documentId !== note)).toBe(true);
  });

  it('keeps collections data per company', async () => {
    expect((await api('get', 'ar/collections/reminders', undefined, c2).expect(200)).body).toEqual([]);
    expect((await api('get', 'ar/collections/settings', undefined, c2).expect(200)).body).toMatchObject({ lateFeeEnabled: false, creditEnforcement: true });
  });
});
