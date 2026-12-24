import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Entities that never leave the system as events (secrets, the integration plumbing itself, personal-data handling). */
const EXCLUDED = /^(api_client|wh_|webhook|connector|conn_|iam_auth|grc_privacy)/;
export const isPublishable = (entity: string) => !EXCLUDED.test(entity);
export const eventType = (entity: string, action: string) => `${entity}.${action}`;
/** Patterns: exact `sales_order.create`, entity wildcard `sales_order.*`, action wildcard `*.post`, or `*`. */
export function matchesEvent(patterns: string[], type: string): boolean {
  const [entity = '', action = ''] = type.split('.') as [string?, string?];
  return patterns.some((p) => { if (p === '*' || p === type) return true; const [pe, pa] = p.split('.'); return !!pa && (pe === '*' || pe === entity) && (pa === '*' || pa === action); });
}
export const validPattern = (p: string) => p === '*' || /^(\*|[a-z][a-z0-9_]*)\.(\*|[a-z][a-z0-9_]*)$/.test(p);
export const MAX_DATA_BYTES = 64 * 1024;
export interface EventPayload { id: string; type: string; occurredAt: string; companyId: string; entity: string; entityId: string | null; action: string; actor: string | null; data: unknown; dataTruncated?: true }
export function buildPayload(e: { id: string; entity: string; entityId: string | null; action: string; companyId: string; actor: string | null; data: unknown }, at = new Date()): EventPayload {
  const big = e.data !== undefined && e.data !== null && Buffer.byteLength(JSON.stringify(e.data)) > MAX_DATA_BYTES;
  return { id: e.id, type: eventType(e.entity, e.action), occurredAt: at.toISOString(), companyId: e.companyId, entity: e.entity, entityId: e.entityId, action: e.action, actor: e.actor, data: big ? null : (e.data ?? null), ...(big ? { dataTruncated: true as const } : {}) };
}
export const newWebhookSecret = () => `whsec_${randomBytes(24).toString('base64url')}`;
/** Stripe-style signature: `t=<unix>,v1=<hex hmac-sha256 of "t.body">`. Receivers must reject stale timestamps. */
export function signBody(secret: string, body: string, ts: number): string { return `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`; }
export function verifySignature(secret: string, body: string, header: string, nowSeconds: number, toleranceSeconds = 300): boolean {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header); if (!m) return false; const ts = Number(m[1]); if (Math.abs(nowSeconds - ts) > toleranceSeconds) return false;
  const a = Buffer.from(m[2]!, 'hex'); const b = Buffer.from(signBody(secret, body, ts).split('v1=')[1]!, 'hex'); return a.length === b.length && timingSafeEqual(a, b);
}
/** Retry schedule in seconds after failed attempt n (1-based); null = give up. */
const BACKOFF = [60, 300, 1800, 7200, 21600];
export const MAX_ATTEMPTS = BACKOFF.length + 1;
export const nextDelay = (attemptsMade: number): number | null => BACKOFF[attemptsMade - 1] ?? null;
/** An endpoint is switched off after this many consecutive failed deliveries. */
export const AUTO_DISABLE_AFTER = 30;
