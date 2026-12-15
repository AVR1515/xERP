import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { AuditService } from '../audit/audit.service';

const PW = 'Another-Strong-Pw-1';

describe('org + audit', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let admin: string;
  let alice: string;
  let aliceId: string;
  let A: string;
  let B: string;

  const http = () => request(app.getHttpServer());
  const h = (token: string, company?: string) => ({ Authorization: `Bearer ${token}`, ...(company ? { 'X-Company-Id': company } : {}) });
  const login = async (email: string, password: string) => (await http().post('/api/v1/auth/login').send({ email, password }).expect(201)).body.accessToken as string;

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    A = (await http().post('/api/v1/org/companies').set(h(admin)).send({ code: 'ALPHA', name: 'Alpha Corp' }).expect(201)).body.id;
    B = (await http().post('/api/v1/org/companies').set(h(admin)).send({ code: 'BETA', name: 'Beta LLC', timezone: 'America/Puerto_Rico' }).expect(201)).body.id;

    // Role limited to org structure + audit; Alice holds it ONLY in company A.
    const role = (await http().post('/api/v1/iam/roles').set(h(admin)).send({ code: 'org_manager', name: 'Org manager' }).expect(201)).body;
    await http().put(`/api/v1/iam/roles/${role.id}/permissions`).set(h(admin)).send({ permissions: ['org.companies.read', 'org.structure.read', 'org.structure.manage', 'audit.log.read'] }).expect(200);
    const u = (await http().post('/api/v1/iam/users').set(h(admin)).send({ email: 'alice@test.local', fullName: 'Alice', password: PW }).expect(201)).body;
    aliceId = u.id;
    await http().put(`/api/v1/iam/users/${u.id}/roles`).set(h(admin)).send({ assignments: [{ roleId: role.id, companyId: A }] }).expect(200);
    alice = await login('alice@test.local', PW);
  });
  afterAll(async () => ctx.close());

  describe('companies and access', () => {
    it('admin sees every company, Alice only hers', async () => {
      const all = (await http().get('/api/v1/org/companies').set(h(admin)).expect(200)).body;
      expect(all.map((c: { code: string }) => c.code).sort()).toEqual(['ALPHA', 'BETA']);
      const mine = (await http().get('/api/v1/org/companies').set(h(alice)).expect(200)).body;
      expect(mine.map((c: { code: string }) => c.code)).toEqual(['ALPHA']);
    });

    it('company-scoped endpoints require X-Company-Id and a valid UUID', async () => {
      await http().get('/api/v1/org/branches').set(h(alice)).expect(400);
      await http().get('/api/v1/org/branches').set({ ...h(alice), 'X-Company-Id': 'nope' }).expect(400);
    });

    it('Alice cannot operate in a company she has no assignment for', async () => {
      await http().get('/api/v1/org/branches').set(h(alice, B)).expect(403);
      await http().post('/api/v1/org/branches').set(h(alice, B)).send({ code: 'X', name: 'X' }).expect(403);
    });

    it('company-scoped roles grant nothing outside their company and creating companies needs instance-wide access', async () => {
      await http().post('/api/v1/org/companies').set(h(alice)).send({ code: 'GAMMA', name: 'Gamma' }).expect(403);
      await http().get('/api/v1/iam/users').set(h(alice)).expect(403);
    });

    it('rejects duplicate company codes and uses optimistic locking', async () => {
      await http().post('/api/v1/org/companies').set(h(admin)).send({ code: 'alpha', name: 'Dup' }).expect(409);
      const c = (await http().get('/api/v1/org/company').set(h(alice, A)).expect(200)).body;
      await http().patch('/api/v1/org/company').set(h(admin, A)).send({ name: 'Alpha Corporation', version: c.version }).expect(200);
      await http().patch('/api/v1/org/company').set(h(admin, A)).send({ name: 'Stale', version: c.version }).expect(409);
    });
  });

  describe('tenant isolation', () => {
    let legalA: string;
    let legalB: string;
    let branchA: string;
    let branchB: string;
    let deptB: string;

    beforeAll(async () => {
      legalA = (await http().post('/api/v1/org/legal-entities').set(h(alice, A)).send({ legalName: 'Alpha Holdings Inc.', taxId: '66-1234567', state: 'PR' }).expect(201)).body.id;
      legalB = (await http().post('/api/v1/org/legal-entities').set(h(admin, B)).send({ legalName: 'Beta LLC' }).expect(201)).body.id;
      branchA = (await http().post('/api/v1/org/branches').set(h(alice, A)).send({ code: 'HQ', name: 'Headquarters', legalEntityId: legalA }).expect(201)).body.id;
      branchB = (await http().post('/api/v1/org/branches').set(h(admin, B)).send({ code: 'HQ', name: 'Beta HQ' }).expect(201)).body.id; // same code, other company: allowed
      deptB = (await http().post('/api/v1/org/departments').set(h(admin, B)).send({ code: 'FIN', name: 'Finance' }).expect(201)).body.id;
    });

    it('lists only the active company data', async () => {
      const a = (await http().get('/api/v1/org/branches').set(h(admin, A)).expect(200)).body;
      const b = (await http().get('/api/v1/org/branches').set(h(admin, B)).expect(200)).body;
      expect(a.map((x: { id: string }) => x.id)).toEqual([branchA]);
      expect(b.map((x: { id: string }) => x.id)).toEqual([branchB]);
      expect((await http().get('/api/v1/org/departments').set(h(admin, A)).expect(200)).body).toEqual([]);
    });

    it('records from another company are invisible and immutable, even for admin', async () => {
      for (const [path, id] of [['branches', branchB], ['legal-entities', legalB], ['departments', deptB]] as const) {
        await http().get(`/api/v1/org/${path}/${id}`).set(h(admin, A)).expect(404);
        await http().patch(`/api/v1/org/${path}/${id}`).set(h(admin, A)).send({ version: 1 }).expect(404);
        await http().delete(`/api/v1/org/${path}/${id}`).set(h(admin, A)).expect(404);
      }
      expect((await http().get(`/api/v1/org/branches/${branchB}`).set(h(admin, B)).expect(200)).body.name).toBe('Beta HQ');
    });

    it('a body company id cannot move data across companies and cross-company references are rejected', async () => {
      const r = (await http().post('/api/v1/org/branches').set(h(alice, A)).send({ code: 'EVIL', name: 'Evil', companyId: B }).expect(201)).body;
      expect(r.company_id).toBeUndefined();
      expect((await http().get('/api/v1/org/branches').set(h(admin, B)).expect(200)).body.map((x: { code: string }) => x.code)).not.toContain('EVIL');
      await http().post('/api/v1/org/branches').set(h(alice, A)).send({ code: 'B2', name: 'B2', legalEntityId: legalB }).expect(400);
      await http().post('/api/v1/org/departments').set(h(alice, A)).send({ code: 'D2', name: 'D2', parentId: deptB }).expect(400);
    });

    it('department hierarchy, soft delete and code uniqueness per company', async () => {
      const parent = (await http().post('/api/v1/org/departments').set(h(alice, A)).send({ code: 'OPS', name: 'Operations' }).expect(201)).body;
      const child = (await http().post('/api/v1/org/departments').set(h(alice, A)).send({ code: 'LOG', name: 'Logistics', parentId: parent.id }).expect(201)).body;
      expect(child.parent_id).toBe(parent.id);
      await http().patch(`/api/v1/org/departments/${parent.id}`).set(h(alice, A)).send({ parentId: parent.id, version: parent.version }).expect(400);
      await http().post('/api/v1/org/departments').set(h(alice, A)).send({ code: 'ops', name: 'Dup' }).expect(409);
      await http().delete(`/api/v1/org/departments/${child.id}`).set(h(alice, A)).expect(200);
      await http().get(`/api/v1/org/departments/${child.id}`).set(h(alice, A)).expect(404);
    });

    it('an inactive company cannot be used', async () => {
      const g = (await http().post('/api/v1/org/companies').set(h(admin)).send({ code: 'GHOST', name: 'Ghost' }).expect(201)).body;
      await http().get('/api/v1/org/branches').set(h(admin, g.id)).expect(200);
      await http().patch('/api/v1/org/company').set(h(admin, g.id)).send({ status: 'inactive', version: g.version }).expect(200);
      await http().get('/api/v1/org/branches').set(h(admin, g.id)).expect(403);
    });
  });

  describe('audit trail', () => {
    type AuditRow = { id: string; actor_email: string | null; company_id: string | null; before: Record<string, unknown>; after: Record<string, unknown>; request_id: string | null };
    const search = async (q: Record<string, string>, token = admin) => (await http().get('/api/v1/audit').query(q).set(h(token)).expect(200)).body as { items: AuditRow[]; nextCursor: string | null };

    it('every mutation on IAM and org entities is recorded with actor, before and after', async () => {
      const expectations: [string, string][] = [
        ['user', 'create'], ['user', 'update'], ['user', 'set_roles'], ['role', 'create'], ['role', 'set_permissions'],
        ['company', 'create'], ['company', 'update'], ['legal_entity', 'create'], ['branch', 'create'], ['department', 'create'], ['department', 'delete'],
      ];
      // exercise the ones not yet covered by setup
      const u = (await http().get(`/api/v1/iam/users/${aliceId}`).set(h(admin)).expect(200)).body;
      await http().patch(`/api/v1/iam/users/${aliceId}`).set(h(admin)).send({ fullName: 'Alice Smith', version: u.version }).expect(200);
      await http().post(`/api/v1/iam/users/${aliceId}/reset-password`).set(h(admin)).send({ password: 'Brand-New-Pass-77' }).expect(201);
      for (const [entity, action] of expectations) {
        const r = await search({ entity, action });
        expect(r.items.length, `${entity}.${action}`).toBeGreaterThan(0);
      }
      const upd = (await search({ entity: 'user', action: 'update' })).items[0]!;
      expect(upd.actor_email).toBe(ADMIN_EMAIL);
      expect(upd.before.full_name).toBe('Alice');
      expect(upd.after.full_name).toBe('Alice Smith');
      expect(upd.request_id).toBeTruthy();
    });

    it('never stores secrets', async () => {
      const all = JSON.stringify((await ctx.pool.query('SELECT before, after FROM audit_log')).rows);
      expect(all).not.toMatch(/password_hash|scrypt\$|Brand-New-Pass|Another-Strong/);
    });

    it('records logins and failed logins', async () => {
      await http().post('/api/v1/auth/login').send({ email: 'alice@test.local', password: 'wrong-password' }).expect(401);
      const ok = (await search({ entity: 'user', action: 'login' })).items;
      expect(ok.length).toBeGreaterThan(0);
      expect(ok.every((i) => i.actor_email)).toBe(true);
      expect((await search({ entity: 'user', action: 'login_failed' })).items.length).toBeGreaterThan(0);
    });

    it('filters by company and paginates', async () => {
      const onlyB = await search({ companyId: B });
      expect(onlyB.items.length).toBeGreaterThan(0);
      expect(onlyB.items.every((i) => i.company_id === B)).toBe(true);
      const p1 = await search({ limit: '3' });
      expect(p1.items).toHaveLength(3);
      expect(p1.nextCursor).toBeTruthy();
      const p2 = await search({ limit: '3', before: p1.nextCursor! });
      expect(p2.items.map((i) => i.id)).not.toContain(p1.items[0]!.id);
    });

    it('requires audit.log.read', async () => {
      await http().get('/api/v1/audit').expect(401);
      const viewer = (await http().post('/api/v1/iam/users').set(h(admin)).send({ email: 'nobody@test.local', fullName: 'Nobody', password: PW }).expect(201)).body;
      expect(viewer.id).toBeTruthy();
      await http().get('/api/v1/audit').set(h(await login('nobody@test.local', PW))).expect(403);
    });

    it('is append-only; only the retention purge can remove rows', async () => {
      await expect(ctx.pool.query("UPDATE audit_log SET action = 'x'")).rejects.toThrow(/append-only/);
      await expect(ctx.pool.query('DELETE FROM audit_log')).rejects.toThrow(/append-only/);
      await expect(ctx.pool.query('TRUNCATE audit_log')).rejects.toThrow(/append-only/);
      await ctx.pool.query("INSERT INTO audit_log (id, occurred_at, entity, action) VALUES ('00000000-0000-7000-8000-000000000001', now() - interval '400 days', 'test', 'old')");
      const audit = app.get(AuditService);
      expect(await audit.purge(0)).toBe(0);
      expect(await audit.purge(365)).toBe(1);
      expect((await ctx.pool.query("SELECT 1 FROM audit_log WHERE entity = 'test'")).rowCount).toBe(0);
      expect((await ctx.pool.query('SELECT 1 FROM audit_log')).rowCount).toBeGreaterThan(5);
    });
  });
});
