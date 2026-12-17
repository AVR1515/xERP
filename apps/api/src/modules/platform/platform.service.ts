import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import nodemailer from 'nodemailer';
import type { Pool } from 'pg';
import { loadConfig } from '../../config';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';

export interface EntityRef { entityType: string; entityId: string }

/** Safe name for download headers and storage metadata: no paths, no control characters. */
export function safeFilename(name: string): string {
  const base = name.replace(/[\\/]+/g, '/').split('/').pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '_').trim().replace(/^\.+/, '');
  return (cleaned || 'file').slice(0, 200);
}

@Injectable()
export class PlatformService implements OnModuleInit, OnModuleDestroy {
  private readonly config = loadConfig();
  private timer?: NodeJS.Timeout;
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  // ---- tags ---------------------------------------------------------------------

  listTags(companyId: string) {
    return this.pool.query(
      `SELECT t.id, t.name, t.color, (SELECT count(*)::int FROM platform_tag_links l WHERE l.tag_id = t.id) AS uses
         FROM platform_tags t WHERE t.company_id = $1 AND t.deleted_at IS NULL ORDER BY lower(t.name)`, [companyId]).then((r) => r.rows);
  }

  async createTag(companyId: string, input: { name: string; color?: string }) {
    const id = uuidv7();
    try {
      await this.pool.query('INSERT INTO platform_tags (id, company_id, name, color) VALUES ($1, $2, $3, COALESCE($4, $5))', [id, companyId, input.name, input.color ?? null, '#64748b']);
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('A tag with that name already exists');
      throw e;
    }
    const tag = { id, name: input.name, color: input.color ?? '#64748b' };
    await this.audit.record({ entity: 'tag', entityId: id, action: 'create', after: tag, companyId });
    return tag;
  }

  async updateTag(companyId: string, id: string, input: { name?: string; color?: string }) {
    try {
      const r = await this.pool.query(
        `UPDATE platform_tags SET name = COALESCE($3, name), color = COALESCE($4, color) WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL RETURNING id, name, color`,
        [id, companyId, input.name ?? null, input.color ?? null]);
      if (!r.rows[0]) throw new NotFoundException('Tag not found');
      await this.audit.record({ entity: 'tag', entityId: id, action: 'update', after: r.rows[0], companyId });
      return r.rows[0];
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('A tag with that name already exists');
      throw e;
    }
  }

  async deleteTag(companyId: string, id: string) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const r = await c.query('UPDATE platform_tags SET deleted_at = now() WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL RETURNING id, name', [id, companyId]);
      if (!r.rows[0]) throw new NotFoundException('Tag not found');
      await c.query('DELETE FROM platform_tag_links WHERE tag_id = $1', [id]);
      await this.audit.record({ entity: 'tag', entityId: id, action: 'delete', before: r.rows[0], companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }

  async entityTags(companyId: string, ref: EntityRef) {
    return (await this.pool.query(
      `SELECT t.id, t.name, t.color FROM platform_tag_links l JOIN platform_tags t ON t.id = l.tag_id
        WHERE l.company_id = $1 AND l.entity_type = $2 AND l.entity_id = $3 AND t.deleted_at IS NULL ORDER BY lower(t.name)`,
      [companyId, ref.entityType, ref.entityId])).rows;
  }

  async tagEntity(companyId: string, ref: EntityRef, tagId: string) {
    const t = await this.pool.query('SELECT 1 FROM platform_tags WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [tagId, companyId]);
    if (!t.rowCount) throw new NotFoundException('Tag not found');
    const r = await this.pool.query(
      'INSERT INTO platform_tag_links (tag_id, company_id, entity_type, entity_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [tagId, companyId, ref.entityType, ref.entityId]);
    if (r.rowCount) await this.audit.record({ entity: ref.entityType, entityId: ref.entityId, action: 'tag', after: { tagId }, companyId });
    return this.entityTags(companyId, ref);
  }

  async untagEntity(companyId: string, ref: EntityRef, tagId: string) {
    const r = await this.pool.query('DELETE FROM platform_tag_links WHERE tag_id = $1 AND company_id = $2 AND entity_type = $3 AND entity_id = $4', [tagId, companyId, ref.entityType, ref.entityId]);
    if (r.rowCount) await this.audit.record({ entity: ref.entityType, entityId: ref.entityId, action: 'untag', before: { tagId }, companyId });
  }

  // ---- comments -----------------------------------------------------------------

  async listComments(companyId: string, ref: EntityRef) {
    return (await this.pool.query(
      `SELECT c.id, c.parent_id, c.author_id, u.full_name AS author_name, c.body, c.created_at, c.edited_at
         FROM platform_comments c JOIN iam_users u ON u.id = c.author_id
        WHERE c.company_id = $1 AND c.entity_type = $2 AND c.entity_id = $3 AND c.deleted_at IS NULL ORDER BY c.created_at, c.id`,
      [companyId, ref.entityType, ref.entityId])).rows;
  }

  async addComment(user: AuthUser, companyId: string, ref: EntityRef, input: { body: string; parentId?: string }) {
    if (input.parentId) {
      const p = await this.pool.query('SELECT 1 FROM platform_comments WHERE id = $1 AND company_id = $2 AND entity_type = $3 AND entity_id = $4 AND deleted_at IS NULL', [input.parentId, companyId, ref.entityType, ref.entityId]);
      if (!p.rowCount) throw new BadRequestException('Parent comment not found on this record');
    }
    const id = uuidv7();
    await this.pool.query(
      'INSERT INTO platform_comments (id, company_id, entity_type, entity_id, parent_id, author_id, body) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [id, companyId, ref.entityType, ref.entityId, input.parentId ?? null, user.id, input.body]);
    await this.audit.record({ entity: 'comment', entityId: id, action: 'create', after: { ...ref, body: input.body }, companyId });
    return (await this.listComments(companyId, ref)).find((c) => c.id === id);
  }

  async editComment(user: AuthUser, companyId: string, id: string, body: string) {
    const r = await this.pool.query(
      'UPDATE platform_comments SET body = $4, edited_at = now() WHERE id = $1 AND company_id = $2 AND author_id = $3 AND deleted_at IS NULL RETURNING id, body, edited_at', [id, companyId, user.id, body]);
    if (!r.rows[0]) throw new NotFoundException('Comment not found');
    await this.audit.record({ entity: 'comment', entityId: id, action: 'update', after: { body }, companyId });
    return r.rows[0];
  }

  async deleteComment(user: AuthUser, companyId: string, id: string, canModerate: boolean) {
    const r = await this.pool.query('SELECT author_id, body FROM platform_comments WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]);
    if (!r.rows[0]) throw new NotFoundException('Comment not found');
    if (r.rows[0].author_id !== user.id && !canModerate) throw new ForbiddenException('Only the author can delete this comment');
    await this.pool.query('UPDATE platform_comments SET deleted_at = now() WHERE id = $1', [id]);
    await this.audit.record({ entity: 'comment', entityId: id, action: 'delete', before: { body: r.rows[0].body }, companyId });
  }

  // ---- attachments --------------------------------------------------------------

  private root() { return resolve(this.config.STORAGE_DIR); }
  private pathFor(key: string) {
    const p = resolve(this.root(), key);
    if (!p.startsWith(this.root() + sep)) throw new BadRequestException('Invalid storage key');
    return p;
  }

  async listAttachments(companyId: string, ref: EntityRef) {
    return (await this.pool.query(
      `SELECT a.id, a.filename, a.content_type, a.size_bytes, a.sha256, a.created_at, a.uploaded_by, u.full_name AS uploaded_by_name
         FROM platform_attachments a JOIN iam_users u ON u.id = a.uploaded_by
        WHERE a.company_id = $1 AND a.entity_type = $2 AND a.entity_id = $3 AND a.deleted_at IS NULL ORDER BY a.created_at, a.id`,
      [companyId, ref.entityType, ref.entityId])).rows;
  }

  async upload(user: AuthUser, companyId: string, ref: EntityRef, file: { filename: string; contentType: string; data: Buffer }) {
    if (!file.data.length) throw new BadRequestException('Empty file');
    if (file.data.length > this.config.MAX_UPLOAD_MB * 1024 * 1024) throw new BadRequestException(`File exceeds ${this.config.MAX_UPLOAD_MB} MB`);
    const id = uuidv7();
    const sha = createHash('sha256').update(file.data).digest('hex');
    const key = `${companyId}/${sha.slice(0, 2)}/${randomUUID()}`;
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.data, { flag: 'wx', mode: 0o600 });
    const filename = safeFilename(file.filename);
    try {
      await this.pool.query(
        `INSERT INTO platform_attachments (id, company_id, entity_type, entity_id, filename, content_type, size_bytes, sha256, storage_key, uploaded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [id, companyId, ref.entityType, ref.entityId, filename, file.contentType, file.data.length, sha, key, user.id]);
    } catch (e) { await unlink(path).catch(() => undefined); throw e; }
    await this.audit.record({ entity: 'attachment', entityId: id, action: 'create', after: { ...ref, filename, size: file.data.length, sha256: sha }, companyId });
    return { id, filename, contentType: file.contentType, sizeBytes: file.data.length, sha256: sha };
  }

  async download(companyId: string, id: string) {
    const r = await this.pool.query('SELECT filename, content_type, storage_key, sha256 FROM platform_attachments WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]);
    if (!r.rows[0]) throw new NotFoundException('Attachment not found');
    const data = await readFile(this.pathFor(r.rows[0].storage_key)).catch(() => { throw new NotFoundException('Attachment content is missing'); });
    if (createHash('sha256').update(data).digest('hex') !== r.rows[0].sha256) throw new ConflictException('Attachment failed its integrity check');
    return { filename: r.rows[0].filename as string, contentType: r.rows[0].content_type as string, data };
  }

  /** Soft delete: the file is kept on disk for the retention period; the record disappears from lists. */
  async deleteAttachment(companyId: string, id: string) {
    const r = await this.pool.query('UPDATE platform_attachments SET deleted_at = now() WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL RETURNING filename', [id, companyId]);
    if (!r.rows[0]) throw new NotFoundException('Attachment not found');
    await this.audit.record({ entity: 'attachment', entityId: id, action: 'delete', before: { filename: r.rows[0].filename }, companyId });
  }

  // ---- notifications ------------------------------------------------------------

  /** Creates an in-app notification and, when `email` is set, queues a message for the user's address. */
  async notify(n: { userId: string; companyId?: string | null; type: string; title: string; body?: string; link?: string; email?: boolean }) {
    const id = uuidv7();
    await this.pool.query(
      'INSERT INTO platform_notifications (id, company_id, user_id, type, title, body, link) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [id, n.companyId ?? null, n.userId, n.type, n.title, n.body ?? null, n.link ?? null]);
    if (n.email) {
      const u = await this.pool.query('SELECT email FROM iam_users WHERE id = $1 AND deleted_at IS NULL', [n.userId]);
      if (u.rows[0]) await this.queueEmail(u.rows[0].email, n.title, [n.body, n.link ? `${this.config.PUBLIC_URL}${n.link}` : null].filter(Boolean).join('\n\n') || n.title);
    }
    return id;
  }

  async listNotifications(userId: string, opts: { unreadOnly?: boolean; limit?: number }) {
    const rows = (await this.pool.query(
      `SELECT id, company_id, type, title, body, link, created_at, read_at FROM platform_notifications
        WHERE user_id = $1 AND ($2::boolean IS FALSE OR read_at IS NULL) ORDER BY created_at DESC, id DESC LIMIT $3`,
      [userId, !!opts.unreadOnly, Math.min(Math.max(opts.limit ?? 50, 1), 200)])).rows;
    const unread = (await this.pool.query('SELECT count(*)::int AS n FROM platform_notifications WHERE user_id = $1 AND read_at IS NULL', [userId])).rows[0].n;
    return { unread, items: rows };
  }

  async markRead(userId: string, ids: string[] | 'all') {
    await this.pool.query(
      `UPDATE platform_notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL AND ($2::boolean OR id = ANY($3::uuid[]))`,
      [userId, ids === 'all', ids === 'all' ? [] : ids]);
  }

  // ---- email outbox (SMTP) ------------------------------------------------------

  async queueEmail(to: string, subject: string, text: string, attachment?: { filename: string; contentType: string; content: Buffer }) {
    const id = uuidv7();
    await this.pool.query('INSERT INTO platform_email_outbox (id, to_email, subject, body_text, attachment_name, attachment_type, attachment) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, to, subject.replace(/[\r\n]+/g, ' ').slice(0, 300), text, attachment ? safeFilename(attachment.filename) : null, attachment?.contentType ?? null, attachment?.content ?? null]);
    return id;
  }

  /** Sends due messages; failures back off exponentially and become `failed` after 5 attempts. */
  async flushEmail(transport = this.transport()): Promise<{ sent: number; failed: number }> {
    if (!transport) return { sent: 0, failed: 0 };
    let sent = 0, failed = 0;
    const due = (await this.pool.query(
      `SELECT id, to_email, subject, body_text, attempts, attachment_name, attachment_type, attachment FROM platform_email_outbox WHERE status = 'pending' AND next_attempt_at <= now() ORDER BY created_at LIMIT 50 FOR UPDATE SKIP LOCKED`)).rows;
    for (const m of due) {
      try {
        await transport.sendMail({ from: this.config.MAIL_FROM, to: m.to_email, subject: m.subject, text: m.body_text, ...(m.attachment ? { attachments: [{ filename: m.attachment_name, contentType: m.attachment_type, content: m.attachment }] } : {}) });
        await this.pool.query(`UPDATE platform_email_outbox SET status = 'sent', sent_at = now(), attachment = NULL, attempts = attempts + 1, last_error = NULL WHERE id = $1`, [m.id]);
        sent++;
      } catch (e) {
        const attempts = m.attempts + 1;
        await this.pool.query(
          `UPDATE platform_email_outbox SET attempts = $2, last_error = $3, status = CASE WHEN $2 >= 5 THEN 'failed' ELSE 'pending' END, next_attempt_at = now() + ($2 * $2 * interval '1 minute') WHERE id = $1`,
          [m.id, attempts, String((e as Error).message).slice(0, 500)]);
        failed++;
      }
    }
    return { sent, failed };
  }

  private mailer?: { sendMail(m: Record<string, unknown>): Promise<unknown> };
  private transport() {
    if (!this.config.SMTP_URL) return undefined;
    return (this.mailer ??= nodemailer.createTransport(this.config.SMTP_URL));
  }

  onModuleInit() {
    if (this.config.SMTP_URL && this.config.NODE_ENV !== 'test') {
      this.timer = setInterval(() => void this.flushEmail().catch(() => undefined), 15_000);
      this.timer.unref();
    }
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
}
