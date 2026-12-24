import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { validateSubmission, checkFields, type FormField } from './forms';
import { checkCond, evaluate, getPath, render, type Cond } from './rules';
import { NoCodeService } from './nocode.service';

describe('rule conditions', () => {
  const ctx = { entity: 'ar_document', action: 'post', after: { total: '1500.50', status: 'open', tags: ['vip', 'pr'], customer: { name: 'Acme' }, empty: '' } };
  it('evaluates operators, nesting and numeric strings', () => {
    const t = (c: Cond) => evaluate(c, ctx);
    expect(t({ field: 'after.total', op: 'gt', value: 1000 })).toBe(true); expect(t({ field: 'after.total', op: 'lte', value: '1500.50' })).toBe(true); expect(t({ field: 'after.total', op: 'lt', value: 100 })).toBe(false);
    expect(t({ field: 'after.status', op: 'eq', value: 'open' })).toBe(true); expect(t({ field: 'after.status', op: 'in', value: ['closed', 'open'] })).toBe(true); expect(t({ field: 'after.tags', op: 'contains', value: 'vip' })).toBe(true); expect(t({ field: 'after.customer.name', op: 'contains', value: 'acm' })).toBe(true);
    expect(t({ field: 'after.nope', op: 'exists' })).toBe(false); expect(t({ field: 'after.empty', op: 'empty' })).toBe(true); expect(t({ field: 'after.status', op: 'gt', value: 5 })).toBe(false);
    expect(t({ all: [{ field: 'action', op: 'eq', value: 'post' }, { any: [{ field: 'after.total', op: 'gt', value: 1e6 }, { not: { field: 'after.status', op: 'eq', value: 'void' } }] }] })).toBe(true); expect(evaluate(null, ctx)).toBe(true);
  });
  it('cannot reach prototypes, and limits depth and size', () => {
    expect(getPath({}, '__proto__.x')).toBeUndefined(); expect(getPath({ a: 1 }, 'constructor.name')).toBeUndefined();
    let deep: Cond = { field: 'a', op: 'exists' }; for (let i = 0; i < 5; i++) deep = { not: deep }; expect(checkCond(deep)).toMatch(/nest/);
    expect(checkCond({ all: [{ all: Array.from({ length: 20 }, () => ({ field: 'a', op: 'exists' as const })) }, { field: 'b', op: 'exists' }] })).toMatch(/At most/);
    expect(checkCond({ field: 'a', op: 'in', value: 3 })).toMatch(/list/); expect(render('Hi {{ after.customer.name }} {{after.nope}}|{{after.tags}}', ctx)).toBe('Hi Acme |["vip","pr"]');
  });
});

describe('form definitions', () => {
  const fields: FormField[] = [{ key: 'kind', label: 'Kind', type: 'select', required: true, config: { options: ['sick', 'vacation'] } }, { key: 'note', label: 'Note', type: 'text', required: true, config: {}, visibleWhen: { field: 'kind', op: 'eq', value: 'sick' } }, { key: 'days', label: 'Days', type: 'number', required: false, config: { min: 1, max: 30 } }];
  it('validates submissions, hides conditional fields and rejects unknown keys', () => {
    expect(validateSubmission(fields, { kind: 'vacation' })).toEqual({ ok: true, value: { kind: 'vacation' } });
    expect(validateSubmission(fields, { kind: 'vacation', note: 'x' })).toEqual({ ok: true, value: { kind: 'vacation' } });
    expect(validateSubmission(fields, { kind: 'sick' })).toEqual({ ok: false, errors: ['note: is required'] }); expect(validateSubmission(fields, { kind: 'sick', note: 'flu', days: 99, extra: 1 })).toMatchObject({ ok: false, errors: expect.arrayContaining(['extra: unknown field', expect.stringContaining('<= 30')]) });
  });
  it('rejects bad definitions', () => {
    expect(checkFields([{ ...fields[0]!, key: 'a' }, { ...fields[2]!, key: 'a' }])).toMatch(/Duplicate/); expect(checkFields([{ ...fields[1]! }])).toMatch(/defined before/); expect(checkFields([{ key: 'p', label: 'P', type: 'select', required: false, config: {} }])).toMatch(/option/); expect(checkFields(fields)).toBeNull();
  });
});

describe('No-code API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, co: string, svc: NoCodeService, adminId: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': co }).send(body);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app; svc = app.get(NoCodeService); admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    co = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'NOCD', name: 'NoCode Co' }).expect(201)).body.id; adminId = (await ctx.pool.query('SELECT id FROM iam_users WHERE email = $1', [ADMIN_EMAIL])).rows[0].id;
  });
  afterAll(async () => { await ctx.close(); });

  it('designs, publishes, versions and submits a form', async () => {
    const fields = [{ key: 'kind', label: 'Kind', type: 'select', required: true, config: { options: ['sick', 'vacation'] } }, { key: 'note', label: 'Note', type: 'text', required: true, visibleWhen: { field: 'kind', op: 'eq', value: 'sick' } }];
    await api('post', 'nocode/forms', { code: 'leave', name: 'Leave request', fields: [fields[1]] }).expect(400); await api('post', 'nocode/forms', { code: 'leave', name: 'Leave request', fields }).expect(201); await api('post', 'nocode/forms', { code: 'leave', name: 'x', fields }).expect(409);
    await api('post', 'nocode/forms/leave/submit', { data: { kind: 'sick', note: 'flu' } }).expect(409); expect((await api('get', 'nocode/forms/published').expect(200)).body).toEqual([]);
    expect((await api('put', 'nocode/forms/leave', { status: 'published' }).expect(200)).body).toMatchObject({ status: 'published', version: 1 });
    const bad = await api('post', 'nocode/forms/leave/submit', { data: { kind: 'sick' } }).expect(422); expect(bad.body.error.message).toContain('note: is required');
    const ok = (await api('post', 'nocode/forms/leave/submit', { data: { kind: 'vacation', note: 'dropped' } }).expect(201)).body; expect(ok.data).toEqual({ kind: 'vacation' });
    expect((await api('put', 'nocode/forms/leave', { fields: [fields[0]] }).expect(200)).body.version).toBe(2);
    const subs = (await api('get', 'nocode/forms/leave/submissions').expect(200)).body; expect(subs).toHaveLength(1); expect(subs[0]).toMatchObject({ form_version: 1, submitted_by: ADMIN_EMAIL });
    expect((await api('get', 'nocode/forms/published').expect(200)).body).toHaveLength(1);
  });

  it('runs rules on new events: notify, set field, approval; simulate and loop guard', async () => {
    await api('post', 'custom-fields', { entityType: 'party', key: 'risk', label: 'Risk', type: 'text' }).expect(201);
    await api('post', 'approvals/policies', { entityType: 'party', name: 'Party review', steps: [{ name: 'Admin', approverType: 'user', approverId: adminId }] }).expect(201);
    await api('post', 'nocode/rules', { name: 'bad', trigger: 'nope', actions: [{ type: 'notify', toActor: true, title: 'x' }] }).expect(400); await api('post', 'nocode/rules', { name: 'bad', trigger: 'api_client.create', actions: [{ type: 'notify', toActor: true, title: 'x' }] }).expect(400);
    await api('post', 'nocode/rules', { name: 'bad', trigger: 'party.create', actions: [{ type: 'notify', title: 'x' }] }).expect(400); await api('post', 'parties', { code: 'OLD1', legalName: 'Before Rule', isCustomer: true }).expect(201);
    const rule = (await api('post', 'nocode/rules', { name: 'Flag VIP customers', trigger: 'party.create', conditions: { field: 'after.legal_name', op: 'contains', value: 'vip' }, actions: [{ type: 'notify', toActor: true, title: 'VIP created: {{after.legal_name}}', body: 'by {{actor}}' }, { type: 'set_custom_field', key: 'risk', value: 'review' }, { type: 'start_approval', summary: 'Review {{after.legal_name}}' }] }).expect(201)).body;
    await api('post', 'nocode/rules', { name: 'Flag VIP customers', trigger: 'party.create', actions: [{ type: 'notify', toActor: true, title: 'x' }] }).expect(409);
    const sim = (await api('post', `nocode/rules/${rule.id}/simulate`, { event: { entity: 'party', action: 'create', actor: 'a@b.co', after: { legal_name: 'VIP Corp' } } }).expect(201)).body; expect(sim).toMatchObject({ triggered: true, matched: true }); expect(sim.actions[0].title).toBe('VIP created: VIP Corp');
    expect((await api('post', `nocode/rules/${rule.id}/simulate`, { event: { entity: 'party', action: 'create', after: { legal_name: 'Plain' } } }).expect(201)).body).toMatchObject({ triggered: true, matched: false, actions: [] });
    const vip = (await api('post', 'parties', { code: 'VIP1', legalName: 'VIP Corp', isCustomer: true }).expect(201)).body; await api('post', 'parties', { code: 'PLN1', legalName: 'Plain Corp', isCustomer: true }).expect(201);
    expect(await svc.runPending()).toBe(1); expect(await svc.runPending()).toBe(0);
    const runs = (await api('get', `nocode/rules/${rule.id}/runs`).expect(200)).body; expect(runs).toHaveLength(1); expect(runs[0]).toMatchObject({ status: 'ok', event_type: 'party.create' }); expect(runs[0].detail.map((d: { action: string }) => d.action)).toEqual(['notify', 'set_custom_field', 'start_approval']);
    expect((await api('get', `records/party/${vip.id}/custom-fields`).expect(200)).body).toMatchObject({ risk: 'review' }); expect((await api('get', `approvals/records/party/${vip.id}`).expect(200)).body).toHaveLength(1);
    const n = (await ctx.pool.query(`SELECT title, body FROM platform_notifications WHERE user_id = $1 AND type = 'rule.notify'`, [adminId])).rows; expect(n).toEqual([{ title: 'VIP created: VIP Corp', body: `by ${ADMIN_EMAIL}` }]);
    const list = (await api('get', 'nocode/rules').expect(200)).body[0]; expect(list).toMatchObject({ runs: 1, failures: 0 });
    // failing action is logged and stops the chain
    await api('post', 'nocode/rules', { name: 'Needs missing field', trigger: 'party.create', actions: [{ type: 'set_custom_field', key: 'ghost', value: 'x' }, { type: 'notify', toActor: true, title: 'never' }] }).expect(201); await api('post', 'parties', { code: 'ANY1', legalName: 'Anyone', isCustomer: true }).expect(201);
    expect(await svc.runPending()).toBe(1); const fail = (await ctx.pool.query(`SELECT status, detail FROM br_runs r JOIN br_rules x ON x.id = r.rule_id WHERE x.name = 'Needs missing field'`)).rows[0]; expect(fail.status).toBe('failed'); expect(fail.detail).toHaveLength(1);
    // loop guard
    await api('put', `nocode/rules/${rule.id}`, { active: false }).expect(200); const loop = (await api('post', 'nocode/rules', { name: 'Noisy', trigger: '*.create', actions: [{ type: 'notify', toActor: true, title: 'n' }] }).expect(201)).body;
    await ctx.pool.query(`INSERT INTO br_runs (id, company_id, rule_id, audit_id, event_type, status) SELECT gen_random_uuid(), $1, $2, gen_random_uuid(), 'x.y', 'ok' FROM generate_series(1, 200)`, [co, loop.id]);
    await api('post', 'parties', { code: 'LOOP', legalName: 'Loop', isCustomer: true }).expect(201); await svc.runPending(); expect((await api('get', 'nocode/rules').expect(200)).body.find((r: { id: string }) => r.id === loop.id)).toMatchObject({ active: false, pausedReason: expect.stringContaining('possible loop') });
    await sleep(10); await api('delete', `nocode/rules/${loop.id}`).expect(200);
  });

  it('keeps tenants apart and requires permissions', async () => {
    const co2 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'NOC2', name: 'Other' }).expect(201)).body.id;
    expect((await http().get('/api/v1/nocode/forms').set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': co2 }).expect(200)).body).toEqual([]); expect((await http().get('/api/v1/nocode/rules').set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': co2 }).expect(200)).body).toEqual([]);
    await http().get('/api/v1/nocode/rules').set({ 'X-Company-Id': co }).expect(401);
  });
});
