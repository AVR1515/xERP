import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';

describe('Portal hub', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, co: string, co2: string, custA: string, custB: string, supp: string;
  const h = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, tok = admin, c = co) => h()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${tok}`, 'X-Company-Id': c }).send(body);
  const msg = (r: { body: { error: { message: unknown } } }) => JSON.stringify(r.body.error.message);
  const login = async (email: string, password: string) => (await h().post('/api/v1/auth/login').send({ email, password }).expect(201)).body.accessToken as string;
  const token = (url: string) => url.split('/').pop()!;
  const PW = 'Portal-Pass-12345';
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app; admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD); const au = { Authorization: `Bearer ${admin}` };
    co = (await h().post('/api/v1/org/companies').set(au).send({ code: 'PRTA', name: 'Portal Co' }).expect(201)).body.id; co2 = (await h().post('/api/v1/org/companies').set(au).send({ code: 'PRTB', name: 'Other Co' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard'); const accts = (await api('get', 'gl/accounts').expect(200)).body; const acct = (c: string) => accts.find((a: { code: string }) => a.code === c).id;
    await api('put', 'ar/settings', { controlAccountId: acct('1200') }).expect(200);
    custA = (await api('post', 'parties', { code: 'CA', legalName: 'Customer A', isCustomer: true }).expect(201)).body.id; custB = (await api('post', 'parties', { code: 'CB', legalName: 'Customer B', isCustomer: true }).expect(201)).body.id; supp = (await api('post', 'parties', { code: 'SU', legalName: 'Supplier S', isSupplier: true }).expect(201)).body.id;
    await ctx.pool.query(`INSERT INTO ar_documents (id, company_id, customer_id, kind, number, doc_date, gl_date, due_date, currency, status, subtotal, total, amount_applied) VALUES
      (gen_random_uuid(), $1, $2, 'invoice', 'INV-1', CURRENT_DATE - 60, CURRENT_DATE - 60, CURRENT_DATE - 30, 'USD', 'posted', 100, 100, 0), (gen_random_uuid(), $1, $2, 'invoice', 'INV-2', CURRENT_DATE, CURRENT_DATE, CURRENT_DATE + 30, 'USD', 'posted', 250.5, 250.5, 50),
      (gen_random_uuid(), $1, $2, 'invoice', 'INV-PAID', CURRENT_DATE, CURRENT_DATE, CURRENT_DATE, 'USD', 'posted', 10, 10, 10), (gen_random_uuid(), $1, $3, 'invoice', 'INV-B', CURRENT_DATE, CURRENT_DATE, CURRENT_DATE, 'USD', 'posted', 999, 999, 0)`, [co, custA, custB]);
  });
  afterAll(async () => { await ctx.close(); });

  it('invites a customer, who sets a password and sees only their own account', async () => {
    await api('post', 'portal/invitations', { kind: 'customer', partyId: supp, email: 'x@c.com', fullName: 'X' }).expect(400); await api('post', 'portal/invitations', { kind: 'customer', partyId: custA, email: ADMIN_EMAIL, fullName: 'X' }).expect(409);
    const inv = (await api('post', 'portal/invitations', { kind: 'customer', partyId: custA, email: 'Ana@CustA.com', fullName: 'Ana A' }).expect(201)).body; expect(inv.inviteUrl).toContain('/#/portal-invite/');
    expect((await ctx.pool.query(`SELECT to_email, body_text FROM platform_email_outbox WHERE to_email = 'ana@custa.com'`)).rows[0].body_text).toContain(inv.inviteUrl);
    expect((await ctx.pool.query('SELECT token_hash FROM portal_invitations WHERE id = $1', [inv.id])).rows[0].token_hash).not.toContain(token(inv.inviteUrl));
    expect((await h().get(`/api/v1/portal/invitations/public/${token(inv.inviteUrl)}`).expect(200)).body).toEqual({ company: 'Portal Co', party: 'Customer A', kind: 'customer', email: 'ana@custa.com', fullName: 'Ana A' });
    await h().get('/api/v1/portal/invitations/public/nope').expect(404); expect(msg(await h().post(`/api/v1/portal/invitations/public/${token(inv.inviteUrl)}/accept`).send({ password: 'short' }).expect(400))).toMatch(/assword/i);
    await h().post(`/api/v1/portal/invitations/public/${token(inv.inviteUrl)}/accept`).send({ password: PW }).expect(201); await h().post(`/api/v1/portal/invitations/public/${token(inv.inviteUrl)}/accept`).send({ password: PW }).expect(404);
    const ana = await login('ana@custa.com', PW);
    expect((await api('get', 'portal/hub', undefined, ana).expect(200)).body).toMatchObject({ portals: [{ kind: 'customer', party: 'Customer A', route: 'cportal' }], awaitingYourReply: 0 });
    const acc = (await api('get', 'portal/customer/account', undefined, ana).expect(200)).body; expect(acc.customer).toBe('Customer A'); expect(acc.openInvoices.map((i: { number: string }) => i.number)).toEqual(['INV-1', 'INV-2']);
    expect(acc.totals).toEqual({ open: '300.50', overdue: '100.00', unappliedPayments: '0.00', balance: '300.50' }); expect(acc.openInvoices[0].days_overdue).toBe(30);
    // boundaries: no ERP access, no supplier portal, no other company
    await api('get', 'parties', undefined, ana).expect(403); await api('get', 'portal/invitations', undefined, ana).expect(403); await api('get', 'proc/portal/rfqs', undefined, ana).expect(403); await api('get', 'portal/hub', undefined, ana, co2).expect(403);
    expect((await api('get', 'sales/portal/me', undefined, ana).expect(200)).body.name).toBe('Customer A');
    expect((await api('get', 'portal/accounts').expect(200)).body).toEqual([expect.objectContaining({ kind: 'customer', email: 'ana@custa.com', party: 'Customer A' })]);
  });

  it('invites a supplier and expires, revokes and replaces invitations', async () => {
    const i1 = (await api('post', 'portal/invitations', { kind: 'supplier', partyId: supp, email: 'sam@supp.com', fullName: 'Sam' }).expect(201)).body; const i2 = (await api('post', 'portal/invitations', { kind: 'supplier', partyId: supp, email: 'sam@supp.com', fullName: 'Sam' }).expect(201)).body;
    await h().get(`/api/v1/portal/invitations/public/${token(i1.inviteUrl)}`).expect(404); // replaced by the newer one
    await api('delete', `portal/invitations/${i2.id}`).expect(200); await api('delete', `portal/invitations/${i2.id}`).expect(404); await h().get(`/api/v1/portal/invitations/public/${token(i2.inviteUrl)}`).expect(404);
    const i3 = (await api('post', 'portal/invitations', { kind: 'supplier', partyId: supp, email: 'sam@supp.com', fullName: 'Sam' }).expect(201)).body; await ctx.pool.query(`UPDATE portal_invitations SET expires_at = now() - interval '1 minute' WHERE id = $1`, [i3.id]); await h().get(`/api/v1/portal/invitations/public/${token(i3.inviteUrl)}`).expect(404);
    expect((await api('get', 'portal/invitations').expect(200)).body.map((x: { status: string }) => x.status).sort()).toEqual(['accepted', 'expired', 'revoked', 'revoked']);
    const i4 = (await api('post', 'portal/invitations', { kind: 'supplier', partyId: supp, email: 'sam@supp.com', fullName: 'Sam' }).expect(201)).body; await h().post(`/api/v1/portal/invitations/public/${token(i4.inviteUrl)}/accept`).send({ password: PW }).expect(201);
    const sam = await login('sam@supp.com', PW); expect((await api('get', 'portal/hub', undefined, sam).expect(200)).body.portals).toEqual([{ kind: 'supplier', party: 'Supplier S', route: 'portal' }]); await api('get', 'portal/customer/account', undefined, sam).expect(403); await api('get', 'sales/portal/orders', undefined, sam).expect(403);
  });

  it('holds conversations between portal users and staff, scoped to the party', async () => {
    const ana = await login('ana@custa.com', PW), sam = await login('sam@supp.com', PW);
    const bi = (await api('post', 'portal/invitations', { kind: 'customer', partyId: custB, email: 'bo@custb.com', fullName: 'Bo' }).expect(201)).body; await h().post(`/api/v1/portal/invitations/public/${token(bi.inviteUrl)}/accept`).send({ password: PW }).expect(201); const bo = await login('bo@custb.com', PW);
    await api('post', 'portal/threads', { kind: 'supplier', subject: 'x', body: 'y' }, ana).expect(403);
    const t = (await api('post', 'portal/threads', { kind: 'customer', subject: 'Invoice INV-1 question', body: 'Can you resend it?' }, ana).expect(201)).body; expect(t).toMatchObject({ status: 'open', party: 'Customer A', messages: [{ side: 'portal', body: 'Can you resend it?' }] });
    await api('get', `portal/threads/${t.id}`, undefined, bo).expect(404); await api('post', `portal/threads/${t.id}/messages`, { body: 'hi' }, bo).expect(404); expect((await api('get', 'portal/threads', undefined, bo).expect(200)).body).toEqual([]); await api('get', `portal/threads/${t.id}`, undefined, sam).expect(404);
    await api('get', 'portal/inbox', undefined, ana).expect(403); const inbox = (await api('get', 'portal/inbox').expect(200)).body; expect(inbox[0]).toMatchObject({ id: t.id, party: 'Customer A', last_side: 'portal' });
    const r = (await api('post', `portal/inbox/${t.id}/reply`, { body: 'Sent just now.' }).expect(201)).body; expect(r.messages.map((m: { side: string }) => m.side)).toEqual(['portal', 'staff']); expect(r.last_side).toBe('staff');
    expect((await api('get', 'portal/hub', undefined, ana).expect(200)).body.awaitingYourReply).toBe(1); expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM platform_notifications WHERE type = 'portal.reply'`)).rows[0].n).toBe(1);
    expect((await api('post', `portal/threads/${t.id}/messages`, { body: 'Thanks!' }, ana).expect(201)).body.messages).toHaveLength(3); await api('post', `portal/inbox/${t.id}/reply`, { body: 'You are welcome', close: true }).expect(201);
    expect(msg(await api('post', `portal/threads/${t.id}/messages`, { body: 'again' }, ana).expect(409))).toContain('closed'); expect((await api('get', 'portal/inbox?status=open').expect(200)).body).toEqual([]);
  });

  it('deactivating an account cuts access immediately', async () => {
    const ana = await login('ana@custa.com', PW); const uid = (await ctx.pool.query(`SELECT id FROM iam_users WHERE email = 'ana@custa.com'`)).rows[0].id;
    await api('delete', `portal/accounts/${uid}`).expect(200); await api('get', 'portal/customer/account', undefined, ana).expect(403); await api('get', 'portal/hub', undefined, ana).expect(403); await api('delete', `portal/accounts/${uid}`).expect(404);
  });
});
