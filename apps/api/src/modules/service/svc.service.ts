import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { canMove, covered, dueAt, pausedMinutesBetween, slaState, warrantyEnd, type Priority } from './svc-rules';

type Row = Record<string, unknown>;
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);
const FMT: Record<string, string> = { SVC_TICKET: 'TK-{N:5}', SVC_ARTICLE: 'KB-{N:4}', SVC_WARRANTY: 'WR-{N:5}' };
const DEFAULT_TARGETS: [Priority, number, number][] = [['urgent', 60, 240], ['high', 240, 1440], ['normal', 480, 4320], ['low', 1440, 10080]];
const TICKET_COLS = `t.id, t.number, t.subject, t.status, t.priority, t.category, t.channel, t.in_warranty, t.assignee_id, t.party_id, p.legal_name AS customer, t.product_id, t.warranty_id, t.created_at, t.response_due_at, t.resolve_due_at, t.first_response_at, t.resolved_at, t.paused_at`;

@Injectable()
export class SvcService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }
  private async number(companyId: string, docType: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, docType, today(), c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType, format: FMT[docType]!, reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, docType, today(), c);
    }
  }
  private async customer(companyId: string, id: string) { if (!(await this.q('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND is_customer', [id, companyId]))[0]) throw new BadRequestException('Unknown customer'); }
  private async agent(id: string | null | undefined) { if (id && !(await this.q('SELECT 1 FROM iam_users WHERE id = $1', [id]))[0]) throw new BadRequestException('Unknown assignee'); }

  // ---- SLA policies ----------------------------------------------------------------------------------------------------------
  async policies(companyId: string): Promise<Row[]> {
    const rows = await this.q('SELECT id, name, is_default FROM svc_sla_policies WHERE company_id = $1 ORDER BY name', [companyId]);
    if (!rows.length) { await this.insertPolicy(companyId, 'Standard', true, DEFAULT_TARGETS.map(([priority, r, s]) => ({ priority, responseMinutes: r, resolveMinutes: s }))); return this.policies(companyId); }
    const t = await this.q('SELECT policy_id, priority, response_minutes, resolve_minutes FROM svc_sla_targets WHERE policy_id = ANY($1)', [rows.map((r) => r.id)]);
    return rows.map((r) => ({ ...r, targets: t.filter((x) => x.policy_id === r.id).map(({ priority, response_minutes, resolve_minutes }) => ({ priority, responseMinutes: response_minutes, resolveMinutes: resolve_minutes })) }));
  }
  private async insertPolicy(companyId: string, name: string, isDefault: boolean, targets: { priority: string; responseMinutes: number; resolveMinutes: number }[]) {
    const id = uuidv7();
    await this.tx(async (c) => {
      if (isDefault) await this.q('UPDATE svc_sla_policies SET is_default = false WHERE company_id = $1', [companyId], c);
      try { await this.q('INSERT INTO svc_sla_policies (id, company_id, name, is_default) VALUES ($1,$2,$3,$4)', [id, companyId, name, isDefault], c); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A policy with this name already exists'); throw e; }
      for (const t of targets) await this.q('INSERT INTO svc_sla_targets (policy_id, priority, response_minutes, resolve_minutes) VALUES ($1,$2,$3,$4)', [id, t.priority, t.responseMinutes, t.resolveMinutes], c);
    });
    return id;
  }
  async addPolicy(companyId: string, user: AuthUser, i: { name: string; isDefault?: boolean; targets: { priority: string; responseMinutes: number; resolveMinutes: number }[] }) {
    await this.policies(companyId); // make sure the standard policy exists before another one becomes the default
    const id = await this.insertPolicy(companyId, i.name, !!i.isDefault, i.targets);
    await this.audit.record({ entity: 'svc_sla_policy', entityId: id, action: 'create', after: i, companyId, actor: who(user) });
    return (await this.policies(companyId)).find((p) => p.id === id)!;
  }
  private async target(policyId: string, priority: string, c?: PoolClient) { return (await this.q('SELECT response_minutes, resolve_minutes FROM svc_sla_targets WHERE policy_id = $1 AND priority = $2', [policyId, priority], c))[0]!; }

  // ---- warranties --------------------------------------------------------------------------------------------------------------
  async warranties(companyId: string, f: { partyId?: string; serial?: string }): Promise<Row[]> {
    const rows = await this.q(`SELECT w.id, w.number, w.party_id, p.legal_name AS customer, w.product_id, pr.sku, w.serial_no, w.starts_on::text AS starts_on, w.months, w.ends_on::text AS ends_on, w.terms, w.status
      FROM svc_warranties w JOIN md_parties p ON p.id = w.party_id JOIN md_products pr ON pr.id = w.product_id WHERE w.company_id = $1 AND ($2::uuid IS NULL OR w.party_id = $2) AND ($3::text IS NULL OR lower(w.serial_no) = lower($3)) ORDER BY w.ends_on DESC LIMIT 500`, [companyId, f.partyId ?? null, f.serial ?? null]);
    return rows.map((r) => ({ ...r, covered: covered({ status: r.status as string, startsOn: r.starts_on as string, endsOn: r.ends_on as string }, today()) }));
  }
  async addWarranty(companyId: string, user: AuthUser, i: { partyId: string; productId: string; serialNo?: string | null; startsOn: string; months: number; terms?: string | null }) {
    await this.customer(companyId, i.partyId);
    if (!(await this.q('SELECT 1 FROM md_products WHERE id = $1 AND company_id = $2', [i.productId, companyId]))[0]) throw new BadRequestException('Unknown product');
    if (i.serialNo && (await this.q(`SELECT 1 FROM svc_warranties WHERE company_id = $1 AND product_id = $2 AND lower(serial_no) = lower($3) AND status = 'active'`, [companyId, i.productId, i.serialNo]))[0]) throw new ConflictException('This serial number already has an active warranty');
    const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, 'SVC_WARRANTY', c);
      await this.q('INSERT INTO svc_warranties (id, company_id, number, party_id, product_id, serial_no, starts_on, months, ends_on, terms, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, companyId, no, i.partyId, i.productId, i.serialNo ?? null, i.startsOn, i.months, warrantyEnd(i.startsOn, i.months), i.terms ?? null, user.id], c);
      await this.audit.record({ entity: 'svc_warranty', entityId: id, action: 'create', after: { number: no, ...i }, companyId, actor: who(user) }, c);
    });
    return (await this.warranties(companyId, {})).find((w) => w.id === id)!;
  }
  async voidWarranty(companyId: string, user: AuthUser, id: string, reason: string) {
    const r = await this.q(`UPDATE svc_warranties SET status = 'void', void_reason = $3 WHERE id = $1 AND company_id = $2 AND status = 'active' RETURNING id`, [id, companyId, reason]);
    if (!r[0]) throw new ConflictException('Warranty not found or already void');
    await this.audit.record({ entity: 'svc_warranty', entityId: id, action: 'void', after: { reason }, companyId, actor: who(user) });
    return (await this.warranties(companyId, {})).find((w) => w.id === id)!;
  }

  // ---- tickets -----------------------------------------------------------------------------------------------------------------------
  private async decorate(rows: Row[]): Promise<Row[]> {
    const now = new Date();
    return rows.map((r) => {
      const created = r.created_at as Date; const open = !['resolved', 'closed'].includes(r.status as string);
      const resp = slaState(created, r.response_due_at as Date, (r.first_response_at as Date | null), now);
      const reso = slaState(created, r.resolve_due_at as Date, (r.resolved_at as Date | null), now);
      return { ...r, responseSla: r.paused_at && open && !r.first_response_at ? 'ok' : resp, resolveSla: r.paused_at && open ? 'ok' : reso };
    });
  }
  async tickets(companyId: string, f: { status?: string; priority?: string; assigneeId?: string; breached?: boolean }): Promise<Row[]> {
    const rows = await this.decorate(await this.q(`SELECT ${TICKET_COLS} FROM svc_tickets t JOIN md_parties p ON p.id = t.party_id WHERE t.company_id = $1 AND ($2::text IS NULL OR t.status = $2) AND ($3::text IS NULL OR t.priority = $3) AND ($4::uuid IS NULL OR t.assignee_id = $4)
      ORDER BY CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.resolve_due_at LIMIT 500`, [companyId, f.status ?? null, f.priority ?? null, f.assigneeId ?? null]));
    return f.breached ? rows.filter((r) => r.responseSla === 'breached' || r.resolveSla === 'breached') : rows;
  }
  async ticket(companyId: string, id: string) {
    const t = (await this.decorate(await this.q(`SELECT ${TICKET_COLS}, t.description, t.contact_email, t.resolution, t.article_id, t.policy_id FROM svc_tickets t JOIN md_parties p ON p.id = t.party_id WHERE t.id = $1 AND t.company_id = $2`, [id, companyId])))[0];
    if (!t) throw new NotFoundException('Ticket not found');
    const comments = await this.q('SELECT seq::text AS seq, body, internal, author_name, created_at FROM svc_ticket_comments WHERE ticket_id = $1 ORDER BY seq', [id]);
    return { ...t, comments };
  }
  async createTicket(companyId: string, user: AuthUser, i: { subject: string; description?: string | null; partyId: string; contactEmail?: string | null; productId?: string | null; warrantyId?: string | null; category?: string | null; channel?: string; priority?: Priority; assigneeId?: string | null; policyId?: string }) {
    await this.customer(companyId, i.partyId); await this.agent(i.assigneeId);
    if (i.productId && !(await this.q('SELECT 1 FROM md_products WHERE id = $1 AND company_id = $2', [i.productId, companyId]))[0]) throw new BadRequestException('Unknown product');
    let inWarranty = false; let productId = i.productId ?? null;
    if (i.warrantyId) {
      const w = (await this.warranties(companyId, {})).find((x) => x.id === i.warrantyId); if (!w) throw new BadRequestException('Unknown warranty');
      if (w.party_id !== i.partyId) throw new BadRequestException('The warranty belongs to a different customer');
      inWarranty = w.covered as boolean; productId = productId ?? (w.product_id as string);
    }
    const policies = await this.policies(companyId); const pol = i.policyId ? policies.find((p) => p.id === i.policyId) : policies.find((p) => p.is_default);
    if (!pol) throw new BadRequestException('Unknown SLA policy');
    const priority = i.priority ?? 'normal'; const tg = await this.target(pol.id as string, priority); const created = new Date(); const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, 'SVC_TICKET', c);
      await this.q(`INSERT INTO svc_tickets (id, company_id, number, subject, description, party_id, contact_email, product_id, warranty_id, in_warranty, category, channel, priority, assignee_id, policy_id, response_due_at, resolve_due_at, created_at, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`, [id, companyId, no, i.subject, i.description ?? null, i.partyId, i.contactEmail ?? null, productId, i.warrantyId ?? null, inWarranty, i.category ?? null, i.channel ?? 'email', priority, i.assigneeId ?? null, pol.id, dueAt(created, tg.response_minutes as number, 0), dueAt(created, tg.resolve_minutes as number, 0), created, user.id], c);
      await this.audit.record({ entity: 'svc_ticket', entityId: id, action: 'create', after: { number: no, priority, inWarranty }, companyId, actor: who(user) }, c);
    });
    return this.ticket(companyId, id);
  }
  private async lock(companyId: string, id: string, c: PoolClient) { const t = (await this.q('SELECT * FROM svc_tickets WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId], c))[0]; if (!t) throw new NotFoundException('Ticket not found'); return t; }
  /** Priority change: the SLA windows are recomputed from creation, keeping the time already spent waiting for the customer. */
  async update(companyId: string, user: AuthUser, id: string, i: { priority?: Priority; assigneeId?: string | null; category?: string | null }) {
    await this.agent(i.assigneeId);
    await this.tx(async (c) => {
      const t = await this.lock(companyId, id, c); if (['resolved', 'closed'].includes(t.status as string)) throw new ConflictException('The ticket is already resolved');
      const priority = i.priority ?? (t.priority as Priority); const tg = await this.target(t.policy_id as string, priority, c);
      await this.q('UPDATE svc_tickets SET priority = $2, assignee_id = CASE WHEN $3 THEN $4::uuid ELSE assignee_id END, category = CASE WHEN $5 THEN $6 ELSE category END, response_due_at = $7, resolve_due_at = $8 WHERE id = $1',
        [id, priority, 'assigneeId' in i, i.assigneeId ?? null, 'category' in i, i.category ?? null, dueAt(t.created_at as Date, tg.response_minutes as number, t.paused_total_minutes as number), dueAt(t.created_at as Date, tg.resolve_minutes as number, t.paused_total_minutes as number)], c);
      await this.audit.record({ entity: 'svc_ticket', entityId: id, action: 'update', after: i, companyId, actor: who(user) }, c);
    });
    return this.ticket(companyId, id);
  }
  async comment(companyId: string, user: AuthUser, id: string, i: { body: string; internal?: boolean }) {
    await this.tx(async (c) => {
      const t = await this.lock(companyId, id, c); if (t.status === 'closed') throw new ConflictException('The ticket is closed');
      await this.q('INSERT INTO svc_ticket_comments (ticket_id, company_id, body, internal, author_id, author_name) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, i.body, !!i.internal, user.id, user.email], c);
      // the first public reply from the team stops the response clock
      if (!i.internal && !t.first_response_at) await this.q(`UPDATE svc_tickets SET first_response_at = now(), status = CASE WHEN status = 'new' THEN 'open' ELSE status END WHERE id = $1`, [id], c);
      await this.audit.record({ entity: 'svc_ticket', entityId: id, action: 'comment', after: { internal: !!i.internal }, companyId, actor: who(user) }, c);
    });
    return this.ticket(companyId, id);
  }
  async setStatus(companyId: string, user: AuthUser, id: string, i: { status: 'open' | 'waiting_customer' | 'resolved' | 'closed'; resolution?: string; articleId?: string | null }) {
    await this.tx(async (c) => {
      const t = await this.lock(companyId, id, c);
      if (!canMove(t.status as string, i.status)) throw new ConflictException(`Cannot go from ${t.status as string} to ${i.status}`);
      if (i.status === 'resolved' && !i.resolution) throw new BadRequestException('Describe the resolution');
      if (i.articleId && !(await this.q('SELECT 1 FROM svc_articles WHERE id = $1 AND company_id = $2', [i.articleId, companyId], c))[0]) throw new BadRequestException('Unknown article');
      const now = new Date(); let paused = t.paused_total_minutes as number; let pausedAt = t.paused_at as Date | null;
      if (i.status === 'waiting_customer') pausedAt = now;
      else if (pausedAt) { paused += pausedMinutesBetween(pausedAt, now); pausedAt = null; }
      const tg = await this.target(t.policy_id as string, t.priority as string, c);
      await this.q(`UPDATE svc_tickets SET status = $2, paused_at = $3, paused_total_minutes = $4, response_due_at = $5, resolve_due_at = $6,
          resolved_at = CASE WHEN $2 = 'resolved' THEN now() WHEN $2 = 'open' THEN NULL ELSE resolved_at END, closed_at = CASE WHEN $2 = 'closed' THEN now() ELSE closed_at END,
          resolution = COALESCE($7, resolution), article_id = COALESCE($8, article_id) WHERE id = $1`,
      [id, i.status, pausedAt, paused, dueAt(t.created_at as Date, tg.response_minutes as number, paused), dueAt(t.created_at as Date, tg.resolve_minutes as number, paused), i.resolution ?? null, i.articleId ?? null], c);
      await this.audit.record({ entity: 'svc_ticket', entityId: id, action: i.status, after: i, companyId, actor: who(user) }, c);
    });
    return this.ticket(companyId, id);
  }

  // ---- knowledge base -------------------------------------------------------------------------------------------------------------------
  async articles(companyId: string, f: { q?: string; status?: string }) {
    const like = f.q ? `%${f.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%` : null;
    return this.q(`SELECT id, number, title, category, status, views, helpful, not_helpful, updated_at FROM svc_articles WHERE company_id = $1 AND ($2::text IS NULL OR status = $2) AND ($3::text IS NULL OR title ILIKE $3 OR body ILIKE $3 OR category ILIKE $3)
      ORDER BY (CASE WHEN $3::text IS NOT NULL AND title ILIKE $3 THEN 0 ELSE 1 END), helpful DESC, updated_at DESC LIMIT 200`, [companyId, f.status ?? null, like]);
  }
  async article(companyId: string, id: string, view = false) {
    const a = (await this.q(`UPDATE svc_articles SET views = views + $3 WHERE id = $1 AND company_id = $2 RETURNING id, number, title, body, category, status, views, helpful, not_helpful, updated_at`, [id, companyId, view ? 1 : 0]))[0];
    if (!a) throw new NotFoundException('Article not found'); return a;
  }
  async addArticle(companyId: string, user: AuthUser, i: { title: string; body: string; category?: string | null; publish?: boolean }) {
    const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, 'SVC_ARTICLE', c);
      await this.q('INSERT INTO svc_articles (id, company_id, number, title, body, category, status, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, no, i.title, i.body, i.category ?? null, i.publish ? 'published' : 'draft', user.id], c);
      await this.audit.record({ entity: 'svc_article', entityId: id, action: 'create', after: { number: no, title: i.title }, companyId, actor: who(user) }, c);
    });
    return this.article(companyId, id);
  }
  async updateArticle(companyId: string, user: AuthUser, id: string, i: { title?: string; body?: string; category?: string | null; status?: string }) {
    const r = await this.q('UPDATE svc_articles SET title = COALESCE($3, title), body = COALESCE($4, body), category = CASE WHEN $5 THEN $6 ELSE category END, status = COALESCE($7, status), updated_at = now() WHERE id = $1 AND company_id = $2 RETURNING id', [id, companyId, i.title ?? null, i.body ?? null, 'category' in i, i.category ?? null, i.status ?? null]);
    if (!r[0]) throw new NotFoundException('Article not found');
    await this.audit.record({ entity: 'svc_article', entityId: id, action: 'update', after: { ...i, body: i.body ? '[updated]' : undefined }, companyId, actor: who(user) });
    return this.article(companyId, id);
  }
  async rate(companyId: string, id: string, helpful: boolean) {
    const r = await this.q(`UPDATE svc_articles SET helpful = helpful + $3, not_helpful = not_helpful + $4 WHERE id = $1 AND company_id = $2 AND status = 'published' RETURNING id`, [id, companyId, helpful ? 1 : 0, helpful ? 0 : 1]);
    if (!r[0]) throw new NotFoundException('Published article not found'); return this.article(companyId, id);
  }

  /** Service desk dashboard: backlog, SLA compliance on closed windows, breached tickets and resolution time. */
  async summary(companyId: string) {
    const all = await this.decorate(await this.q(`SELECT ${TICKET_COLS} FROM svc_tickets t JOIN md_parties p ON p.id = t.party_id WHERE t.company_id = $1`, [companyId]));
    const open = all.filter((t) => !['resolved', 'closed'].includes(t.status as string));
    const judged = all.filter((t) => ['met', 'met_late'].includes(t.resolveSla as string)); const metOk = judged.filter((t) => t.resolveSla === 'met').length;
    const respJudged = all.filter((t) => ['met', 'met_late'].includes(t.responseSla as string)); const respOk = respJudged.filter((t) => t.responseSla === 'met').length;
    const done = all.filter((t) => t.resolved_at);
    const avg = done.length ? done.reduce((a, t) => a + ((t.resolved_at as Date).getTime() - (t.created_at as Date).getTime()), 0) / done.length / 3600000 : null;
    const by = (k: string) => Object.fromEntries([...new Set(open.map((t) => t[k] as string))].map((v) => [v, open.filter((t) => t[k] === v).length]));
    return { open: open.length, byStatus: by('status'), byPriority: by('priority'), breached: open.filter((t) => t.responseSla === 'breached' || t.resolveSla === 'breached').length, atRisk: open.filter((t) => t.responseSla === 'at_risk' || t.resolveSla === 'at_risk').length,
      resolveCompliance: judged.length ? ((metOk / judged.length) * 100).toFixed(1) : null, responseCompliance: respJudged.length ? ((respOk / respJudged.length) * 100).toFixed(1) : null, avgResolutionHours: avg === null ? null : Math.round(avg * 10) / 10, inWarranty: open.filter((t) => t.in_warranty).length };
  }
}
