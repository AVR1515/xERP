import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { addMinutes, canMove, covered, dueAt, pausedMinutesBetween, slaState, warrantyEnd } from './svc-rules';

describe('Service rules', () => {
  it('computes SLA due dates with paused time and states', () => {
    const created = new Date('2026-03-01T10:00:00Z'); const due = dueAt(created, 60, 30); expect(due.toISOString()).toBe('2026-03-01T11:30:00.000Z');
    expect(pausedMinutesBetween(new Date('2026-03-01T10:00:00Z'), new Date('2026-03-01T10:00:30Z'))).toBe(1);
    expect(slaState(created, due, new Date('2026-03-01T11:00:00Z'), new Date('2026-03-05T00:00:00Z'))).toBe('met'); expect(slaState(created, due, new Date('2026-03-01T12:00:00Z'), new Date('2026-03-05T00:00:00Z'))).toBe('met_late');
    expect(slaState(created, due, null, addMinutes(created, 30))).toBe('ok'); expect(slaState(created, due, null, addMinutes(created, 80))).toBe('at_risk'); expect(slaState(created, due, null, addMinutes(created, 100))).toBe('breached');
  });
  it('validates the ticket lifecycle', () => {
    expect(canMove('new', 'open')).toBe(true); expect(canMove('open', 'closed')).toBe(false); expect(canMove('resolved', 'open')).toBe(true); expect(canMove('closed', 'open')).toBe(false);
  });
  it('computes warranty coverage', () => {
    expect(warrantyEnd('2026-01-15', 12)).toBe('2027-01-14'); expect(warrantyEnd('2026-01-31', 1)).toBe('2026-02-27'); expect(warrantyEnd('2024-03-01', 24)).toBe('2026-02-28'); expect(warrantyEnd('2026-12-01', 1)).toBe('2026-12-31');
    const w = { status: 'active', startsOn: '2026-01-15', endsOn: '2027-01-14' }; expect(covered(w, '2027-01-14')).toBe(true); expect(covered(w, '2027-01-15')).toBe(false); expect(covered(w, '2026-01-14')).toBe(false); expect(covered({ ...w, status: 'void' }, '2026-06-01')).toBe(false);
  });
});

describe('Service API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, c1: string, c2: string, cust: string, other: string, prod: string, tk: { id: string; response_due_at: string; created_at: string };
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const msg = (r: { body: { error: { message: string } } }) => r.body.error.message;
  const today = new Date().toISOString().slice(0, 10);
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'S1', name: 'Svc One' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'S2', name: 'Svc Two' }).expect(201)).body.id;
    cust = (await api('post', 'parties', { code: 'C1', legalName: 'Customer One', isCustomer: true }).expect(201)).body.id;
    other = (await api('post', 'parties', { code: 'C2', legalName: 'Customer Two', isCustomer: true }).expect(201)).body.id;
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    prod = (await api('post', 'catalog/products', { sku: 'EBIKE', name: 'E-bike', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('seeds a standard SLA policy and accepts custom ones', async () => {
    const p = (await api('get', 'svc/sla-policies').expect(200)).body; expect(p).toHaveLength(1); expect(p[0]).toMatchObject({ name: 'Standard', is_default: true }); expect(p[0].targets).toHaveLength(4);
    const t = (pr: string, r: number, s: number) => ({ priority: pr, responseMinutes: r, resolveMinutes: s });
    await api('post', 'svc/sla-policies', { name: 'Bad', targets: [t('low', 5, 1), t('normal', 5, 10), t('high', 5, 10), t('urgent', 5, 10)] }).expect(400);
    await api('post', 'svc/sla-policies', { name: 'Gold', isDefault: true, targets: [t('low', 60, 600), t('normal', 30, 300), t('high', 15, 120), t('urgent', 5, 60)] }).expect(201);
    expect((await api('get', 'svc/sla-policies').expect(200)).body.filter((x: { is_default: boolean }) => x.is_default).map((x: { name: string }) => x.name)).toEqual(['Gold']);
    await api('post', 'svc/sla-policies', { name: 'Gold', targets: [t('low', 1, 1), t('normal', 1, 1), t('high', 1, 1), t('urgent', 1, 1)] }).expect(409);
    expect((await api('get', 'svc/sla-policies', undefined, admin, c2).expect(200)).body).toHaveLength(1); // c2 gets its own standard
  });
  it('registers warranties and checks coverage', async () => {
    const w = (await api('post', 'svc/warranties', { partyId: cust, productId: prod, serialNo: 'SN-100', startsOn: today, months: 12, terms: 'Parts and labor' }).expect(201)).body;
    expect(w).toMatchObject({ number: 'WR-00001', covered: true, serial_no: 'SN-100' });
    await api('post', 'svc/warranties', { partyId: cust, productId: prod, serialNo: 'sn-100', startsOn: today, months: 6 }).expect(409);
    const old = (await api('post', 'svc/warranties', { partyId: cust, productId: prod, serialNo: 'SN-OLD', startsOn: '2020-01-01', months: 12 }).expect(201)).body; expect(old.covered).toBe(false);
    expect((await api('get', 'svc/warranties?serial=sn-100').expect(200)).body).toHaveLength(1);
    await api('post', `svc/warranties/${old.id}/void`, { reason: 'Registered by mistake' }).expect(201); await api('post', `svc/warranties/${old.id}/void`, { reason: 'x' }).expect(409);
    (globalThis as { __w?: string }).__w = w.id;
  });
  it('opens tickets with SLA clocks, warranty flag and priority-based recalculation', async () => {
    const wid = (globalThis as { __w?: string }).__w!;
    await api('post', 'svc/tickets', { subject: 'Wrong owner', partyId: other, warrantyId: wid }).expect(400);
    tk = (await api('post', 'svc/tickets', { subject: 'Battery will not charge', description: 'Dead after 2 weeks', partyId: cust, warrantyId: wid, priority: 'high', channel: 'phone' }).expect(201)).body;
    expect(tk).toMatchObject({ number: 'TK-00001', status: 'new', in_warranty: true, product_id: prod, responseSla: 'ok', resolveSla: 'ok' });
    expect((new Date(tk.response_due_at).getTime() - new Date(tk.created_at).getTime()) / 60000).toBe(15); // Gold policy: high = 15 min
    const up = (await api('put', `svc/tickets/${tk.id}`, { priority: 'urgent' }).expect(200)).body; expect((new Date(up.resolve_due_at).getTime() - new Date(up.created_at).getTime()) / 60000).toBe(60);
    await api('post', 'svc/tickets', { subject: 'x', partyId: '019a0000-0000-7000-8000-000000000000' }).expect(400);
  });
  it('stops the response clock on the first public reply and pauses SLA while waiting for the customer', async () => {
    await api('post', `svc/tickets/${tk.id}/comments`, { body: 'Internal: check batch', internal: true }).expect(201);
    expect((await api('get', `svc/tickets/${tk.id}`).expect(200)).body.first_response_at).toBeNull();
    const r = (await api('post', `svc/tickets/${tk.id}/comments`, { body: 'We are looking into it' }).expect(201)).body; expect(r).toMatchObject({ status: 'open', responseSla: 'met' }); expect(r.comments).toHaveLength(2);
    const w = (await api('post', `svc/tickets/${tk.id}/status`, { status: 'waiting_customer' }).expect(201)).body; expect(w.paused_at).toBeTruthy();
    await ctx.pool.query(`UPDATE svc_tickets SET paused_at = now() - interval '90 minutes' WHERE id = $1`, [tk.id]); // pretend the customer took 90 minutes
    const back = (await api('post', `svc/tickets/${tk.id}/status`, { status: 'open' }).expect(201)).body;
    expect((new Date(back.resolve_due_at).getTime() - new Date(back.created_at).getTime()) / 60000).toBeGreaterThanOrEqual(150); // 60 min target + 90 paused
    await api('post', `svc/tickets/${tk.id}/status`, { status: 'closed' }).expect(409);
    expect(msg(await api('post', `svc/tickets/${tk.id}/status`, { status: 'resolved' }).expect(400))).toMatch(/resolution/);
    await api('post', `svc/tickets/${tk.id}/status`, { status: 'resolved', resolution: 'Replaced the charger' }).expect(201);
    expect((await api('post', `svc/tickets/${tk.id}/status`, { status: 'closed' }).expect(201)).body.status).toBe('closed');
    await api('post', `svc/tickets/${tk.id}/comments`, { body: 'late' }).expect(409);
    await expect(ctx.pool.query('DELETE FROM svc_ticket_comments')).rejects.toThrow(/append-only/);
    await api('get', `svc/tickets/${tk.id}`, undefined, admin, c2).expect(404);
  });
  it('flags breached tickets and reports SLA compliance', async () => {
    const t2 = (await api('post', 'svc/tickets', { subject: 'Slow ticket', partyId: cust, priority: 'low' }).expect(201)).body;
    await ctx.pool.query(`UPDATE svc_tickets SET created_at = now() - interval '3 days', response_due_at = now() - interval '2 days', resolve_due_at = now() - interval '1 day' WHERE id = $1`, [t2.id]);
    expect((await api('get', 'svc/tickets?breached=true').expect(200)).body.map((t: { number: string }) => t.number)).toEqual(['TK-00002']);
    const s = (await api('get', 'svc/summary').expect(200)).body; expect(s).toMatchObject({ open: 1, breached: 1, byPriority: { low: 1 } });
    expect(s.responseCompliance).toBe('100.0'); expect(s.resolveCompliance).toBe('100.0'); expect(s.avgResolutionHours).not.toBeNull();
  });
  it('manages the knowledge base with search, ratings and ticket links', async () => {
    const a = (await api('post', 'svc/articles', { title: 'Battery will not charge', body: 'Check the charger LED, then reset the BMS by holding the button 10 seconds.', category: 'E-bikes' }).expect(201)).body; expect(a).toMatchObject({ number: 'KB-0001', status: 'draft' });
    await api('post', `svc/articles/${a.id}/rate`, { helpful: true }).expect(404); // drafts cannot be rated
    await api('put', `svc/articles/${a.id}`, { status: 'published' }).expect(200);
    await api('post', 'svc/articles', { title: 'Tire pressure', body: 'Inflate to 50 psi.', publish: true }).expect(201);
    expect((await api('get', 'svc/articles?q=charger').expect(200)).body.map((x: { title: string }) => x.title)).toEqual(['Battery will not charge']);
    expect((await api('get', 'svc/articles?q=%25').expect(200)).body).toHaveLength(0); // wildcard characters are literal
    await api('post', `svc/articles/${a.id}/rate`, { helpful: true }).expect(201);
    const v = (await api('get', `svc/articles/${a.id}`).expect(200)).body; expect(v).toMatchObject({ helpful: 1, views: 1 });
    const t3 = (await api('post', 'svc/tickets', { subject: 'Charger issue 2', partyId: cust }).expect(201)).body;
    await api('post', `svc/tickets/${t3.id}/status`, { status: 'resolved', resolution: 'See KB-0001', articleId: a.id }).expect(201);
    expect((await api('get', `svc/tickets/${t3.id}`).expect(200)).body.article_id).toBe(a.id);
    await api('get', 'svc/articles', undefined, admin, c2).expect(200).then((r) => expect(r.body).toEqual([]));
    await http().get('/api/v1/svc/summary').set({ 'X-Company-Id': c1 }).expect(401);
  });
});
