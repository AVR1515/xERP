import { Inject, Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { currentContext } from '../../common/request-context';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { buildPayload, isPublishable, matchesEvent, eventType } from '../integrations/events';

export interface AuditEntry {
  entity: string;
  entityId?: string | null;
  action: string;
  before?: unknown;
  after?: unknown;
  companyId?: string | null;
  actor?: { id: string; email: string } | null;
}

export interface AuditQuery {
  entity?: string;
  entityId?: string;
  actorId?: string;
  action?: string;
  companyId?: string;
  from?: string;
  to?: string;
  limit?: number;
  before?: string; // cursor: id of the last row of the previous page
}

const SENSITIVE = new Set(['password_hash', 'passwordHash', 'token_hash', 'password', 'refreshToken', 'accessToken']);

/** Removes secrets so they can never reach the audit trail. */
export function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([k]) => !SENSITIVE.has(k))
        .map(([k, v]) => [k, sanitize(v)]),
    );
  }
  return value;
}

@Injectable()
export class AuditService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async record(e: AuditEntry, db: Pick<Pool | PoolClient, 'query'> = this.pool): Promise<void> {
    const ctx = currentContext();
    const actor = e.actor === undefined ? ctx?.actor : (e.actor ?? undefined);
    const id = uuidv7(); const companyId = e.companyId === undefined ? (ctx?.companyId ?? null) : e.companyId;
    await db.query(
      `INSERT INTO audit_log (id, actor_user_id, actor_email, company_id, entity, entity_id, action, before, after, request_id, ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        id,
        actor?.id ?? null,
        actor?.email ?? null,
        companyId,
        e.entity,
        e.entityId ?? null,
        e.action,
        e.before === undefined ? null : JSON.stringify(sanitize(e.before)),
        e.after === undefined ? null : JSON.stringify(sanitize(e.after)),
        ctx?.requestId ?? null,
        ctx?.ip ?? null,
      ],
    );
    if (companyId && isPublishable(e.entity)) await this.enqueueWebhooks(db, { id, companyId, entity: e.entity, entityId: e.entityId ?? null, action: e.action, actor: actor?.email ?? null, data: e.after === undefined ? null : sanitize(e.after) });
  }

  /** Transactional outbox: the delivery rows commit (or roll back) together with the change that caused the event. */
  private async enqueueWebhooks(db: Pick<Pool | PoolClient, 'query'>, ev: { id: string; companyId: string; entity: string; entityId: string | null; action: string; actor: string | null; data: unknown }) {
    const eps = (await db.query('SELECT id, events FROM wh_endpoints WHERE company_id = $1 AND active', [ev.companyId])).rows as { id: string; events: string[] }[];
    const type = eventType(ev.entity, ev.action); const hit = eps.filter((x) => matchesEvent(x.events, type)); if (!hit.length) return;
    const payload = JSON.stringify(buildPayload(ev));
    for (const ep of hit) await db.query('INSERT INTO wh_deliveries (id, company_id, endpoint_id, event_id, event_type, payload) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (endpoint_id, event_id) DO NOTHING', [uuidv7(), ev.companyId, ep.id, ev.id, type, payload]);
  }

  async search(q: AuditQuery) {
    const where: string[] = [];
    const args: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      args.push(v);
      where.push(sql.replace('?', `$${args.length}`));
    };
    if (q.entity) add('entity = ?', q.entity);
    if (q.entityId) add('entity_id = ?', q.entityId);
    if (q.actorId) add('actor_user_id = ?', q.actorId);
    if (q.action) add('action = ?', q.action);
    if (q.companyId) add('company_id = ?', q.companyId);
    if (q.from) add('occurred_at >= ?', q.from);
    if (q.to) add('occurred_at < ?', q.to);
    if (q.before) add('id < ?', q.before);
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
    args.push(limit + 1);
    const { rows } = await this.pool.query(
      `SELECT id, occurred_at, actor_user_id, actor_email, company_id, entity, entity_id, action, before, after, request_id, ip
       FROM audit_log ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT $${args.length}`,
      args,
    );
    const items = rows.slice(0, limit);
    return { items, nextCursor: rows.length > limit ? items[items.length - 1].id : null };
  }

  /** Retention: removes entries older than `days`. 0 or less keeps everything. Returns rows removed. */
  async purge(days: number): Promise<number> {
    if (days <= 0) return 0;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL xerp.audit_purge = 'on'");
      const r = await client.query("DELETE FROM audit_log WHERE occurred_at < now() - make_interval(days => $1)", [days]);
      await client.query('COMMIT');
      return r.rowCount ?? 0;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}
