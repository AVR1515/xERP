import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { addMonths, arr, canMove, escalate, mrr, periodAmount, periodRange, renewalOpen, renewedEnd } from './ctr-rules';

describe('Contract rules', () => {
  it('adds months with day clamping and anchors periods to the start', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28'); expect(addMonths('2028-01-31', 1)).toBe('2028-02-29'); expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
    expect(periodRange('2026-01-31', 'monthly', 1, '2026-12-31')).toMatchObject({ start: '2026-02-28', end: '2026-03-30' }); expect(periodRange('2026-01-31', 'monthly', 2, '2026-12-31').start).toBe('2026-03-31');
    expect(periodRange('2026-01-01', 'quarterly', 0, '2026-12-31')).toMatchObject({ start: '2026-01-01', end: '2026-03-31', partial: false });
  });
  it('prorates a truncated last period and computes MRR/ARR', () => {
    const lines = [{ quantity: '1', unitPrice: '100' }]; const r = periodRange('2026-01-15', 'monthly', 1, '2026-02-20');
    expect(r).toMatchObject({ start: '2026-02-15', end: '2026-02-20', fullEnd: '2026-03-14', partial: true }); expect(periodAmount(lines, r)).toBe('21.43');
    expect(periodAmount(lines, periodRange('2026-01-15', 'monthly', 0, '2026-02-20'))).toBe('100.00');
    expect(mrr([{ quantity: '3', unitPrice: '100' }], 'quarterly')).toBe('100.00'); expect(arr([{ quantity: '3', unitPrice: '100' }], 'quarterly')).toBe('1200.00'); expect(arr(lines, 'annual')).toBe('100.00');
  });
  it('escalates prices, renews and checks the window and states', () => {
    expect(escalate('100', '3.5')).toBe('103.5000'); expect(escalate('19.99', '3')).toBe('20.5897');
    expect(renewedEnd('2026-12-31', 12)).toBe('2027-12-31'); expect(renewedEnd('2026-01-14', 1)).toBe('2026-02-14');
    expect(renewalOpen('2026-12-31', 30, '2026-12-01')).toBe(true); expect(renewalOpen('2026-12-31', 30, '2026-11-30')).toBe(false);
    expect(canMove('draft', 'active')).toBe(true); expect(canMove('cancelled', 'active')).toBe(false); expect(canMove('draft', 'cancelled')).toBe(false);
  });
});

describe('Contracts API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, c1: string, c2: string, cust: string, rev: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const msg = (r: { body: { error: { message: string } } }) => r.body.error.message;
  const lines = [{ description: 'Support plan', quantity: '2', unitPrice: '500' }, { description: 'Hosting', quantity: '1', unitPrice: '200' }];
  const mk = async (o: object = {}) => (await api('post', 'ctr/contracts', { name: 'Managed services', customerId: cust, startDate: '2026-01-01', endDate: '2026-03-31', billingPeriod: 'monthly', revenueAccountId: rev, lines, ...o }).expect(201)).body;
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'K1', name: 'Ctr One' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'K2', name: 'Ctr Two' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    rev = (await api('get', 'gl/accounts').expect(200)).body.find((a: { code: string }) => a.code === '4100').id;
    cust = (await api('post', 'parties', { code: 'C1', legalName: 'Subscriber Inc', isCustomer: true }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('validates and edits drafts', async () => {
    await api('post', 'ctr/contracts', { name: 'x', customerId: cust, startDate: '2026-02-01', endDate: '2026-01-01', billingPeriod: 'monthly', lines }).expect(400);
    await api('post', 'ctr/contracts', { name: 'x', customerId: cust, startDate: '2026-01-01', endDate: '2026-02-01', billingPeriod: 'weekly', lines }).expect(400);
    await api('post', 'ctr/contracts', { name: 'x', customerId: cust, startDate: '2026-01-01', endDate: '2026-02-01', billingPeriod: 'monthly', lines: [] }).expect(400);
    const d = await mk({ revenueAccountId: null }); expect(d).toMatchObject({ number: 'CT-0001', status: 'draft', mrr: '1200.00', arr: '14400.00' });
    await api('post', `ctr/contracts/${d.id}/activate`).expect(400); // revenue account missing
    await api('put', `ctr/contracts/${d.id}`, { version: 99, name: 'z' }).expect(409);
    const u = (await api('put', `ctr/contracts/${d.id}`, { version: d.version, revenueAccountId: rev, lines: [{ description: 'Support plan', quantity: '1', unitPrice: '1500' }] }).expect(200)).body; expect(u.mrr).toBe('1500.00');
    await api('post', `ctr/contracts/${d.id}/bill`, { asOf: '2026-01-05' }).expect(409); // not active
    await api('post', `ctr/contracts/${d.id}/cancel`, { reason: 'x' }).expect(409); // drafts cannot be cancelled
    await api('get', `ctr/contracts/${d.id}`, undefined, admin, c2).expect(404);
  });
  it('bills due periods into draft AR invoices, idempotently, and expires the contract', async () => {
    const k = await mk(); await api('post', `ctr/contracts/${k.id}/activate`).expect(201);
    const r1 = (await api('post', 'ctr/run', { asOf: '2026-02-15' }).expect(201)).body; expect(r1.billed).toEqual([{ contract: k.number, invoices: 2, total: '2400.00' }]); expect(r1.errors).toEqual([]);
    expect((await api('post', 'ctr/run', { asOf: '2026-02-15' }).expect(201)).body.billed).toEqual([]);
    let d = (await api('get', `ctr/contracts/${k.id}`).expect(200)).body; expect(d.invoices.map((i: { period_start: string }) => i.period_start)).toEqual(['2026-01-01', '2026-02-01']); expect(d.nextBillDate).toBe('2026-03-01');
    const inv = (await api('get', `ar/documents/${d.invoices[0].ar_document_id}`).expect(200)).body; expect(inv).toMatchObject({ customer_id: cust, status: 'draft' }); expect(Number(inv.subtotal)).toBe(1200); expect(inv.lines).toHaveLength(2);
    const r2 = (await api('post', 'ctr/run', { asOf: '2026-04-05' }).expect(201)).body; expect(r2.billed[0]).toMatchObject({ invoices: 1, total: '1200.00' }); expect(r2.expired).toEqual([k.number]);
    d = (await api('get', `ctr/contracts/${k.id}`).expect(200)).body; expect(d.status).toBe('expired'); expect(d.events.map((e: { type: string }) => e.type)).toEqual(['created', 'activated', 'billed', 'billed', 'billed', 'expired']);
    await api('post', `ctr/contracts/${k.id}/renew`, {}).expect(409);
  });
  it('prorates a short final period', async () => {
    const k = await mk({ name: 'Short', startDate: '2026-01-15', endDate: '2026-02-20', lines: [{ description: 'Licence', quantity: '1', unitPrice: '100' }] }); await api('post', `ctr/contracts/${k.id}/activate`).expect(201);
    const b = (await api('post', `ctr/contracts/${k.id}/bill`, { asOf: '2026-03-01' }).expect(201)).body; expect(b.map((x: { amount: string; periodStart: string }) => `${x.periodStart}:${x.amount}`)).toEqual(['2026-01-15:100.00', '2026-02-15:21.43']);
    const d = (await api('get', `ctr/contracts/${k.id}`).expect(200)).body; expect(d.invoices[1].prorated).toBe(true); expect(Number((await api('get', `ar/documents/${d.invoices[1].ar_document_id}`).expect(200)).body.subtotal)).toBe(21.43);
  });
  it('renews manually inside the window with price escalation', async () => {
    const k = await mk({ name: 'Annual', startDate: '2026-01-01', endDate: '2026-12-31', billingPeriod: 'annual', noticeDays: 30, escalatorPct: '5', renewalMonths: 12 }); await api('post', `ctr/contracts/${k.id}/activate`).expect(201);
    expect(msg(await api('post', `ctr/contracts/${k.id}/renew`, { asOf: '2026-10-01' }).expect(409))).toMatch(/window opens 30 days/);
    const r = (await api('post', `ctr/contracts/${k.id}/renew`, { asOf: '2026-12-05' }).expect(201)).body; expect(r).toMatchObject({ end_date: '2027-12-31', renewals: 1, mrr: '105.00' }); expect(r.lines[0].unitPrice).toBe('525.0000');
    expect(r.events.at(-1)).toMatchObject({ type: 'renewed', detail: { from: '2026-12-31', to: '2027-12-31', escalatorPct: '5.000' } });
  });
  it('auto-renews in the daily run, billing old periods at old prices first', async () => {
    const k = await mk({ name: 'Auto', autoRenew: true, escalatorPct: '10', renewalMonths: 3, lines: [{ description: 'Plan', quantity: '1', unitPrice: '1000' }] }); await api('post', `ctr/contracts/${k.id}/activate`).expect(201);
    const r = (await api('post', 'ctr/run', { asOf: '2026-04-02' }).expect(201)).body; expect(r.renewed).toEqual([k.number]); expect(r.billed.find((b: { contract: string }) => b.contract === k.number)).toEqual({ contract: k.number, invoices: 4, total: '4100.00' });
    const d = (await api('get', `ctr/contracts/${k.id}`).expect(200)).body; expect(d).toMatchObject({ status: 'active', end_date: '2026-06-30', renewals: 1 }); expect(d.invoices.map((i: { amount: string }) => i.amount)).toEqual(['1000.00', '1000.00', '1000.00', '1100.00']);
  });
  it('suspends, resumes and cancels with reasons; reports recurring revenue', async () => {
    const k = await mk({ name: 'Pausable', startDate: '2027-01-01', endDate: '2027-12-31' }); await api('post', `ctr/contracts/${k.id}/activate`).expect(201);
    await api('post', `ctr/contracts/${k.id}/suspend`, {}).expect(400);
    await api('post', `ctr/contracts/${k.id}/suspend`, { reason: 'Customer on hold' }).expect(201); await api('post', `ctr/contracts/${k.id}/bill`, { asOf: '2027-02-01' }).expect(409);
    expect((await api('post', 'ctr/run', { asOf: '2027-02-01' }).expect(201)).body.billed.map((b: { contract: string }) => b.contract)).not.toContain(k.number);
    await api('post', `ctr/contracts/${k.id}/resume`).expect(201);
    const s = (await api('get', 'ctr/summary').expect(200)).body; expect(s.active).toBe(3); expect(s.byStatus.expired).toBeGreaterThanOrEqual(1);
    await api('post', `ctr/contracts/${k.id}/cancel`, { reason: 'Churned' }).expect(201); await api('post', `ctr/contracts/${k.id}/activate`).expect(409);
    expect((await api('get', `ctr/contracts?status=cancelled`).expect(200)).body).toHaveLength(1);
    expect((await api('get', 'ctr/contracts', undefined, admin, c2).expect(200)).body).toEqual([]);
    await http().get('/api/v1/ctr/summary').set({ 'X-Company-Id': c1 }).expect(401);
  });
});
