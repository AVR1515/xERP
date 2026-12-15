import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { signAccessToken } from './tokens';

const GOOD_PW = 'Another-Strong-Pw-1';

describe('iam', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let admin: string;
  const http = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = (email: string, password: string) => http().post('/api/v1/auth/login').send({ email, password });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    admin = (await login(ADMIN_EMAIL, ADMIN_PASSWORD).expect(201)).body.accessToken;
  });
  afterAll(async () => ctx.close());

  it('bootstrapped admin can read /auth/me with every permission', async () => {
    const me = (await http().get('/api/v1/auth/me').set(auth(admin)).expect(200)).body;
    expect(me.email).toBe(ADMIN_EMAIL);
    expect(me.permissions).toContain('iam.users.create');
  });

  it('rejects missing, malformed and forged tokens', async () => {
    await http().get('/api/v1/auth/me').expect(401);
    await http().get('/api/v1/auth/me').set(auth('not-a-token')).expect(401);
    await http().get('/api/v1/auth/me').set(auth(signAccessToken('00000000-0000-0000-0000-000000000000', 'wrong-secret-wrong-secret-wrong-secret', 60))).expect(401);
  });

  it('login failure is generic and locks after 5 attempts', async () => {
    await http().post('/api/v1/users').send({}).expect(404);
    const u = (await http().post('/api/v1/iam/users').set(auth(admin)).send({ email: 'lock@test.local', fullName: 'Lock', password: GOOD_PW }).expect(201)).body;
    expect((await login('nobody@test.local', 'x').expect(401)).body.error.message).toBe('Invalid credentials');
    for (let i = 0; i < 5; i++) await login('lock@test.local', 'bad').expect(401);
    const locked = await login('lock@test.local', GOOD_PW).expect(401);
    expect(locked.body.error.message).toMatch(/locked/i);
    expect(u.email).toBe('lock@test.local');
  });

  it('enforces the password policy and unique emails', async () => {
    await http().post('/api/v1/iam/users').set(auth(admin)).send({ email: 'weak@test.local', fullName: 'W', password: 'short' }).expect(400);
    await http().post('/api/v1/iam/users').set(auth(admin)).send({ email: 'ADMIN@test.local', fullName: 'Dup', password: GOOD_PW }).expect(409);
  });

  it('rotates refresh tokens, detects reuse and supports logout', async () => {
    const t1 = (await login(ADMIN_EMAIL, ADMIN_PASSWORD).expect(201)).body;
    const t2 = (await http().post('/api/v1/auth/refresh').send({ refreshToken: t1.refreshToken }).expect(201)).body;
    expect(t2.refreshToken).not.toBe(t1.refreshToken);
    await http().post('/api/v1/auth/refresh').send({ refreshToken: t1.refreshToken }).expect(401); // reuse
    await http().post('/api/v1/auth/refresh').send({ refreshToken: t2.refreshToken }).expect(401); // family revoked
    const t3 = (await login(ADMIN_EMAIL, ADMIN_PASSWORD).expect(201)).body;
    await http().post('/api/v1/auth/logout').send({ refreshToken: t3.refreshToken }).expect(201);
    await http().post('/api/v1/auth/refresh').send({ refreshToken: t3.refreshToken }).expect(401);
  });

  describe('permission matrix', () => {
    let limited: string;
    let limitedUserId: string;
    let roleId: string;
    let someUserId: string;

    beforeAll(async () => {
      const role = (await http().post('/api/v1/iam/roles').set(auth(admin)).send({ code: 'viewer', name: 'Viewer' }).expect(201)).body;
      roleId = role.id;
      await http().put(`/api/v1/iam/roles/${roleId}/permissions`).set(auth(admin)).send({ permissions: ['iam.users.read'] }).expect(200);
      const u = (await http().post('/api/v1/iam/users').set(auth(admin)).send({ email: 'viewer@test.local', fullName: 'Viewer', password: GOOD_PW }).expect(201)).body;
      limitedUserId = u.id;
      someUserId = u.id;
      await http().put(`/api/v1/iam/users/${u.id}/roles`).set(auth(admin)).send({ roleIds: [roleId] }).expect(200);
      limited = (await login('viewer@test.local', GOOD_PW).expect(201)).body.accessToken;
    });

    const endpoints = (id: string, role: string) => [
      { m: 'get', url: '/api/v1/iam/users', body: undefined },
      { m: 'get', url: `/api/v1/iam/users/${id}`, body: undefined },
      { m: 'post', url: '/api/v1/iam/users', body: {} },
      { m: 'patch', url: `/api/v1/iam/users/${id}`, body: {} },
      { m: 'post', url: `/api/v1/iam/users/${id}/reset-password`, body: {} },
      { m: 'put', url: `/api/v1/iam/users/${id}/roles`, body: {} },
      { m: 'get', url: '/api/v1/iam/roles', body: undefined },
      { m: 'post', url: '/api/v1/iam/roles', body: {} },
      { m: 'put', url: `/api/v1/iam/roles/${role}/permissions`, body: {} },
      { m: 'get', url: '/api/v1/iam/permissions', body: undefined },
    ];
    // Allowed for the limited role (iam.users.read only).
    const allowed = new Set(['get /api/v1/iam/users', 'get /api/v1/iam/users/']);

    it('limited role gets 403 on every endpoint except the ones it holds; anonymous gets 401', async () => {
      for (const e of endpoints(someUserId, roleId)) {
        const key = `${e.m} ${e.url.replace(someUserId, '')}`;
        const anon = await (http() as never as Record<string, (u: string) => request.Test>)[e.m]!(e.url).send(e.body);
        expect(anon.status, `anon ${key}`).toBe(401);
        const res = await (http() as never as Record<string, (u: string) => request.Test>)[e.m]!(e.url).set(auth(limited)).send(e.body);
        if (allowed.has(key)) expect(res.status, key).toBe(200);
        else expect(res.status, key).toBe(403);
      }
    });

    it('admin passes authorization on every endpoint (400/404/409 are fine, never 401/403)', async () => {
      for (const e of endpoints(limitedUserId, roleId)) {
        const res = await (http() as never as Record<string, (u: string) => request.Test>)[e.m]!(e.url).set(auth(admin)).send(e.body);
        expect([401, 403], `${e.m} ${e.url}`).not.toContain(res.status);
      }
    });

    it('permission changes apply immediately and disabling a user blocks existing tokens', async () => {
      await http().get('/api/v1/iam/roles').set(auth(limited)).expect(403);
      await http().put(`/api/v1/iam/roles/${roleId}/permissions`).set(auth(admin)).send({ permissions: ['iam.users.read', 'iam.roles.read'] }).expect(200);
      await http().get('/api/v1/iam/roles').set(auth(limited)).expect(200);
      const user = (await http().get(`/api/v1/iam/users/${limitedUserId}`).set(auth(admin)).expect(200)).body;
      await http().patch(`/api/v1/iam/users/${limitedUserId}`).set(auth(admin)).send({ status: 'disabled', version: user.version }).expect(200);
      await http().get('/api/v1/iam/users').set(auth(limited)).expect(401);
    });

    it('optimistic locking rejects stale updates; system roles are immutable; unknown permissions rejected', async () => {
      const user = (await http().get(`/api/v1/iam/users/${limitedUserId}`).set(auth(admin)).expect(200)).body;
      await http().patch(`/api/v1/iam/users/${limitedUserId}`).set(auth(admin)).send({ fullName: 'New', version: user.version - 1 }).expect(409);
      const roles = (await http().get('/api/v1/iam/roles').set(auth(admin)).expect(200)).body;
      const sys = roles.find((r: { code: string }) => r.code === 'admin');
      await http().put(`/api/v1/iam/roles/${sys.id}/permissions`).set(auth(admin)).send({ permissions: [] }).expect(409);
      await http().put(`/api/v1/iam/roles/${roleId}/permissions`).set(auth(admin)).send({ permissions: ['nope.nope.nope'] }).expect(400);
    });
  });
});
