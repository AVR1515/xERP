import { BadRequestException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException, OnModuleDestroy, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { loadConfig } from '../../config';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from './iam.service';
import { PERMISSIONS } from './permissions';
import { signAccessToken } from './tokens';

export const TOKEN_TTL_SECONDS = 3600;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const FORBIDDEN_PREFIX = ['iam.', 'api.', 'license.', 'lic.'];
export const clientIn = z.object({ name: z.string().trim().min(1).max(100), scopes: z.array(z.string().regex(/^[a-z0-9_]+\.[a-z0-9_]+\.[a-z0-9_]+$/)).min(1).max(200), rateLimitPerMin: z.number().int().min(10).max(100000).optional(), expiresAt: z.string().datetime().nullable().optional() });
export const clientUpdate = clientIn.partial();
export const usageQ = z.object({ days: z.coerce.number().int().min(1).max(366).default(30) });

export interface ApiClient { id: string; companyId: string; name: string; clientId: string; scopes: string[]; rateLimitPerMin: number }
export interface RateState { limit: number; remaining: number; resetSeconds: number; allowed: boolean }

/** Service principals for integrations: static API keys or OAuth2 client-credentials tokens, scoped to one company and a fixed set of permissions. */
@Injectable()
export class ApiAccessService implements OnModuleDestroy {
  private windows = new Map<string, { minute: number; count: number }>();
  private usage = new Map<string, { clientId: string; day: string; requests: number; limited: number }>();
  private timer: NodeJS.Timeout;
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) { this.timer = setInterval(() => void this.flush().catch(() => undefined), 10_000); this.timer.unref(); }
  async onModuleDestroy() { clearInterval(this.timer); await this.flush().catch(() => undefined); }

  private fromRow(r: Record<string, unknown>): ApiClient { return { id: r.id as string, companyId: r.company_id as string, name: r.name as string, clientId: r.client_id as string, scopes: r.scopes as string[], rateLimitPerMin: r.rate_limit_per_min as number }; }
  private validScopes(user: AuthUser, scopes: string[]) {
    const known = new Set<string>(PERMISSIONS.map((p) => p.code)); const uniq = [...new Set(scopes)];
    const bad = uniq.filter((s) => !known.has(s)); if (bad.length) throw new BadRequestException(`Unknown scope: ${bad.join(', ')}`);
    const priv = uniq.filter((s) => FORBIDDEN_PREFIX.some((p) => s.startsWith(p))); if (priv.length) throw new BadRequestException(`Administrative scopes cannot be granted to API clients: ${priv.join(', ')}`);
    const missing = uniq.filter((s) => !user.permissions.has(s)); if (missing.length) throw new ForbiddenException(`You cannot grant scopes you do not hold: ${missing.join(', ')}`);
    return uniq;
  }
  private pub(r: Record<string, unknown>) { return { id: r.id, name: r.name, clientId: r.client_id, secretHint: `…${r.secret_hint as string}`, scopes: r.scopes, rateLimitPerMin: r.rate_limit_per_min, status: r.status, expiresAt: r.expires_at, lastUsedAt: r.last_used_at, createdAt: r.created_at, rotatedAt: r.rotated_at }; }
  private newSecret() { const secret = `xs_${randomBytes(32).toString('base64url')}`; return { secret, hash: sha(secret), hint: secret.slice(-4) }; }

  async list(companyId: string) { return (await this.pool.query('SELECT * FROM api_clients WHERE company_id = $1 ORDER BY created_at DESC', [companyId])).rows.map((r) => this.pub(r)); }
  async create(companyId: string, user: AuthUser, i: z.infer<typeof clientIn>) {
    const scopes = this.validScopes(user, i.scopes); const s = this.newSecret(); const id = uuidv7(); const clientId = `xc_${randomBytes(8).toString('hex')}`;
    const r = (await this.pool.query('INSERT INTO api_clients (id, company_id, name, client_id, secret_hash, secret_hint, scopes, rate_limit_per_min, expires_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *', [id, companyId, i.name, clientId, s.hash, s.hint, scopes, i.rateLimitPerMin ?? 600, i.expiresAt ?? null, user.id])).rows[0];
    await this.audit.record({ entity: 'api_client', entityId: id, action: 'create', after: { name: i.name, clientId, scopes, rateLimitPerMin: i.rateLimitPerMin ?? 600 }, companyId, actor: { id: user.id, email: user.email } });
    return { ...this.pub(r), clientSecret: s.secret, notice: 'Store the secret now; it cannot be shown again.' };
  }
  private async mine(companyId: string, id: string) { const r = (await this.pool.query('SELECT * FROM api_clients WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0]; if (!r) throw new NotFoundException('API client not found'); return r as Record<string, unknown>; }
  async update(companyId: string, user: AuthUser, id: string, i: z.infer<typeof clientUpdate>) {
    const cur = await this.mine(companyId, id); const scopes = i.scopes ? this.validScopes(user, i.scopes) : (cur.scopes as string[]);
    const r = (await this.pool.query('UPDATE api_clients SET name = $2, scopes = $3, rate_limit_per_min = $4, expires_at = $5 WHERE id = $1 RETURNING *', [id, i.name ?? cur.name, scopes, i.rateLimitPerMin ?? cur.rate_limit_per_min, i.expiresAt === undefined ? cur.expires_at : i.expiresAt])).rows[0];
    await this.audit.record({ entity: 'api_client', entityId: id, action: 'update', after: { ...i, scopes }, companyId, actor: { id: user.id, email: user.email } }); return this.pub(r);
  }
  async rotate(companyId: string, user: AuthUser, id: string) {
    const cur = await this.mine(companyId, id); if (cur.status !== 'active') throw new BadRequestException('The client is revoked'); const s = this.newSecret();
    const r = (await this.pool.query('UPDATE api_clients SET secret_hash = $2, secret_hint = $3, rotated_at = now() WHERE id = $1 RETURNING *', [id, s.hash, s.hint])).rows[0];
    await this.audit.record({ entity: 'api_client', entityId: id, action: 'rotate', after: {}, companyId, actor: { id: user.id, email: user.email } }); return { ...this.pub(r), clientSecret: s.secret, notice: 'The previous secret stopped working. Tokens already issued expire within one hour.' };
  }
  async revoke(companyId: string, user: AuthUser, id: string) {
    await this.mine(companyId, id); const r = (await this.pool.query("UPDATE api_clients SET status = 'revoked' WHERE id = $1 RETURNING *", [id])).rows[0];
    await this.audit.record({ entity: 'api_client', entityId: id, action: 'revoke', after: {}, companyId, actor: { id: user.id, email: user.email } }); return this.pub(r);
  }
  async usageFor(companyId: string, id: string, days: number) {
    await this.mine(companyId, id); await this.flush();
    const rows = (await this.pool.query(`SELECT day::text AS day, requests, rate_limited FROM api_usage WHERE client_id = $1 AND day > current_date - $2::int ORDER BY day`, [id, days])).rows;
    return { days: rows, totalRequests: rows.reduce((a, r) => a + (r.requests as number), 0), totalRateLimited: rows.reduce((a, r) => a + (r.rate_limited as number), 0) };
  }

  // ---- authentication ------------------------------------------------------------------------------------------------------------
  private async activeClient(where: string, ...values: string[]): Promise<ApiClient | null> {
    const r = (await this.pool.query(`SELECT c.* FROM api_clients c JOIN org_companies o ON o.id = c.company_id WHERE ${where} AND c.status = 'active' AND (c.expires_at IS NULL OR c.expires_at > now()) AND o.status = 'active' AND o.deleted_at IS NULL`, values)).rows[0];
    return r ? this.fromRow(r) : null;
  }
  byKey(secret: string) { return this.activeClient('c.secret_hash = $1', sha(secret)); }
  byId(id: string) { return this.activeClient('c.id = $1', id); }
  /** OAuth2 client-credentials grant (RFC 6749 §4.4). */
  async token(clientId: string, secret: string): Promise<{ access_token: string; token_type: 'Bearer'; expires_in: number; scope: string }> {
    const c = clientId && secret ? await this.activeClient('c.client_id = $1 AND c.secret_hash = $2', clientId, sha(secret)) : null;
    if (!c) throw new UnauthorizedException({ error: 'invalid_client', error_description: 'Unknown client or wrong secret' });
    return { access_token: signAccessToken(c.id, loadConfig().JWT_SECRET, TOKEN_TTL_SECONDS, Date.now(), 'api'), token_type: 'Bearer', expires_in: TOKEN_TTL_SECONDS, scope: c.scopes.join(' ') };
  }
  toAuthUser(c: ApiClient): AuthUser { return { id: c.id, email: `api:${c.clientId}`, fullName: c.name, permissions: new Set(c.scopes), companyAccess: [c.companyId], twoFactorEnabled: false }; }

  /** Fixed one-minute window per client. */
  consume(c: ApiClient, now = Date.now()): RateState {
    const minute = Math.floor(now / 60000); const w = this.windows.get(c.id); const cur = w && w.minute === minute ? w : { minute, count: 0 }; cur.count++; this.windows.set(c.id, cur);
    if (this.windows.size > 5000) for (const [k, v] of this.windows) if (v.minute < minute) this.windows.delete(k);
    const allowed = cur.count <= c.rateLimitPerMin; this.record(c.id, allowed, now);
    return { limit: c.rateLimitPerMin, remaining: Math.max(0, c.rateLimitPerMin - cur.count), resetSeconds: 60 - Math.floor((now % 60000) / 1000), allowed };
  }
  private record(clientId: string, allowed: boolean, now: number) { const day = new Date(now).toISOString().slice(0, 10); const key = `${clientId}|${day}`; const u = this.usage.get(key) ?? { clientId, day, requests: 0, limited: 0 }; u.requests++; if (!allowed) u.limited++; this.usage.set(key, u); }
  async flush() {
    if (!this.usage.size) return; const batch = [...this.usage.values()]; this.usage.clear();
    try { for (const u of batch) await this.pool.query('INSERT INTO api_usage (client_id, day, requests, rate_limited) VALUES ($1,$2,$3,$4) ON CONFLICT (client_id, day) DO UPDATE SET requests = api_usage.requests + $3, rate_limited = api_usage.rate_limited + $4', [u.clientId, u.day, u.requests, u.limited]); await this.pool.query('UPDATE api_clients SET last_used_at = now() WHERE id = ANY($1)', [[...new Set(batch.map((u) => u.clientId))]]); }
    catch (e) { for (const u of batch) { const k = `${u.clientId}|${u.day}`; const x = this.usage.get(k); if (x) { x.requests += u.requests; x.limited += u.limited; } else this.usage.set(k, u); } throw e; }
  }
  tooMany(state: RateState): HttpException { return new HttpException({ error: { message: 'Rate limit exceeded', retryAfterSeconds: state.resetSeconds } }, 429); }
}
