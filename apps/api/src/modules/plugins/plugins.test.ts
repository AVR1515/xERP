import type { INestApplication } from '@nestjs/common';
import { generateKeyPairSync, sign } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { NoCodeService } from '../nocode/nocode.service';
import { packageDigest } from './package';
import { DEFAULT_LIMITS, runSandboxed } from './sandbox';

const noHost = async () => { throw new Error('no host'); };
describe('sandbox', () => {
  it('runs async plugin code and returns JSON', async () => {
    const r = await runSandboxed(`exports.handle = async (e) => { const v = await xerp.kv.get('n'); xerp.log('hi', e.x); return { doubled: e.x * 2, v }; };`, { x: 21 }, async (n) => (n === 'kv.get' ? 7 : null));
    expect(r).toMatchObject({ ok: true, result: { doubled: 42, v: 7 }, logs: ['hi 21'] });
  });
  it('has no access to Node, the network or the host realm', async () => {
    const r = await runSandboxed(`exports.handle = async () => ({ p: typeof process, r: typeof require, f: typeof fetch, b: typeof Buffer, g: typeof globalThis.__host, h: typeof __h, ctor: (() => { try { return typeof this.constructor.constructor('return process')(); } catch (e) { return 'blocked'; } })(), frozen: Object.isFrozen(xerp) })`, {}, noHost);
    expect(r.ok).toBe(true); expect(r.result).toEqual({ p: 'undefined', r: 'undefined', f: 'undefined', b: 'undefined', g: 'undefined', h: 'undefined', ctor: expect.stringMatching(/undefined|blocked/), frozen: true });
  });
  it('stops runaway code, memory bombs and host-call floods', async () => {
    const fast = { ...DEFAULT_LIMITS, cpuMs: 150, wallMs: 2000 };
    const loop = await runSandboxed(`exports.handle = () => { while (true) {} }`, {}, noHost, fast); expect(loop).toMatchObject({ ok: false, timedOut: true });
    const mem = await runSandboxed(`exports.handle = () => { const a = []; while (true) a.push('x'.repeat(100000)); }`, {}, noHost, fast); expect(mem.ok).toBe(false);
    const flood = await runSandboxed(`exports.handle = async () => { for (let i = 0; i < 100; i++) await xerp.kv.get('k'); }`, {}, async () => 1, { ...DEFAULT_LIMITS, maxHostCalls: 10 }); expect(flood).toMatchObject({ ok: false, error: 'Too many host calls' });
    expect((await runSandboxed(`exports.handle = () => { throw new Error('boom'); }`, {}, noHost)).error).toBe('boom'); expect((await runSandboxed(`exports.x = 1`, {}, noHost)).error).toMatch(/handle/); expect((await runSandboxed(`this is not js`, {}, noHost)).ok).toBe(false);
  });
});

describe('Plugins API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, co: string, co2: string; let recv: { hits: string[]; url: string; host: string; close: () => void };
  const pub = generateKeyPairSync('ed25519'); const pem = pub.publicKey.export({ type: 'spki', format: 'pem' }) as string; const other = generateKeyPairSync('ed25519');
  const h = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'delete', path: string, body?: object, c = co) => h()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c }).send(body);
  const pkg = (manifest: Record<string, unknown>, code: string, key = pub.privateKey) => ({ manifest, code, signature: sign(null, Buffer.from(packageDigest(manifest, code)), key).toString('base64') });
  const licenseFor = (plugin: string, companyId: string, expires: string, key = pub.privateKey) => { const p = Buffer.from(JSON.stringify({ plugin, companyId, expires })).toString('base64url'); return `${p}.${sign(null, Buffer.from(p), key).toString('base64url')}`; };
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  beforeAll(async () => {
    process.env.OUTBOUND_ALLOW_PRIVATE = 'true'; ctx = await createTestApp(); app = ctx.app; admin = (await h().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken; const au = { Authorization: `Bearer ${admin}` };
    co = (await h().post('/api/v1/org/companies').set(au).send({ code: 'PLGA', name: 'Plug A' }).expect(201)).body.id; co2 = (await h().post('/api/v1/org/companies').set(au).send({ code: 'PLGB', name: 'Plug B' }).expect(201)).body.id;
    const hits: string[] = []; const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { hits.push(b); res.end('ok'); }); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); recv = { hits, url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/in`, host: '127.0.0.1', close: () => srv.close() };
    await api('post', 'plugins/publishers', { keyId: 'acme-labs', name: 'Acme Labs', publicKey: pem }).expect(201);
  });
  afterAll(async () => { recv.close(); delete process.env.OUTBOUND_ALLOW_PRIVATE; await ctx.close(); });

  it('installs only trusted, untampered packages and enforces the granted permissions', async () => {
    const m = { key: 'hello', name: 'Hello', version: '1.0.0', permissions: ['kv', 'notify'], publisher: 'acme-labs' }; const code = `exports.handle = async (e) => { const n = ((await xerp.kv.get('count')) || 0) + 1; await xerp.kv.set('count', n); await xerp.notify({ title: 'run ' + n }); return { n }; };`;
    await api('post', 'plugins/publishers', { keyId: 'bad', name: 'x', publicKey: 'nope-not-a-key-nope-not-a-key-nope-not-a-key' }).expect(400); await api('post', 'plugins/publishers', { keyId: 'acme-labs', name: 'dup', publicKey: pem }).expect(409);
    expect(msg(await api('post', 'plugins/install', { package: pkg({ ...m, publisher: 'stranger' }, code), grant: [] }).expect(400))).toContain('not trusted');
    expect(msg(await api('post', 'plugins/install', { package: pkg(m, code, other.privateKey), grant: [] }).expect(400))).toContain('signature'); expect(msg(await api('post', 'plugins/install', { package: { ...pkg(m, code), code: code + ' ' }, grant: [] }).expect(400))).toContain('signature');
    expect(msg(await api('post', 'plugins/install', { package: pkg(m, code), grant: ['http'] }).expect(400))).toContain('does not declare'); expect(msg(await api('post', 'plugins/install', { package: pkg({ ...m, permissions: ['http'] }, code), grant: [] }).expect(400))).toContain('hosts');
    expect(msg(await api('post', 'plugins/install', { package: { manifest: { key: 'x' }, code }, grant: [] }).expect(400))).toContain('Invalid manifest');
    const un = await api('post', 'plugins/install', { package: { manifest: { key: 'raw-one', name: 'Raw', version: '1.0.0' }, code }, grant: [] }).expect(400); expect(msg(un)).toContain('allowUnsigned');
    // granted nothing: the plugin runs but every privileged call is refused
    expect((await api('post', 'plugins/install', { package: pkg(m, code), grant: [] }).expect(201)).body).toMatchObject({ key: 'hello', signed: true, grantedPermissions: [], declaredPermissions: ['kv', 'notify'] });
    expect((await api('post', 'plugins/hello/invoke', { event: {} }).expect(201)).body).toMatchObject({ ok: false, error: 'Permission "kv" was not granted to this plugin' });
    await api('post', 'plugins/install', { package: pkg(m, code), grant: ['kv'] }).expect(409); const up = { ...m, version: '1.1.0' };
    expect((await api('post', 'plugins/install', { package: pkg(up, code), grant: ['kv', 'notify'] }).expect(201)).body).toMatchObject({ version: '1.1.0', grantedPermissions: ['kv', 'notify'] });
    expect((await api('post', 'plugins/hello/invoke', { event: { actor: ADMIN_EMAIL } }).expect(201)).body).toMatchObject({ ok: true, result: { n: 1 } }); expect((await api('post', 'plugins/hello/invoke', { event: { actor: ADMIN_EMAIL } }).expect(201)).body.result).toEqual({ n: 2 });
    expect((await ctx.pool.query(`SELECT title FROM platform_notifications WHERE type = 'plugin.notify' ORDER BY created_at`)).rows.map((r) => r.title)).toEqual(['[Hello] run 1', '[Hello] run 2']);
    await api('post', 'plugins/hello/disable').expect(201); await api('post', 'plugins/hello/invoke', {}).expect(409); await api('post', 'plugins/hello/enable').expect(201); expect((await api('get', 'plugins/hello/runs').expect(200)).body).toHaveLength(3);
    expect((await api('get', 'plugins', undefined, co2).expect(200)).body).toEqual([]); await api('post', 'plugins/hello/invoke', {}, co2).expect(404); await api('delete', 'plugins/publishers/acme-labs').expect(409);
  });

  it('limits http to declared hosts, runs from a rule, sets custom fields and uninstalls', async () => {
    const m = { key: 'pusher', name: 'Pusher', version: '1.0.0', permissions: ['http', 'customfields.write'], hosts: ['127.0.0.1'], publisher: 'acme-labs' };
    const code = `exports.handle = async (e) => { const r = await xerp.http.post(${JSON.stringify(recv.url)}, { party: e.after && e.after.legal_name }); await xerp.customFields.set(e.entity, e.entityId, 'tier', 'gold'); try { await xerp.http.post('https://evil.example.com/x', {}); } catch (x) { xerp.log(x.message); } return r; };`;
    await api('post', 'plugins/install', { package: pkg(m, code), grant: ['http', 'customfields.write'] }).expect(201); await api('post', 'custom-fields', { entityType: 'party', key: 'tier', label: 'Tier', type: 'text' }).expect(201);
    await api('post', 'nocode/rules', { name: 'Push VIPs', trigger: 'party.create', actions: [{ type: 'plugin', key: 'pusher' }] }).expect(201);
    const party = (await api('post', 'parties', { code: 'PL1', legalName: 'Plugged Corp', isCustomer: true }).expect(201)).body; expect(await app.get(NoCodeService).runPending()).toBe(1);
    expect(recv.hits.map((b) => JSON.parse(b))).toEqual([{ party: 'Plugged Corp' }]); expect((await api('get', `records/party/${party.id}/custom-fields`).expect(200)).body).toMatchObject({ tier: 'gold' });
    const run = (await api('get', 'plugins/pusher/runs').expect(200)).body[0]; expect(run).toMatchObject({ status: 'ok', trigger: 'rule' }); expect(run.logs[0]).toContain('not declared in the plugin manifest');
    await api('post', 'plugins/pusher/invoke', { event: {} }).expect(201); // no entity: custom field call fails inside the plugin, run is recorded as failed
    expect((await api('get', 'plugins/pusher/runs').expect(200)).body[0].status).toBe('failed');
    await api('delete', 'plugins/pusher').expect(200); await api('get', 'plugins/pusher/runs').expect(404); expect((await api('delete', 'plugins/publishers/acme-labs')).status).toBe(409);
  });

  it('requires a valid, unexpired license that matches plugin and company', async () => {
    const m = { key: 'premium', name: 'Premium', version: '1.0.0', permissions: [], publisher: 'acme-labs', licensed: true }; const code = `exports.handle = () => 'pro';`; const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(msg(await api('post', 'plugins/install', { package: pkg(m, code), grant: [] }).expect(400))).toContain('requires a license');
    expect(msg(await api('post', 'plugins/install', { package: pkg(m, code), grant: [], license: licenseFor('premium', co, future, other.privateKey) }).expect(400))).toContain('not valid');
    expect(msg(await api('post', 'plugins/install', { package: pkg(m, code), grant: [], license: licenseFor('premium', co2, future) }).expect(400))).toContain('another plugin or company'); expect(msg(await api('post', 'plugins/install', { package: pkg(m, code), grant: [], license: licenseFor('premium', co, '2020-01-01T00:00:00Z') }).expect(400))).toContain('expired');
    expect((await api('post', 'plugins/install', { package: pkg(m, code), grant: [], license: licenseFor('premium', co, future) }).expect(201)).body).toMatchObject({ licensed: true, licenseExpiresAt: expect.any(String) }); expect((await api('post', 'plugins/premium/invoke', {}).expect(201)).body.result).toBe('pro');
    await ctx.pool.query(`UPDATE plg_plugins SET license_expires_at = now() - interval '1 day' WHERE key = 'premium'`); await api('post', 'plugins/premium/invoke', {}).expect(409);
    await api('post', 'plugins/premium/license', { token: licenseFor('premium', co, future) }).expect(201); await api('post', 'plugins/premium/invoke', {}).expect(201);
  });
});
