import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { PlatformService } from '../platform/platform.service';
import { nextRun, scheduleSchema } from './schedule-rules';
import { SchedulesService } from './schedules.service';

describe('schedule rules', () => {
  const at = (s: string) => new Date(s);
  it('computes the next daily/weekly/monthly slot strictly after now', () => {
    expect(nextRun({ frequency: 'daily', hourUtc: 7 }, at('2026-05-17T06:00:00Z')).toISOString()).toBe('2026-05-17T07:00:00.000Z');
    expect(nextRun({ frequency: 'daily', hourUtc: 7 }, at('2026-05-17T07:00:00Z')).toISOString()).toBe('2026-05-18T07:00:00.000Z');
    expect(nextRun({ frequency: 'weekly', weekday: 1, hourUtc: 8 }, at('2026-05-17T12:00:00Z')).toISOString()).toBe('2026-05-18T08:00:00.000Z'); // Sunday → Monday
    expect(nextRun({ frequency: 'weekly', weekday: 0, hourUtc: 8 }, at('2026-05-17T12:00:00Z')).toISOString()).toBe('2026-05-24T08:00:00.000Z');
    expect(nextRun({ frequency: 'monthly', monthDay: 1, hourUtc: 6 }, at('2026-12-17T00:00:00Z')).toISOString()).toBe('2027-01-01T06:00:00.000Z');
    expect(nextRun({ frequency: 'monthly', monthDay: 28, hourUtc: 6 }, at('2026-02-10T00:00:00Z')).toISOString()).toBe('2026-02-28T06:00:00.000Z');
  });
  it('validates the schedule', () => {
    const base = { name: 'x', reportId: '00000000-0000-4000-8000-000000000000', frequency: 'daily', format: 'csv', recipients: ['A@B.com'] };
    expect(scheduleSchema.parse(base).recipients).toEqual(['a@b.com']);
    expect(scheduleSchema.safeParse({ ...base, frequency: 'weekly' }).success).toBe(false);
    expect(scheduleSchema.safeParse({ ...base, frequency: 'monthly', monthDay: 31 }).success).toBe(false);
    expect(scheduleSchema.safeParse({ ...base, recipients: ['not-an-email'] }).success).toBe(false);
    expect(scheduleSchema.safeParse({ ...base, recipients: [], toInbox: false }).success).toBe(false);
    expect(scheduleSchema.safeParse({ ...base, recipients: ['a@b.com\nbcc:x@y.com'] }).success).toBe(false);
  });
});

describe('report schedules API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let c1: string, admin: string, other: string, reportId: string, otherUserId: string, roleId: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': c1 }).send(body);
  const body = (o: object = {}) => ({ name: 'Weekly stock', reportId, frequency: 'weekly', weekday: 1, hourUtc: 7, format: 'csv', recipients: ['boss@example.com'], toInbox: true, ...o });

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    const p1 = (await api('post', 'catalog/products', { sku: 'A-1', name: 'Alpha', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    await api('put', `inv/valuation/${p1}`, { method: 'fifo' }).expect(200);
    reportId = (await api('post', 'reports/saved', { name: 'Stock list', shared: true, definition: { dataset: 'stock' } }).expect(201)).body.id;
    roleId = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'sched', name: 'sched' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${roleId}/permissions`).set(h).send({ permissions: ['rpt.reports.run', 'rpt.schedules.manage', 'inv.moves.read'] }).expect(200);
    otherUserId = (await http().post('/api/v1/iam/users').set(h).send({ email: 'o@x.local', fullName: 'Other', password: 'Dash-Pass-123456' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/users/${otherUserId}/roles`).set(h).send({ roleIds: [roleId] }).expect(200);
    other = (await http().post('/api/v1/auth/login').send({ email: 'o@x.local', password: 'Dash-Pass-123456' }).expect(201)).body.accessToken;
  });
  afterAll(async () => { await ctx.close(); });

  it('creates, validates and lists schedules', async () => {
    const s = (await api('post', 'reports/schedules', body()).expect(201)).body;
    expect(s).toMatchObject({ name: 'Weekly stock', frequency: 'weekly', weekday: 1, month_day: null, recipients: ['boss@example.com'], enabled: true, version: 1 });
    expect(new Date(s.next_run_at).getUTCDay()).toBe(1);
    await api('post', 'reports/schedules', body({ weekday: undefined })).expect(400);
    await api('post', 'reports/schedules', body({ reportId: '00000000-0000-4000-8000-000000000000' })).expect(404);
    expect((await api('get', 'reports/schedules').expect(200)).body).toHaveLength(1);
    expect((await api('get', 'reports/schedules', undefined, other).expect(200)).body).toHaveLength(0); // not theirs
    await api('put', `reports/schedules/${s.id}`, body({ name: 'Hijack', version: 1 }), other).expect(403);
    await api('put', `reports/schedules/${s.id}`, body({ name: 'Renamed', version: 1 })).expect(200);
    await api('put', `reports/schedules/${s.id}`, body({ name: 'Stale', version: 1 })).expect(409);
    await api('delete', `reports/schedules/${s.id}`).expect(200);
    expect((await api('get', 'reports/schedules').expect(200)).body).toHaveLength(0);
  });

  it('runs due schedules: inbox copy, queued e-mail with attachment, next slot, audit', async () => {
    const s = (await api('post', 'reports/schedules', body({ name: 'Daily', frequency: 'daily', weekday: undefined, format: 'xlsx' })).expect(201)).body;
    const svc = app.get(SchedulesService);
    expect(await svc.runDue(new Date(Date.now() - 86_400_000))).toEqual({ ran: 0, failed: 0 }); // not due yet
    const later = new Date(Date.now() + 2 * 86_400_000);
    expect(await svc.runDue(later)).toEqual({ ran: 1, failed: 0 });
    const row = (await ctx.pool.query('SELECT last_status, next_run_at FROM rpt_schedules WHERE id = $1', [s.id])).rows[0];
    expect(row.last_status).toBe('ok'); expect(new Date(row.next_run_at) > later).toBe(true);
    const inbox = (await api('get', 'reports/inbox').expect(200)).body;
    expect(inbox).toHaveLength(1); expect(inbox[0]).toMatchObject({ title: 'Stock list', format: 'xlsx', row_count: 0, read_at: null });
    const dl = await api('get', `reports/inbox/${inbox[0].id}/download`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    expect(dl.headers['content-disposition']).toContain('Stock_list.xlsx'); expect((dl.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    expect((await api('get', 'reports/inbox').expect(200)).body[0].read_at).not.toBeNull();
    await api('get', `reports/inbox/${inbox[0].id}/download`, undefined, other).expect(404); // private to the owner
    const mail = (await ctx.pool.query(`SELECT to_email, subject, attachment_name, length(attachment) AS n FROM platform_email_outbox WHERE to_email = 'boss@example.com'`)).rows[0];
    expect(mail).toMatchObject({ subject: 'Report: Stock list', attachment_name: 'Stock_list.xlsx' }); expect(Number(mail.n)).toBeGreaterThan(100);
    // the outbox sends the attachment, then drops the stored copy
    const sent: Record<string, unknown>[] = [];
    await app.get(PlatformService).flushEmail({ sendMail: async (m: Record<string, unknown>) => { sent.push(m); } });
    expect((sent.find((m) => m.to === 'boss@example.com')?.attachments as { filename: string }[])[0]!.filename).toBe('Stock_list.xlsx');
    expect((await ctx.pool.query(`SELECT attachment FROM platform_email_outbox WHERE to_email = 'boss@example.com'`)).rows[0].attachment).toBeNull();
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity = 'report' AND action = 'export'`)).rows[0].n).toBeGreaterThan(0);
    await api('delete', `reports/inbox/${inbox[0].id}`).expect(200);
  });

  it('runs as the owner with current permissions: losing access records an error instead of leaking data', async () => {
    const s = (await api('post', 'reports/schedules', body({ name: 'Other daily', frequency: 'daily', weekday: undefined, recipients: [] }), other).expect(201)).body;
    await ctx.pool.query('DELETE FROM iam_role_permissions WHERE role_id = $1 AND permission = $2', [roleId, 'inv.moves.read']);
    const r = await app.get(SchedulesService).runDue(new Date(Date.now() + 5 * 86_400_000));
    expect(r.failed).toBeGreaterThanOrEqual(1);
    const row = (await ctx.pool.query('SELECT last_status, last_error FROM rpt_schedules WHERE id = $1', [s.id])).rows[0];
    expect(row.last_status).toBe('error'); expect(row.last_error).toMatch(/cannot read/i);
    expect((await api('get', 'reports/inbox', undefined, other).expect(200)).body).toHaveLength(0);
    await api('post', `reports/schedules/${s.id}/run`, undefined, other).expect(400);
  });
});
