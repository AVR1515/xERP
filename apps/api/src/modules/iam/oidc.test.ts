import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockOidc, type Tamper } from '../../testing/mock-oidc';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';

const PW = 'Another-Strong-Pw-1';
const SECRET = 'client-secret-123';

describe('OIDC sign-in', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let idp: Awaited<ReturnType<typeof startMockOidc>>;
  let admin: string;
  let providerId: string;
  let roleId: string;
  const http = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    idp = await startMockOidc('xerp-client', SECRET);
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    roleId = (await http().post('/api/v1/iam/roles').set(auth(admin)).send({ code: 'sso_default', name: 'SSO default' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${roleId}/permissions`).set(auth(admin)).send({ permissions: ['org.companies.read'] }).expect(200);
    const p = (await http().post('/api/v1/iam/auth-providers').set(auth(admin)).send({
      type: 'oidc', name: 'Contoso', secret: SECRET, autoProvision: true, defaultRoleId: roleId,
      config: { issuer: idp.issuer, clientId: 'xerp-client' },
    }).expect(201)).body;
    providerId = p.id;
  });
  afterAll(async () => { await idp.close(); await ctx.close(); });

  /** Runs start -> IdP -> callback and returns the redirect Location the browser would follow. */
  async function browserLogin(user: Parameters<typeof idp.authorize>[1], tamper: Tamper | null = null, id = providerId) {
    const start = await http().get(`/api/v1/auth/sso/${id}/start`).redirects(0).expect(302);
    idp.tamper = tamper;
    const callback = idp.authorize(start.headers.location!, user);
    const res = await http().get(`/api/v1/auth${callback.replace(/^\/api\/v1\/auth/, '')}`).redirects(0).expect(302);
    idp.tamper = null;
    return { location: res.headers.location as string, callback };
  }
  const codeOf = (loc: string) => new URL(loc).searchParams.get('sso_code');

  it('admin view never exposes the secret, and the secret is encrypted at rest', async () => {
    const list = (await http().get('/api/v1/iam/auth-providers').set(auth(admin)).expect(200)).body;
    expect(list[0].hasSecret).toBe(true);
    expect(JSON.stringify(list)).not.toContain(SECRET);
    expect((await ctx.pool.query('SELECT secret_enc FROM iam_auth_providers')).rows[0].secret_enc).not.toContain(SECRET);
    expect(JSON.stringify((await ctx.pool.query('SELECT before, after FROM audit_log')).rows)).not.toContain(SECRET);
    expect((await http().get('/api/v1/auth/providers').expect(200)).body).toEqual([{ id: providerId, type: 'oidc', name: 'Contoso' }]);
  });

  it('validates provider configuration and requires iam.auth.manage', async () => {
    await http().post('/api/v1/iam/auth-providers').set(auth(admin)).send({ type: 'oidc', name: 'X', secret: 's', config: { issuer: 'not-a-url', clientId: 'c' } }).expect(400);
    await http().post('/api/v1/iam/auth-providers').set(auth(admin)).send({ type: 'oidc', name: 'X', config: { issuer: idp.issuer, clientId: 'c' } }).expect(400); // no secret
    await http().get('/api/v1/iam/auth-providers').expect(401);
    await http().post('/api/v1/iam/users').set(auth(admin)).send({ email: 'plain@test.local', fullName: 'P', password: PW }).expect(201);
    const t = (await http().post('/api/v1/auth/login').send({ email: 'plain@test.local', password: PW }).expect(201)).body.accessToken;
    await http().get('/api/v1/iam/auth-providers').set(auth(t)).expect(403);
  });

  it('start builds a PKCE authorization request with state and nonce', async () => {
    const r = await http().get(`/api/v1/auth/sso/${providerId}/start?mode=json`).expect(200);
    const q = new URL(r.body.url).searchParams;
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('state')!.length).toBeGreaterThan(20);
    expect(q.get('nonce')!.length).toBeGreaterThan(20);
    expect(q.get('redirect_uri')).toBe('http://app.test/api/v1/auth/sso/callback');
    expect(q.get('scope')).toBe('openid email profile');
  });

  it('full flow provisions a password-less user, assigns the default role, and swaps a one-time code for tokens', async () => {
    const { location } = await browserLogin({ sub: 'u-100', email: 'Ana.Perez@Contoso.test', email_verified: true, name: 'Ana Pérez' });
    expect(location.startsWith('http://app.test/?sso_code=')).toBe(true);
    const code = codeOf(location)!;
    expect(location).not.toContain('accessToken');
    const tokens = (await http().post('/api/v1/auth/sso/exchange').send({ code }).expect(201)).body;
    const me = (await http().get('/api/v1/auth/me').set(auth(tokens.accessToken)).expect(200)).body;
    expect(me.email).toBe('Ana.Perez@Contoso.test');
    expect(me.fullName).toBe('Ana Pérez');
    expect(me.permissions).toEqual(['org.companies.read']);
    expect((await ctx.pool.query("SELECT password_hash FROM iam_users WHERE lower(email) = 'ana.perez@contoso.test'")).rows[0].password_hash).toBeNull();
    // no password sign-in for SSO-only accounts
    await http().post('/api/v1/auth/login').send({ email: 'ana.perez@contoso.test', password: PW }).expect(401);
    // the code is single use
    await http().post('/api/v1/auth/sso/exchange').send({ code }).expect(401);
  });

  it('the same subject maps to the same user on later logins', async () => {
    const before = (await ctx.pool.query('SELECT count(*)::int AS n FROM iam_users')).rows[0].n;
    const { location } = await browserLogin({ sub: 'u-100', email: 'changed.email@contoso.test', email_verified: true });
    const tokens = (await http().post('/api/v1/auth/sso/exchange').send({ code: codeOf(location) }).expect(201)).body;
    expect((await http().get('/api/v1/auth/me').set(auth(tokens.accessToken)).expect(200)).body.fullName).toBe('Ana Pérez');
    expect((await ctx.pool.query('SELECT count(*)::int AS n FROM iam_users')).rows[0].n).toBe(before);
  });

  it('a state value works exactly once', async () => {
    const { callback } = await browserLogin({ sub: 'u-101', email: 'once@contoso.test', email_verified: true });
    const replay = await http().get(`/api/v1/auth${callback.replace(/^\/api\/v1\/auth/, '')}`).redirects(0).expect(302);
    expect(replay.headers.location).toBe('http://app.test/?sso_error=denied');
  });

  it.each<Tamper>(['badSignature', 'wrongAudience', 'wrongNonce', 'expired', 'wrongIssuer', 'noIdToken'])('rejects a forged or invalid ID token: %s', async (t) => {
    const before = (await ctx.pool.query('SELECT count(*)::int AS n FROM iam_users')).rows[0].n;
    const { location } = await browserLogin({ sub: `evil-${t}`, email: `evil-${t}@contoso.test`, email_verified: true }, t);
    expect(location).toBe('http://app.test/?sso_error=denied');
    expect((await ctx.pool.query('SELECT count(*)::int AS n FROM iam_users')).rows[0].n).toBe(before);
  });

  it('never links to an existing local account on an unverified or untrusted email', async () => {
    await http().post('/api/v1/iam/users').set(auth(admin)).send({ email: 'victim@test.local', fullName: 'Victim', password: PW }).expect(201);
    // trustEmail is off: refused even with a verified email
    expect((await browserLogin({ sub: 'attacker-1', email: 'victim@test.local', email_verified: true })).location).toContain('sso_error=denied');
    await http().patch(`/api/v1/iam/auth-providers/${providerId}`).set(auth(admin)).send({ config: { issuer: idp.issuer, clientId: 'xerp-client', trustEmail: true }, version: 1 }).expect(200);
    // trusted but unverified email: still refused
    expect((await browserLogin({ sub: 'attacker-2', email: 'victim@test.local', email_verified: false })).location).toContain('sso_error=denied');
    // trusted and verified: linked
    const ok = await browserLogin({ sub: 'victim-sub', email: 'victim@test.local', email_verified: true });
    const tokens = (await http().post('/api/v1/auth/sso/exchange').send({ code: codeOf(ok.location) }).expect(201)).body;
    expect((await http().get('/api/v1/auth/me').set(auth(tokens.accessToken)).expect(200)).body.email).toBe('victim@test.local');
    expect((await ctx.pool.query("SELECT 1 FROM audit_log WHERE action = 'link_identity'")).rowCount).toBeGreaterThan(0);
  });

  it('refuses unknown users when auto-provisioning is off, and disabled users always', async () => {
    const cur = (await http().get('/api/v1/iam/auth-providers').set(auth(admin)).expect(200)).body[0];
    await http().patch(`/api/v1/iam/auth-providers/${providerId}`).set(auth(admin)).send({ autoProvision: false, version: cur.version }).expect(200);
    expect((await browserLogin({ sub: 'stranger', email: 'stranger@contoso.test', email_verified: true })).location).toContain('sso_error=denied');
    const u = (await ctx.pool.query("SELECT id, version FROM iam_users WHERE email = 'victim@test.local'")).rows[0];
    await http().patch(`/api/v1/iam/users/${u.id}`).set(auth(admin)).send({ status: 'disabled', version: u.version }).expect(200);
    expect((await browserLogin({ sub: 'victim-sub', email: 'victim@test.local', email_verified: true })).location).toContain('sso_error=denied');
  });

  it('disabled providers cannot be started and unknown ones 404', async () => {
    const cur = (await http().get('/api/v1/iam/auth-providers').set(auth(admin)).expect(200)).body[0];
    await http().patch(`/api/v1/iam/auth-providers/${providerId}`).set(auth(admin)).send({ enabled: false, version: cur.version }).expect(200);
    await http().get(`/api/v1/auth/sso/${providerId}/start`).redirects(0).expect(404);
    expect((await http().get('/api/v1/auth/providers').expect(200)).body).toEqual([]);
    await http().get('/api/v1/auth/sso/00000000-0000-4000-8000-000000000000/start').redirects(0).expect(404);
  });

  it('failed logins are audited with the provider', async () => {
    const rows = (await ctx.pool.query("SELECT after FROM audit_log WHERE action = 'login_failed' AND after->>'provider' = 'Contoso'")).rows;
    expect(rows.length).toBeGreaterThan(5);
  });
});
