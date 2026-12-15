/* eslint-disable @typescript-eslint/no-explicit-any -- ldapjs ships no usable types for its handler callbacks */
import type { INestApplication } from '@nestjs/common';
import ldap from 'ldapjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { escapeLdapFilter } from './ldap.service';

const BASE = 'dc=example,dc=com';
const SVC = `cn=svc,${BASE}`;
const SVC_PW = 'svc-password';

interface Entry { dn: string; attributes: Record<string, string | string[]>; password: string }

describe('LDAP / Active Directory sign-in', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let server: ldap.Server;
  let url: string;
  let admin: string;
  let providerId: string;
  const binds: string[] = [];
  const http = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const directory: Entry[] = [
    { dn: `uid=jdoe,ou=people,${BASE}`, password: 'Jdoe-Password-1', attributes: { uid: 'jdoe', mail: 'jdoe@example.com', cn: 'John Doe', entryuuid: 'uuid-jdoe' } },
    { dn: `uid=asmith,ou=people,${BASE}`, password: 'Asmith-Password-1', attributes: { uid: 'asmith', mail: 'shared@example.com', cn: 'Alice Smith' } },
    { dn: `uid=bsmith,ou=people,${BASE}`, password: 'Bsmith-Password-1', attributes: { uid: 'bsmith', mail: 'shared@example.com', cn: 'Bob Smith' } },
  ];
  const login = (username: string, password: string, id = providerId) => http().post('/api/v1/auth/ldap/login').send({ providerId: id, username, password });

  beforeAll(async () => {
    server = ldap.createServer();
    server.bind(BASE, (req: any, res: any, next: any) => {
      const dn = req.dn.toString().toLowerCase();
      binds.push(`${dn}|${req.credentials}`);
      if (dn === SVC && req.credentials === SVC_PW) { res.end(); return next(); }
      const e = directory.find((d) => d.dn.toLowerCase() === dn);
      if (e && req.credentials && e.password === req.credentials) { res.end(); return next(); }
      return next(new ldap.InvalidCredentialsError());
    });
    server.search(BASE, (req: any, res: any, next: any) => {
      for (const e of directory) if (req.filter.matches(e.attributes)) res.send({ dn: e.dn, attributes: e.attributes });
      res.end();
      return next();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `ldap://127.0.0.1:${((server as unknown as { address(): { port: number } }).address()).port}`;

    ctx = await createTestApp();
    app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    providerId = (await http().post('/api/v1/iam/auth-providers').set(auth(admin)).send({
      type: 'ldap', name: 'Corporate directory', secret: SVC_PW, autoProvision: true,
      config: { url, bindDn: SVC, baseDn: BASE, userFilter: '(|(mail={u})(uid={u}))', nameAttr: 'cn', subjectAttr: 'entryuuid' },
    }).expect(201)).body.id;
  });
  afterAll(async () => { await new Promise((r) => server.close(r as () => void)); await ctx.close(); });

  it('escapes filter metacharacters (RFC 4515)', () => {
    expect(escapeLdapFilter('a*b(c)d\\e')).toBe('a\\2ab\\28c\\29d\\5ce');
    expect(escapeLdapFilter('plain')).toBe('plain');
  });

  it('signs in with directory credentials by email or uid, provisioning the user from directory attributes', async () => {
    const r = (await login('jdoe@example.com', 'Jdoe-Password-1').expect(201)).body;
    const me = (await http().get('/api/v1/auth/me').set(auth(r.accessToken)).expect(200)).body;
    expect(me.email).toBe('jdoe@example.com');
    expect(me.fullName).toBe('John Doe');
    const again = (await login('jdoe', 'Jdoe-Password-1').expect(201)).body;
    expect((await http().get('/api/v1/auth/me').set(auth(again.accessToken)).expect(200)).body.id).toBe(me.id);
    expect((await ctx.pool.query("SELECT count(*)::int AS n FROM iam_users WHERE email = 'jdoe@example.com'")).rows[0].n).toBe(1);
    expect((await ctx.pool.query('SELECT subject FROM iam_external_identities')).rows[0].subject).toBe('uuid-jdoe');
  });

  it('gives one generic error for wrong password, unknown user and unusable input', async () => {
    for (const [u, p] of [['jdoe', 'wrong'], ['nobody', 'Whatever-1'], ['jdoe', ''], ['', 'x'], ['x'.repeat(300), 'x']] as const) {
      const r = await login(u, p).expect(401);
      expect(r.body.error.message).toBe('Invalid credentials');
    }
  });

  it('never sends an empty-password bind to the directory (anonymous bind bypass)', async () => {
    const before = binds.length;
    await login('jdoe', '').expect(401);
    expect(binds.length).toBe(before);
  });

  it('resists filter injection: wildcards and extra clauses match nothing or are escaped', async () => {
    for (const u of ['*', 'jdoe)(uid=*', '*)(uid=*))(|(uid=*', 'j*']) {
      await login(u, 'Jdoe-Password-1').expect(401);
    }
  });

  it('refuses ambiguous matches (two entries for one login)', async () => {
    await login('shared@example.com', 'Asmith-Password-1').expect(401);
    await login('shared@example.com', 'Bsmith-Password-1').expect(401);
  });

  it('refuses users who are not provisioned when auto-provisioning is off, and disabled users', async () => {
    const cur = (await http().get('/api/v1/iam/auth-providers').set(auth(admin)).expect(200)).body[0];
    await http().patch(`/api/v1/iam/auth-providers/${providerId}`).set(auth(admin)).send({ autoProvision: false, version: cur.version }).expect(200);
    await login('asmith', 'Asmith-Password-1').expect(401);
    const u = (await ctx.pool.query("SELECT id, version FROM iam_users WHERE email = 'jdoe@example.com'")).rows[0];
    await http().patch(`/api/v1/iam/users/${u.id}`).set(auth(admin)).send({ status: 'disabled', version: u.version }).expect(200);
    await login('jdoe', 'Jdoe-Password-1').expect(401);
  });

  it('reports 503 when the directory is unreachable, and never leaks the bind password', async () => {
    const dead = (await http().post('/api/v1/iam/auth-providers').set(auth(admin)).send({
      type: 'ldap', name: 'Dead', secret: 'top-secret-bind', config: { url: 'ldap://127.0.0.1:1', bindDn: SVC, baseDn: BASE },
    }).expect(201)).body;
    expect(JSON.stringify(dead)).not.toContain('top-secret-bind');
    await login('jdoe', 'Jdoe-Password-1', dead.id).expect(503);
    expect(JSON.stringify((await ctx.pool.query('SELECT before, after FROM audit_log')).rows)).not.toMatch(/top-secret-bind|svc-password/);
  });

  it('audits successes and failures', async () => {
    expect((await ctx.pool.query("SELECT 1 FROM audit_log WHERE action = 'login' AND after->>'method' LIKE 'ldap:%'")).rowCount).toBeGreaterThan(0);
    expect((await ctx.pool.query("SELECT 1 FROM audit_log WHERE action = 'login_failed' AND after->>'type' = 'ldap'")).rowCount).toBeGreaterThan(0);
  });
});
