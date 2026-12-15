import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { safeFilename, PlatformService } from './platform.service';

const REC = '/api/v1/records/invoice/0190a1b2-0000-7000-8000-000000000001';

describe('common services: tags, comments, attachments, notifications', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let storage: string;
  let admin: string;
  let other: string;
  let c1: string;
  let c2: string;
  const http = () => request(app.getHttpServer());
  const as = (t: string, c = c1) => ({ Authorization: `Bearer ${t}`, 'X-Company-Id': c });

  beforeAll(async () => {
    storage = mkdtempSync(join(tmpdir(), 'xerp-files-'));
    process.env.STORAGE_DIR = storage;
    ctx = await createTestApp();
    app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    c1 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    // a limited user with only read permissions
    const hdr = { Authorization: `Bearer ${admin}` };
    const role = (await http().post('/api/v1/iam/roles').set(hdr).send({ code: 'reader', name: 'Reader' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(hdr).send({ permissions: ['platform.comments.read', 'platform.comments.write', 'platform.attachments.read'] }).expect(200);
    const u = (await http().post('/api/v1/iam/users').set(hdr).send({ email: 'reader@test.local', fullName: 'Reader', password: 'Reader-Password-1' }).expect(201)).body;
    await http().put(`/api/v1/iam/users/${u.id}/roles`).set(hdr).send({ roleIds: [role] }).expect(200);
    other = (await http().post('/api/v1/auth/login').send({ email: 'reader@test.local', password: 'Reader-Password-1' }).expect(201)).body.accessToken;
  });
  afterAll(async () => { await ctx.close(); rmSync(storage, { recursive: true, force: true }); });

  it('manages tags per company and applies them to records', async () => {
    const tag = (await http().post('/api/v1/tags').set(as(admin)).send({ name: 'Urgent', color: '#b91c1c' }).expect(201)).body;
    await http().post('/api/v1/tags').set(as(admin)).send({ name: 'urgent' }).expect(409);
    await http().post('/api/v1/tags').set(as(admin, c2)).send({ name: 'Urgent' }).expect(201); // other company: independent
    await http().post(`${REC}/tags/${tag.id}`).set(as(admin)).expect(201);
    expect((await http().get(`${REC}/tags`).set(as(admin)).expect(200)).body.map((t: { name: string }) => t.name)).toEqual(['Urgent']);
    await http().post(`${REC}/tags/${tag.id}`).set(as(admin, c2)).expect(404); // tag of another company
    expect((await http().get('/api/v1/tags').set(as(admin)).expect(200)).body[0].uses).toBe(1);
    await http().delete(`/api/v1/tags/${tag.id}`).set(as(admin)).expect(200);
    expect((await http().get(`${REC}/tags`).set(as(admin)).expect(200)).body).toEqual([]);
    await http().get('/api/v1/records/Bad Type/x/tags').set(as(admin)).expect(400);
  });

  it('threads comments, limits edits to the author and isolates companies', async () => {
    const root = (await http().post(`${REC}/comments`).set(as(admin)).send({ body: 'Please review' }).expect(201)).body;
    const reply = (await http().post(`${REC}/comments`).set(as(other)).send({ body: 'Done', parentId: root.id }).expect(201)).body;
    expect(reply.parent_id).toBe(root.id);
    expect((await http().get(`${REC}/comments`).set(as(admin)).expect(200)).body).toHaveLength(2);
    expect((await http().get(`${REC}/comments`).set(as(admin, c2)).expect(200)).body).toHaveLength(0);
    await http().patch(`/api/v1/comments/${root.id}`).set(as(other)).send({ body: 'hijack' }).expect(404);
    await http().patch(`/api/v1/comments/${root.id}`).set(as(admin)).send({ body: 'Please review today' }).expect(200);
    await http().delete(`/api/v1/comments/${root.id}`).set(as(other)).expect(403); // not the author, no moderate permission
    await http().delete(`/api/v1/comments/${reply.id}`).set(as(admin)).expect(200); // admin moderates
    expect((await http().get(`${REC}/comments`).set(as(admin)).expect(200)).body).toHaveLength(1);
    await http().post(`${REC}/comments`).set(as(admin)).send({ body: '   ' }).expect(400);
    const audit = await ctx.pool.query("SELECT action FROM audit_log WHERE entity = 'comment' ORDER BY occurred_at");
    expect(audit.rows.map((r) => r.action)).toEqual(['create', 'create', 'update', 'delete']);
  });

  it('stores attachments with integrity checks, safe headers and company isolation', async () => {
    const bytes = Buffer.from('<script>alert(1)</script> hello');
    const up = (await http().post(`${REC}/attachments?filename=${encodeURIComponent('../../evil name.html')}`).set(as(admin)).set('Content-Type', 'text/html').send(bytes).expect(201)).body;
    expect(up.filename).toBe('evil name.html');
    expect(up.sizeBytes).toBe(bytes.length);
    expect((await http().get(`${REC}/attachments`).set(as(admin)).expect(200)).body[0].filename).toBe('evil name.html');
    const dl = await http().get(`/api/v1/attachments/${up.id}/content`).set(as(other)).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    expect(dl.headers['content-disposition']).toMatch(/^attachment;/);
    expect(dl.headers['x-content-type-options']).toBe('nosniff');
    expect(dl.headers['content-security-policy']).toContain('sandbox');
    expect(Buffer.from(dl.body).toString()).toContain('hello');
    await http().get(`/api/v1/attachments/${up.id}/content`).set(as(admin, c2)).expect(404);
    await http().post(`${REC}/attachments?filename=x.txt`).set(as(other)).set('Content-Type', 'text/plain').send('x').expect(403);
    await http().post(`${REC}/attachments?filename=x.txt`).set(as(admin)).set('Content-Type', 'text/plain').send('').expect(400);
    // tampering with the stored file is detected
    const key = (await ctx.pool.query('SELECT storage_key FROM platform_attachments WHERE id = $1', [up.id])).rows[0].storage_key;
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(storage, key), 'tampered');
    await http().get(`/api/v1/attachments/${up.id}/content`).set(as(admin)).expect(409);
    await http().delete(`/api/v1/attachments/${up.id}`).set(as(admin)).expect(200);
    await http().get(`/api/v1/attachments/${up.id}/content`).set(as(admin)).expect(404);
  });

  it('sanitises file names', () => {
    expect(safeFilename('..\\..\\a/b/c.txt')).toBe('c.txt');
    expect(safeFilename('we"ird\u0000name?.pdf')).toBe('we_ird_name_.pdf');
    expect(safeFilename('...')).toBe('file');
  });

  it('delivers in-app notifications to their owner only, and queues e-mail with retry', async () => {
    const svc = app.get(PlatformService);
    const me = (await http().get('/api/v1/auth/me').set(as(admin)).expect(200)).body.id;
    const them = (await http().get('/api/v1/auth/me').set(as(other)).expect(200)).body.id;
    await svc.notify({ userId: me, type: 'approval.request', title: 'Approve PO-1', link: '/po/1', email: true });
    await svc.notify({ userId: them, type: 'info', title: 'For someone else' });
    const mine = (await http().get('/api/v1/notifications').set(as(admin)).expect(200)).body;
    expect(mine.unread).toBe(1);
    expect(mine.items.map((n: { title: string }) => n.title)).toEqual(['Approve PO-1']);
    await http().post('/api/v1/notifications/read').set(as(other)).send({ ids: [mine.items[0].id] }).expect(201); // cannot touch others'
    expect((await http().get('/api/v1/notifications').set(as(admin)).expect(200)).body.unread).toBe(1);
    await http().post('/api/v1/notifications/read').set(as(admin)).send({ ids: 'all' }).expect(201);
    expect((await http().get('/api/v1/notifications?unread=true').set(as(admin)).expect(200)).body.items).toHaveLength(0);

    const sent: Record<string, unknown>[] = [];
    let fail = true;
    const transport = { sendMail: async (m: Record<string, unknown>) => { if (fail) throw new Error('smtp down'); sent.push(m); } };
    expect(await svc.flushEmail(transport)).toEqual({ sent: 0, failed: 1 });
    expect((await ctx.pool.query('SELECT status, attempts FROM platform_email_outbox')).rows[0]).toMatchObject({ status: 'pending', attempts: 1 });
    await ctx.pool.query('UPDATE platform_email_outbox SET next_attempt_at = now()');
    fail = false;
    expect(await svc.flushEmail(transport)).toEqual({ sent: 1, failed: 0 });
    expect(sent[0]).toMatchObject({ to: ADMIN_EMAIL, subject: 'Approve PO-1' });
    expect(String(sent[0]!.text)).toContain('http://app.test/po/1');
  });
});
