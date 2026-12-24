import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Pool } from 'pg';
import { z } from 'zod';
import { loadConfig } from '../../config';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { decryptSecret, encryptSecret } from '../iam/crypto-secrets';
import type { AuthUser } from '../iam/iam.service';
import { AUTO_DISABLE_AFTER, MAX_ATTEMPTS, newWebhookSecret, nextDelay, signBody, validPattern } from './events';
import { OutboundError, safeRequest, validateUrl } from './net-guard';

type Row = Record<string, unknown>;
const events = z.array(z.string().refine(validPattern, 'Use entity.action, entity.*, *.action or *')).min(1).max(50);
export const endpointIn = z.object({ name: z.string().trim().min(1).max(100), url: z.string().trim().max(500), events, active: z.boolean().optional() });
export const endpointUpdate = endpointIn.partial();
export const deliveriesQ = z.object({ endpointId: z.string().uuid().optional(), status: z.enum(['pending', 'delivered', 'failed']).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
const who = (u: AuthUser) => ({ id: u.id, email: u.email });

@Injectable()
export class WebhooksService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout; private busy = false; private ticks = 0;
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}
  private get allowPrivate() { return loadConfig().OUTBOUND_ALLOW_PRIVATE === 'true'; }
  onModuleInit() { if (loadConfig().NODE_ENV === 'test') return; this.timer = setInterval(() => { void this.tick(); }, 5000); this.timer.unref(); }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  private async tick() { if (this.busy) return; this.busy = true; try { await this.deliverDue(); if (++this.ticks % 720 === 0) await this.purge(); } catch { /* retried on the next tick */ } finally { this.busy = false; } }
  private q(sql: string, p: unknown[] = []) { return this.pool.query(sql, p).then((r) => r.rows as Row[]); }
  private checkUrl(url: string) { try { validateUrl(url, this.allowPrivate); } catch (e) { throw new BadRequestException((e as Error).message); } }
  private pub(r: Row) { return { id: r.id, name: r.name, url: r.url, events: r.events, active: r.active, consecutiveFailures: r.consecutive_failures, disabledReason: r.disabled_reason, createdAt: r.created_at, pending: r.pending, failed: r.failed, lastDeliveredAt: r.last_delivered_at }; }

  async list(companyId: string) {
    return (await this.q(`SELECT e.*, (SELECT count(*)::int FROM wh_deliveries d WHERE d.endpoint_id = e.id AND d.status = 'pending') AS pending, (SELECT count(*)::int FROM wh_deliveries d WHERE d.endpoint_id = e.id AND d.status = 'failed') AS failed,
        (SELECT max(delivered_at) FROM wh_deliveries d WHERE d.endpoint_id = e.id) AS last_delivered_at FROM wh_endpoints e WHERE e.company_id = $1 ORDER BY e.name`, [companyId])).map((r) => this.pub(r));
  }
  async create(companyId: string, user: AuthUser, i: z.infer<typeof endpointIn>) {
    this.checkUrl(i.url); const secret = newWebhookSecret(); const id = uuidv7();
    try { await this.q('INSERT INTO wh_endpoints (id, company_id, name, url, secret_enc, events, active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, i.name, i.url, encryptSecret(secret), i.events, i.active ?? true, user.id]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A webhook with that name already exists'); throw e; }
    await this.audit.record({ entity: 'webhook_endpoint', entityId: id, action: 'create', after: { name: i.name, url: i.url, events: i.events }, companyId, actor: who(user) });
    return { ...(await this.get(companyId, id)), secret, notice: 'Store the signing secret now; it cannot be shown again.' };
  }
  private async get(companyId: string, id: string) { const r = (await this.list(companyId)).find((x) => x.id === id); if (!r) throw new NotFoundException('Webhook not found'); return r; }
  async update(companyId: string, user: AuthUser, id: string, i: z.infer<typeof endpointUpdate>) {
    const cur = (await this.q('SELECT * FROM wh_endpoints WHERE id = $1 AND company_id = $2', [id, companyId]))[0]; if (!cur) throw new NotFoundException('Webhook not found'); if (i.url) this.checkUrl(i.url);
    const active = i.active ?? (cur.active as boolean);
    await this.q('UPDATE wh_endpoints SET name = $2, url = $3, events = $4, active = $5, consecutive_failures = CASE WHEN $5 AND NOT active THEN 0 ELSE consecutive_failures END, disabled_reason = CASE WHEN $5 THEN NULL ELSE disabled_reason END WHERE id = $1', [id, i.name ?? cur.name, i.url ?? cur.url, i.events ?? cur.events, active]);
    await this.audit.record({ entity: 'webhook_endpoint', entityId: id, action: 'update', after: i, companyId, actor: who(user) }); return this.get(companyId, id);
  }
  async rotate(companyId: string, user: AuthUser, id: string) {
    await this.get(companyId, id); const secret = newWebhookSecret(); await this.q('UPDATE wh_endpoints SET secret_enc = $2 WHERE id = $1', [id, encryptSecret(secret)]);
    await this.audit.record({ entity: 'webhook_endpoint', entityId: id, action: 'rotate', after: {}, companyId, actor: who(user) }); return { ...(await this.get(companyId, id)), secret, notice: 'The previous secret stopped working.' };
  }
  async remove(companyId: string, user: AuthUser, id: string) {
    await this.get(companyId, id); await this.q('DELETE FROM wh_endpoints WHERE id = $1', [id]); await this.audit.record({ entity: 'webhook_endpoint', entityId: id, action: 'delete', after: {}, companyId, actor: who(user) }); return { deleted: true };
  }
  async deliveries(companyId: string, q: z.infer<typeof deliveriesQ>) {
    const p: unknown[] = [companyId]; const w = ['d.company_id = $1']; if (q.endpointId) { p.push(q.endpointId); w.push(`d.endpoint_id = $${p.length}`); } if (q.status) { p.push(q.status); w.push(`d.status = $${p.length}`); } p.push(q.limit);
    return this.q(`SELECT d.id, d.endpoint_id, e.name AS endpoint, d.event_id, d.event_type, d.status, d.attempts, d.next_attempt_at, d.last_status, d.last_error, d.delivered_at, d.created_at FROM wh_deliveries d JOIN wh_endpoints e ON e.id = d.endpoint_id WHERE ${w.join(' AND ')} ORDER BY d.created_at DESC, d.id DESC LIMIT $${p.length}`, p);
  }
  async delivery(companyId: string, id: string) { const r = (await this.q('SELECT * FROM wh_deliveries WHERE id = $1 AND company_id = $2', [id, companyId]))[0]; if (!r) throw new NotFoundException('Delivery not found'); return r; }
  /** Sends a synthetic `ping` event so the receiver can be checked end to end. Nothing is queued. */
  async test(companyId: string, user: AuthUser, id: string) {
    await this.get(companyId, id); const ep = (await this.q('SELECT * FROM wh_endpoints WHERE id = $1', [id]))[0]!;
    const body = JSON.stringify({ id: uuidv7(), type: 'ping', occurredAt: new Date().toISOString(), companyId, entity: 'webhook_endpoint', entityId: id, action: 'ping', actor: user.email, data: { message: 'xERP webhook test' } });
    const r = await this.send(ep, body, 'ping', uuidv7()); await this.audit.record({ entity: 'webhook_endpoint', entityId: id, action: 'test', after: { ok: r.ok, status: r.status }, companyId, actor: who(user) }); return r;
  }
  async redeliver(companyId: string, user: AuthUser, id: string) {
    const d = await this.delivery(companyId, id); await this.q(`UPDATE wh_deliveries SET status = 'pending', next_attempt_at = now(), attempts = 0 WHERE id = $1`, [id]); await this.deliverDue(1, id);
    await this.audit.record({ entity: 'webhook_endpoint', entityId: d.endpoint_id as string, action: 'redeliver', after: { deliveryId: id }, companyId, actor: who(user) }); return this.delivery(companyId, id);
  }

  private async send(ep: Row, body: string, type: string, deliveryId: string): Promise<{ ok: boolean; status: number | null; error: string | null }> {
    const ts = Math.floor(Date.now() / 1000); const secret = decryptSecret(ep.secret_enc as string);
    try {
      const res = await safeRequest(ep.url as string, { method: 'POST', allowPrivate: this.allowPrivate, timeoutMs: 10_000, maxBytes: 4096, body, headers: { 'Content-Type': 'application/json', 'User-Agent': 'xERP-Webhooks/1', 'X-Xerp-Event': type, 'X-Xerp-Delivery': deliveryId, 'X-Xerp-Signature': signBody(secret, body, ts) } });
      const ok = res.status >= 200 && res.status < 300; return { ok, status: res.status, error: ok ? null : `HTTP ${res.status}` };
    } catch (e) { return { ok: false, status: null, error: e instanceof OutboundError ? e.message : ((e as { code?: string }).code ?? (e as Error).message).slice(0, 200) }; }
  }
  /** Claims due deliveries with a lease (safe with several API instances), sends them and records the outcome. Returns how many were attempted. */
  async deliverDue(limit = 20, only?: string): Promise<number> {
    const claimed = await this.q(`UPDATE wh_deliveries SET next_attempt_at = now() + interval '2 minutes' WHERE id IN (SELECT id FROM wh_deliveries WHERE status = 'pending' AND next_attempt_at <= now() ${only ? 'AND id = $2' : ''} ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED) RETURNING id, endpoint_id, event_type, payload, attempts`, only ? [limit, only] : [limit]);
    for (const d of claimed) {
      const ep = (await this.q('SELECT * FROM wh_endpoints WHERE id = $1', [d.endpoint_id]))[0];
      if (!ep || !ep.active) { await this.q(`UPDATE wh_deliveries SET status = 'failed', last_error = 'Endpoint disabled' WHERE id = $1`, [d.id]); continue; }
      const r = await this.send(ep, JSON.stringify(d.payload), d.event_type as string, d.id as string); const attempts = (d.attempts as number) + 1;
      if (r.ok) { await this.q(`UPDATE wh_deliveries SET status = 'delivered', attempts = $2, last_status = $3, last_error = NULL, delivered_at = now() WHERE id = $1`, [d.id, attempts, r.status]); await this.q('UPDATE wh_endpoints SET consecutive_failures = 0 WHERE id = $1', [ep.id]); continue; }
      const delay = attempts < MAX_ATTEMPTS ? nextDelay(attempts) : null;
      await this.q(`UPDATE wh_deliveries SET attempts = $2, last_status = $3, last_error = $4, status = $5, next_attempt_at = now() + make_interval(secs => $6) WHERE id = $1`, [d.id, attempts, r.status, r.error, delay === null ? 'failed' : 'pending', delay ?? 0]);
      const f = (await this.q('UPDATE wh_endpoints SET consecutive_failures = consecutive_failures + 1 WHERE id = $1 RETURNING consecutive_failures', [ep.id]))[0]!.consecutive_failures as number;
      if (f >= AUTO_DISABLE_AFTER) await this.q(`UPDATE wh_endpoints SET active = false, disabled_reason = $2 WHERE id = $1`, [ep.id, `Disabled after ${f} consecutive failed deliveries`]);
    }
    return claimed.length;
  }
  async purge(days = 30) { return (await this.pool.query(`DELETE FROM wh_deliveries WHERE status <> 'pending' AND created_at < now() - make_interval(days => $1)`, [days])).rowCount ?? 0; }
  async catalog(companyId: string) { return (await this.q(`SELECT entity || '.' || action AS type, count(*)::int AS seen FROM audit_log WHERE company_id = $1 AND occurred_at > now() - interval '30 days' AND entity !~ '^(api_client|wh_|webhook|connector|conn_|iam_auth|grc_privacy)' GROUP BY 1 ORDER BY 1`, [companyId])); }
}
