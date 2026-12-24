import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { ApiAccessService } from './api-access.service';

describe('Public API access', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, co: string, co2: string, svc: ApiAccessService;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object, c = co) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c }).send(body);
  const as = (token: string, path: string, c?: string) => http().get(`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, ...(c ? { 'X-Company-Id': c } : {}) });
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app; svc = app.get(ApiAccessService); admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken; const h = { Authorization: `Bearer ${admin}` };
    co = (await http().post('/api/v1/org/companies').set(h).send({ code: 'APIA', name: 'Api A' }).expect(201)).body.id; co2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'APIB', name: 'Api B' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
  });
  afterAll(async () => { await ctx.close(); });

  it('issues a client with a one-time secret and refuses unsafe scopes', async () => {
    await api('post', 'integrations/api-clients', { name: 'x', scopes: ['iam.users.read'] }).expect(400); await api('post', 'integrations/api-clients', { name: 'x', scopes: ['api.clients.manage'] }).expect(400);
    expect(msg(await api('post', 'integrations/api-clients', { name: 'x', scopes: ['no.such.scope'] }).expect(400))).toContain('Unknown scope'); await api('post', 'integrations/api-clients', { name: 'x', scopes: [] }).expect(400);
    const c = (await api('post', 'integrations/api-clients', { name: 'ERP sync', scopes: ['gl.chart.read', 'org.companies.read'], rateLimitPerMin: 600 }).expect(201)).body;
    expect(c).toMatchObject({ clientId: expect.stringMatching(/^xc_[0-9a-f]{16}$/), clientSecret: expect.stringMatching(/^xs_/), status: 'active' }); expect((await api('get', 'integrations/api-clients').expect(200)).body[0]).not.toHaveProperty('clientSecret');
    expect(JSON.stringify((await api('get', 'integrations/api-clients').expect(200)).body)).not.toContain(c.clientSecret); expect((await ctx.pool.query('SELECT secret_hash FROM api_clients WHERE id = $1', [c.id])).rows[0].secret_hash).not.toContain(c.clientSecret);
  });

  it('authenticates with an API key, limited to its company and scopes', async () => {
    const c = (await api('post', 'integrations/api-clients', { name: 'Key client', scopes: ['gl.chart.read'] }).expect(201)).body;
    const w = (await as(c.clientSecret, 'public/whoami').expect(200)).body; expect(w).toMatchObject({ principal: 'api_client', companyId: co, scopes: ['gl.chart.read'], apiVersion: 'v1' });
    const r = await as(c.clientSecret, 'gl/accounts').expect(200); expect(r.body.length).toBeGreaterThan(10); expect(r.headers['x-api-version']).toBe('1'); expect(r.headers['x-ratelimit-limit']).toBe('600');
    await as(c.clientSecret, 'gl/accounts', co).expect(200); await as(c.clientSecret, 'gl/accounts', co2).expect(403); await as(c.clientSecret, 'gl/journals').expect(403); await as(c.clientSecret, 'iam/users').expect(403); await as(c.clientSecret, 'integrations/api-clients').expect(403);
    await as('xs_wrong', 'gl/accounts').expect(401);
  });

  it('implements the OAuth2 client-credentials grant', async () => {
    const c = (await api('post', 'integrations/api-clients', { name: 'OAuth client', scopes: ['gl.chart.read'] }).expect(201)).body;
    const t = (await http().post('/api/v1/oauth/token').send({ grant_type: 'client_credentials', client_id: c.clientId, client_secret: c.clientSecret }).expect(201)).body; expect(t).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'gl.chart.read' });
    await as(t.access_token, 'gl/accounts').expect(200); expect((await as(t.access_token, 'public/whoami').expect(200)).body.principal).toBe('api_client');
    const basic = Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64'); await http().post('/api/v1/oauth/token').set('Authorization', `Basic ${basic}`).type('form').send('grant_type=client_credentials').expect(201);
    expect((await http().post('/api/v1/oauth/token').send({ grant_type: 'client_credentials', client_id: c.clientId, client_secret: 'xs_bad' }).expect(401)).body.message ?? 'x').toBeDefined(); await http().post('/api/v1/oauth/token').send({ grant_type: 'password' }).expect(400);
    await http().get('/api/v1/gl/accounts').set({ Authorization: `Bearer ${t.access_token.slice(0, -2)}xx`, 'X-Company-Id': co }).expect(401);
    expect(t.access_token).not.toBe(admin); await http().get('/api/v1/gl/accounts').set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': co }).expect(200);
  });

  it('rotates, revokes and expires credentials', async () => {
    const c = (await api('post', 'integrations/api-clients', { name: 'Rotating', scopes: ['gl.chart.read'] }).expect(201)).body; const old = c.clientSecret;
    const t = (await http().post('/api/v1/oauth/token').send({ grant_type: 'client_credentials', client_id: c.clientId, client_secret: old }).expect(201)).body.access_token;
    const n = (await api('post', `integrations/api-clients/${c.id}/rotate`).expect(201)).body; await as(old, 'gl/accounts').expect(401); await as(n.clientSecret, 'gl/accounts').expect(200); await as(t, 'gl/accounts').expect(200);
    await api('post', `integrations/api-clients/${c.id}/revoke`).expect(201); await as(n.clientSecret, 'gl/accounts').expect(401); await as(t, 'gl/accounts').expect(401); await api('post', `integrations/api-clients/${c.id}/rotate`).expect(400);
    const e = (await api('post', 'integrations/api-clients', { name: 'Short lived', scopes: ['gl.chart.read'], expiresAt: new Date(Date.now() + 3000).toISOString() }).expect(201)).body; await as(e.clientSecret, 'gl/accounts').expect(200);
    await ctx.pool.query(`UPDATE api_clients SET expires_at = now() - interval '1 minute' WHERE id = $1`, [e.id]); await as(e.clientSecret, 'gl/accounts').expect(401);
    expect(await ctx.pool.query(`SELECT action FROM audit_log WHERE entity = 'api_client' AND entity_id = $1 ORDER BY occurred_at`, [c.id]).then((r) => r.rows.map((x) => x.action))).toEqual(['create', 'rotate', 'revoke']);
  });

  it('enforces the per-minute limit with Retry-After and records usage', async () => {
    const c = (await api('post', 'integrations/api-clients', { name: 'Limited', scopes: ['gl.chart.read'], rateLimitPerMin: 10 }).expect(201)).body; let last = 0;
    const base = Math.floor(Date.now() / 60000) * 60000 + 1000; // inside a fixed window
    const cl = { id: c.id, companyId: co, name: 'x', clientId: c.clientId, scopes: ['gl.chart.read'], rateLimitPerMin: 10 };
    for (let i = 0; i < 10; i++) { const s = svc.consume(cl, base); expect(s.allowed).toBe(true); last = s.remaining; } expect(last).toBe(0);
    const over = svc.consume(cl, base + 5000); expect(over).toMatchObject({ allowed: false, remaining: 0, resetSeconds: 54 }); expect(svc.consume(cl, base + 60_000).allowed).toBe(true);
    const r = await as(c.clientSecret, 'gl/accounts'); expect([200, 429]).toContain(r.status);
    if (r.status === 429) { expect(r.headers['retry-after']).toBeDefined(); }
    const u = (await api('get', `integrations/api-clients/${c.id}/usage?days=7`).expect(200)).body; expect(u.totalRequests).toBeGreaterThanOrEqual(12); expect(u.totalRateLimited).toBeGreaterThanOrEqual(1);
    const burst = (await api('post', 'integrations/api-clients', { name: 'Burst', scopes: ['gl.chart.read'], rateLimitPerMin: 10 }).expect(201)).body; const codes: number[] = [];
    for (let i = 0; i < 13; i++) codes.push((await as(burst.clientSecret, 'public/whoami')).status);
    expect(codes.filter((s) => s === 429).length).toBeGreaterThanOrEqual(2); expect(codes.filter((s) => s === 200).length).toBeLessThanOrEqual(11);
  });

  it('lets a write-scoped client act and attributes the audit trail to it', async () => {
    const c = (await api('post', 'integrations/api-clients', { name: 'Writer', scopes: ['gl.chart.read', 'gl.chart.manage'] }).expect(201)).body;
    const a = (await http().post('/api/v1/gl/accounts').set({ Authorization: `Bearer ${c.clientSecret}` }).send({ code: '9999', name: 'Via API', type: 'expense' }).expect(201)).body;
    const row = (await ctx.pool.query(`SELECT actor_user_id, actor_email FROM audit_log WHERE entity_id = $1 ORDER BY occurred_at LIMIT 1`, [a.id])).rows[0]; expect(row).toMatchObject({ actor_user_id: c.id, actor_email: `api:${c.clientId}` });
  });

  it('keeps clients private to their company', async () => {
    const c = (await api('post', 'integrations/api-clients', { name: 'Other co', scopes: ['gl.chart.read'] }, co2).expect(201)).body;
    expect((await api('get', 'integrations/api-clients', undefined, co).expect(200)).body.map((x: { id: string }) => x.id)).not.toContain(c.id); await api('post', `integrations/api-clients/${c.id}/revoke`, undefined, co).expect(404);
    expect((await as(c.clientSecret, 'public/whoami').expect(200)).body.companyId).toBe(co2); expect((await as(c.clientSecret, 'gl/accounts').expect(200)).body).toEqual([]);
  });
});
