import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { totpCode } from './totp';

const PW = 'Another-Strong-Pw-1';

describe('two-factor authentication (TOTP)', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let admin: string;
  const http = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = (email: string, password: string) => http().post('/api/v1/auth/login').send({ email, password });
  const mfa = (mfaToken: string, body: object) => http().post('/api/v1/auth/login/mfa').send({ mfaToken, ...body });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    admin = (await login(ADMIN_EMAIL, ADMIN_PASSWORD).expect(201)).body.accessToken;
  });
  afterAll(async () => ctx.close());

  async function newUser(email: string) {
    const u = (await http().post('/api/v1/iam/users').set(auth(admin)).send({ email, fullName: email, password: PW }).expect(201)).body;
    const token = (await login(email, PW).expect(201)).body.accessToken as string;
    return { id: u.id as string, token };
  }

  async function enable(token: string) {
    const setup = (await http().post('/api/v1/auth/2fa/setup').set(auth(token)).expect(201)).body;
    expect(setup.otpauthUri).toMatch(/^otpauth:\/\/totp\/xERP:/);
    const res = await http().post('/api/v1/auth/2fa/enable').set(auth(token)).send({ code: totpCode(setup.secret) }).expect(201);
    return { secret: setup.secret as string, recoveryCodes: res.body.recoveryCodes as string[] };
  }

  it('enabling requires a valid code; it returns 10 recovery codes once', async () => {
    const { token } = await newUser('a@test.local');
    const setup = (await http().post('/api/v1/auth/2fa/setup').set(auth(token)).expect(201)).body;
    await http().post('/api/v1/auth/2fa/enable').set(auth(token)).send({ code: '000000' }).expect(400);
    const ok = (await http().post('/api/v1/auth/2fa/enable').set(auth(token)).send({ code: totpCode(setup.secret) }).expect(201)).body;
    expect(ok.recoveryCodes).toHaveLength(10);
    expect((await http().get('/api/v1/auth/me').set(auth(token)).expect(200)).body.twoFactorEnabled).toBe(true);
    await http().post('/api/v1/auth/2fa/setup').set(auth(token)).expect(409);
  });

  it('password login yields no session until the second factor is supplied', async () => {
    const { token } = await newUser('b@test.local');
    const { secret } = await enable(token);
    const first = (await login('b@test.local', PW).expect(201)).body;
    expect(first.mfaRequired).toBe(true);
    expect(first.accessToken).toBeUndefined();
    expect(first.refreshToken).toBeUndefined();
    // The mfa token is not an access token.
    await http().get('/api/v1/auth/me').set(auth(first.mfaToken)).expect(401);
    const done = (await mfa(first.mfaToken, { code: totpCode(secret, Date.now() + 30_000) }).expect(201)).body;
    await http().get('/api/v1/auth/me').set(auth(done.accessToken)).expect(200);
  });

  it('rejects wrong codes, bad tokens, and replay of a used code', async () => {
    const { token } = await newUser('c@test.local');
    const { secret } = await enable(token);
    const t1 = (await login('c@test.local', PW).expect(201)).body.mfaToken;
    await mfa(t1, { code: '123456' }).expect(401);
    await mfa('garbage', { code: totpCode(secret) }).expect(401);
    // enable() consumed the current step, so the same code cannot be reused; a later step works once.
    await mfa(t1, { code: totpCode(secret) }).expect(401);
    const later = totpCode(secret, Date.now() + 30_000);
    await mfa(t1, { code: later }).expect(201);
    const t2 = (await login('c@test.local', PW).expect(201)).body.mfaToken;
    await mfa(t2, { code: later }).expect(401); // replay
  });

  it('recovery codes work once each', async () => {
    const { token } = await newUser('d@test.local');
    const { recoveryCodes } = await enable(token);
    const t = () => login('d@test.local', PW).then((r) => r.body.mfaToken as string);
    await mfa(await t(), { recoveryCode: recoveryCodes[0] }).expect(201);
    await mfa(await t(), { recoveryCode: recoveryCodes[0] }).expect(401);
    await mfa(await t(), { recoveryCode: recoveryCodes[1]!.toUpperCase() }).expect(201);
  });

  it('wrong second factors lock the account like wrong passwords', async () => {
    const { token } = await newUser('e@test.local');
    const { secret } = await enable(token);
    const t = (await login('e@test.local', PW).expect(201)).body.mfaToken;
    for (let i = 0; i < 5; i++) await mfa(t, { code: '000000' }).expect(401);
    const locked = await mfa(t, { code: totpCode(secret, Date.now() + 30_000) }).expect(401);
    expect(locked.body.error.message).toMatch(/locked/i);
  });

  it('disabling needs the password and a valid code; admins can reset a lost device', async () => {
    const u = await newUser('f@test.local');
    const { secret } = await enable(u.token);
    await http().post('/api/v1/auth/2fa/disable').set(auth(u.token)).send({ code: totpCode(secret, Date.now() + 30_000) }).expect(401); // no password
    await http().post('/api/v1/auth/2fa/disable').set(auth(u.token)).send({ password: 'wrong-password-1A', code: totpCode(secret, Date.now() + 30_000) }).expect(401);
    await http().post('/api/v1/auth/2fa/disable').set(auth(u.token)).send({ password: PW, code: totpCode(secret, Date.now() + 30_000) }).expect(201);
    expect((await login('f@test.local', PW).expect(201)).body.accessToken).toBeTruthy();

    const g = await newUser('g@test.local');
    await enable(g.token);
    await http().post(`/api/v1/iam/users/${g.id}/reset-2fa`).set(auth(admin)).expect(201);
    expect((await login('g@test.local', PW).expect(201)).body.accessToken).toBeTruthy();
    await http().post(`/api/v1/iam/users/${g.id}/reset-2fa`).set(auth(g.token)).expect(403);
  });

  it('secrets are encrypted at rest, recovery codes hashed, and nothing leaks into the audit log', async () => {
    const { token } = await newUser('h@test.local');
    const { secret, recoveryCodes } = await enable(token);
    const row = (await ctx.pool.query("SELECT totp_secret_enc, totp_recovery_hashes FROM iam_users WHERE email = 'h@test.local'")).rows[0];
    expect(row.totp_secret_enc).not.toContain(secret);
    expect(JSON.stringify(row.totp_recovery_hashes)).not.toContain(recoveryCodes[0]);
    const audit = JSON.stringify((await ctx.pool.query('SELECT before, after FROM audit_log')).rows);
    expect(audit).not.toContain(secret);
    expect(audit).not.toContain(recoveryCodes[0]);
    expect((await ctx.pool.query("SELECT 1 FROM audit_log WHERE action = 'enable_2fa'")).rowCount).toBeGreaterThan(0);
  });
});
