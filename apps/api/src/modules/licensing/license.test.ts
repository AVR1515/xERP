import { generateKeyPairSync } from 'node:crypto';
import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { LicenseGuard, RequireModule } from './license.guard';
import { LicenseService } from './license.service';
import { parsePublicKey, signLicense, stateFor, verifyLicense, type LicensePayload } from './license';

const vendor = generateKeyPairSync('ed25519');
const attacker = generateKeyPairSync('ed25519');
const pem = (k: { export(o: object): string | Buffer }, t: 'spki' | 'pkcs8') => k.export({ type: t, format: 'pem' }) as string;
const PUB = pem(vendor.publicKey, 'spki');
const lic = (o: Partial<LicensePayload> = {}): LicensePayload => ({ v: 1, id: 'LIC-1', customer: 'ACME', modules: ['gl'], maxUsers: 5, maxCompanies: 2, issuedAt: '2026-01-01', expiresAt: '2999-12-31', ...o });
const sign = (o?: Partial<LicensePayload>, key = vendor.privateKey) => signLicense(lic(o), pem(key, 'pkcs8'));

describe('licence format', () => {
  const key = parsePublicKey(PUB);
  it('verifies genuine licences and rejects tampering', () => {
    const t = sign();
    expect(verifyLicense(t, key)).toMatchObject({ ok: true, payload: { customer: 'ACME' } });
    expect(verifyLicense(sign({}, attacker.privateKey), key)).toMatchObject({ ok: false });
    const [body, sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ ...lic(), maxUsers: 9999 })).toString('base64url');
    expect(verifyLicense(`${forged}.${sig}`, key)).toMatchObject({ ok: false });
    expect(verifyLicense(`${body}`, key)).toMatchObject({ ok: false });
    expect(verifyLicense('garbage.garbage', key)).toMatchObject({ ok: false });
  });
  it('computes validity and grace', () => {
    const p = lic({ expiresAt: '2026-06-30', graceDays: 10 });
    expect(stateFor(p, '2026-06-30')).toBe('valid');
    expect(stateFor(p, '2026-07-10')).toBe('grace');
    expect(stateFor(p, '2026-07-11')).toBe('expired');
  });
});

describe('licensing in the running API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let admin: string;
  const http = () => request(app.getHttpServer());
  const h = () => ({ Authorization: `Bearer ${admin}` });
  const install = (token: string) => http().post('/api/v1/license').set(h()).send({ token });

  beforeAll(async () => {
    process.env.LICENSE_PUBLIC_KEY = PUB;
    ctx = await createTestApp();
    app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
  });
  afterAll(async () => { delete process.env.LICENSE_PUBLIC_KEY; await ctx.close(); });

  it('runs in evaluation mode without a licence: core works, licensed modules are locked', async () => {
    const s = (await http().get('/api/v1/license').set(h()).expect(200)).body;
    expect(s).toMatchObject({ state: 'evaluation', modules: [], maxUsers: 25 });
    expect((await http().get('/api/v1/license/modules').set(h()).expect(200)).body.modules).toEqual([]);
    await http().get('/api/v1/org/companies').set(h()).expect(200);
  });

  it('rejects forged, foreign and expired licences', async () => {
    await install(sign({}, attacker.privateKey)).expect(400);
    await install('not-a-licence-but-long-enough').expect(400);
    await install(sign({ expiresAt: '2020-01-01', graceDays: 1 })).expect(400);
    expect((await http().get('/api/v1/license').set(h()).expect(200)).body.state).toBe('evaluation');
  });

  it('applies an installed licence: modules, user and company caps', async () => {
    const s = (await install(sign({ modules: ['gl', 'ap'], maxUsers: 2, maxCompanies: 1 })).expect(201)).body;
    expect(s).toMatchObject({ state: 'valid', customer: 'ACME', modules: ['gl', 'ap'], maxUsers: 2, maxCompanies: 1 });
    expect((await http().get('/api/v1/license/modules').set(h()).expect(200)).body.modules).toEqual(['gl', 'ap']);
    await http().post('/api/v1/org/companies').set(h()).send({ code: 'AA', name: 'Alpha' }).expect(201);
    await http().post('/api/v1/org/companies').set(h()).send({ code: 'BB', name: 'Beta' }).expect(409);
    const u = (await http().post('/api/v1/iam/users').set(h()).send({ email: 'one@test.local', fullName: 'One', password: 'User-Password-123' }).expect(201)).body;
    await http().post('/api/v1/iam/users').set(h()).send({ email: 'two@test.local', fullName: 'Two', password: 'User-Password-123' }).expect(409); // admin + one = 2 users
    // disabling frees a seat; re-enabling needs one
    const dis = (await http().patch(`/api/v1/iam/users/${u.id}`).set(h()).send({ status: 'disabled', version: u.version }).expect(200)).body;
    await http().post('/api/v1/iam/users').set(h()).send({ email: 'two@test.local', fullName: 'Two', password: 'User-Password-123' }).expect(201);
    await http().patch(`/api/v1/iam/users/${u.id}`).set(h()).send({ status: 'active', version: dis.version }).expect(409);
    // a licence smaller than current usage cannot be installed
    await install(sign({ id: 'LIC-2', maxUsers: 1 })).expect(409);
  });

  it('guards routes by licensed module and when the licence lapses', async () => {
    const guard = app.get(LicenseService);
    class Licensed { handler() { return 1; } }
    RequireModule('gl')(Licensed);
    class Unlicensed { handler() { return 1; } }
    RequireModule('hcm')(Unlicensed);
    const run = (cls: { prototype: { handler(): number } } & (new () => unknown)) => new LicenseGuard(new Reflector(), guard)
      .canActivate({ getHandler: () => cls.prototype.handler, getClass: () => cls } as unknown as ExecutionContext);
    await expect(run(Licensed)).resolves.toBe(true);
    await expect(run(Unlicensed)).rejects.toThrow(/not included/);
    await expect(guard.assertModule('gl')).resolves.toBeUndefined();
    await expect(guard.assertModule('hcm')).rejects.toThrow(/not included/);
    await expect(guard.assertModule('iam')).resolves.toBeUndefined(); // core modules never need a licence entry
    // expiry beyond grace locks modules and user changes
    await ctx.pool.query("UPDATE lic_license SET token = $1 WHERE active", [sign({ modules: ['gl'], maxUsers: 5, maxCompanies: 5, expiresAt: '2020-01-01', graceDays: 5 })]);
    (guard as unknown as { cache?: unknown }).cache = undefined;
    const s = (await http().get('/api/v1/license').set(h()).expect(200)).body;
    expect(s.state).toBe('expired');
    expect(s.modules).toEqual([]);
    await http().post('/api/v1/iam/users').set(h()).send({ email: 'x@test.local', fullName: 'X', password: 'User-Password-123' }).expect(403);
    // grace keeps working
    await ctx.pool.query("UPDATE lic_license SET token = $1 WHERE active", [sign({ modules: ['gl'], maxUsers: 5, maxCompanies: 5, expiresAt: new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10), graceDays: 30 })]);
    (guard as unknown as { cache?: unknown }).cache = undefined;
    expect((await http().get('/api/v1/license').set(h()).expect(200)).body).toMatchObject({ state: 'grace', modules: ['gl'] });
  });

  it('detects a clock turned back', async () => {
    await ctx.pool.query("UPDATE lic_clock SET last_seen = now() + interval '10 days'");
    expect((await http().get('/api/v1/license').set(h()).expect(200)).body).toMatchObject({ state: 'invalid', modules: [] });
  });
});
