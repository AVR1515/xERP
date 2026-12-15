import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { loadConfig } from '../../config';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { AuthProvidersService, type OidcConfig, type Provider } from './auth-providers.service';
import { IamService } from './iam.service';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rand = (n = 32) => randomBytes(n).toString('base64url');
const STATE_TTL_MIN = 10;

interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string }

export class SsoError extends Error {}

export interface ExternalProfile { subject: string; email?: string; emailVerified?: boolean; name?: string }

@Injectable()
export class SsoService {
  private readonly config = loadConfig();
  private discoveryCache = new Map<string, { at: number; doc: Discovery }>();

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly providers: AuthProvidersService,
    private readonly iam: IamService,
    private readonly audit: AuditService,
  ) {}

  get callbackUrl() { return `${this.config.PUBLIC_URL}/api/v1/auth/sso/callback`; }

  // ---- shared: state, identity linking, one-time exchange code -----------------------

  /** Creates a single-use state record and returns the raw state value to hand to the provider. */
  async newState(providerId: string, extra: { nonce?: string; codeVerifier?: string } = {}): Promise<string> {
    const state = rand();
    await this.pool.query('DELETE FROM iam_sso_states WHERE expires_at < now()');
    await this.pool.query(
      `INSERT INTO iam_sso_states (state_hash, provider_id, nonce, code_verifier, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
      [sha(state), providerId, extra.nonce ?? null, extra.codeVerifier ?? null, STATE_TTL_MIN],
    );
    return state;
  }

  async consumeState(state: string): Promise<{ providerId: string; nonce: string | null; codeVerifier: string | null }> {
    const r = await this.pool.query('DELETE FROM iam_sso_states WHERE state_hash = $1 AND expires_at > now() RETURNING provider_id, nonce, code_verifier', [sha(state)]);
    if (!r.rowCount) throw new SsoError('Invalid or expired state');
    return { providerId: r.rows[0].provider_id, nonce: r.rows[0].nonce, codeVerifier: r.rows[0].code_verifier };
  }

  /** Marks something (e.g. a SAML assertion id) as used; false when it was already seen. */
  async claimOnce(providerId: string, key: string): Promise<boolean> {
    const r = await this.pool.query(
      `INSERT INTO iam_sso_states (state_hash, provider_id, expires_at) VALUES ($1, $2, now() + interval '1 day') ON CONFLICT DO NOTHING`,
      [sha(`once:${key}`), providerId],
    );
    return (r.rowCount ?? 0) > 0;
  }

  /**
   * Maps an external identity to a local user: existing link, else link by trusted+verified email, else provision when allowed.
   * Never links on an unverified email: that would let anyone who controls an IdP account take over a local one.
   */
  async resolveUser(provider: Provider, p: ExternalProfile): Promise<{ id: string; email: string }> {
    const cfg = provider.config as { trustEmail?: boolean };
    const linked = await this.pool.query(
      `SELECT u.id, u.email, u.status FROM iam_external_identities e JOIN iam_users u ON u.id = e.user_id AND u.deleted_at IS NULL WHERE e.provider_id = $1 AND e.subject = $2`,
      [provider.id, p.subject],
    );
    if (linked.rowCount) {
      if (linked.rows[0].status !== 'active') throw new SsoError('User is disabled');
      return linked.rows[0];
    }
    const email = p.email?.trim();
    if (email) {
      const existing = await this.iam.findUserByEmail(email);
      if (existing) {
        if (existing.status !== 'active') throw new SsoError('User is disabled');
        if (!(cfg.trustEmail && p.emailVerified)) throw new SsoError('An account with this email exists but the identity could not be linked automatically');
        await this.link(provider, existing.id, p.subject, existing.email);
        return existing;
      }
    }
    if (!provider.autoProvision || !email) throw new SsoError('Account is not provisioned');
    const user = await this.iam.createExternalUser(email, p.name?.trim() || email);
    await this.link(provider, user.id, p.subject, email);
    if (provider.defaultRoleId) {
      await this.pool.query('INSERT INTO iam_user_roles (user_id, role_id, company_id) VALUES ($1, $2, NULL) ON CONFLICT DO NOTHING', [user.id, provider.defaultRoleId]);
    }
    return { id: user.id, email: user.email };
  }

  private async link(provider: Provider, userId: string, subject: string, email: string) {
    await this.pool.query('INSERT INTO iam_external_identities (id, user_id, provider_id, subject) VALUES ($1, $2, $3, $4)', [uuidv7(), userId, provider.id, subject]);
    await this.audit.record({ entity: 'user', entityId: userId, action: 'link_identity', after: { provider: provider.name, type: provider.type }, actor: { id: userId, email } });
  }

  /** Completes an external login: returns tokens directly (LDAP) or a one-time code for the SPA (redirect flows). */
  async finish(provider: Provider, user: { id: string; email: string }) {
    return this.iam.completeLogin(user.id, user.email, `${provider.type}:${provider.name}`);
  }

  async issueExchangeCode(userId: string): Promise<string> {
    const code = rand();
    await this.pool.query('DELETE FROM iam_sso_exchange WHERE expires_at < now()');
    await this.pool.query(`INSERT INTO iam_sso_exchange (code_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '60 seconds')`, [sha(code), userId]);
    return code;
  }

  async redeemExchangeCode(code: string) {
    const r = await this.pool.query(
      `UPDATE iam_sso_exchange SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`,
      [sha(code)],
    );
    if (!r.rowCount) throw new UnauthorizedException('Invalid or expired code');
    const u = await this.pool.query("SELECT id, email FROM iam_users WHERE id = $1 AND status = 'active' AND deleted_at IS NULL", [r.rows[0].user_id]);
    if (!u.rowCount) throw new UnauthorizedException('Invalid or expired code');
    return this.iam.issueTokens(u.rows[0].id);
  }

  async audited<T>(provider: Provider, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      await this.audit.record({ entity: 'user', action: 'login_failed', after: { provider: provider.name, type: provider.type, reason: (e as Error).message }, actor: null });
      throw e;
    }
  }

  // ---- OIDC (authorization code + PKCE) ---------------------------------------------

  private async discover(issuer: string): Promise<Discovery> {
    const hit = this.discoveryCache.get(issuer);
    if (hit && Date.now() - hit.at < 3600_000) return hit.doc;
    const res = await fetch(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new SsoError('Identity provider discovery failed');
    const doc = (await res.json()) as Discovery;
    if (doc.issuer !== issuer && doc.issuer !== issuer.replace(/\/$/, '')) throw new SsoError('Issuer mismatch in discovery document');
    if (this.config.NODE_ENV === 'production') {
      for (const u of [doc.authorization_endpoint, doc.token_endpoint, doc.jwks_uri]) if (!u.startsWith('https://')) throw new SsoError('Identity provider endpoints must use HTTPS');
    }
    this.discoveryCache.set(issuer, { at: Date.now(), doc });
    return doc;
  }

  async oidcStart(providerId: string): Promise<string> {
    const provider = await this.providers.get(providerId, { enabledOnly: true, type: 'oidc' });
    const cfg = provider.config as unknown as OidcConfig;
    const d = await this.discover(cfg.issuer);
    const nonce = rand();
    const codeVerifier = rand(48);
    const state = await this.newState(provider.id, { nonce, codeVerifier });
    const u = new URL(d.authorization_endpoint);
    u.search = new URLSearchParams({
      response_type: 'code', client_id: cfg.clientId, redirect_uri: this.callbackUrl, scope: cfg.scopes, state, nonce,
      code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'), code_challenge_method: 'S256',
    }).toString();
    return u.toString();
  }

  /** Handles the redirect back from the IdP. Returns the local user to sign in. */
  async oidcCallback(code: string, state: string): Promise<{ provider: Provider; user: { id: string; email: string } }> {
    const st = await this.consumeState(state);
    const provider = await this.providers.get(st.providerId, { enabledOnly: true, type: 'oidc' });
    return this.audited(provider, async () => {
      const cfg = provider.config as unknown as OidcConfig;
      const d = await this.discover(cfg.issuer);
      const res = await fetch(d.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.callbackUrl, client_id: cfg.clientId, client_secret: provider.secret ?? '', code_verifier: st.codeVerifier ?? '' }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new SsoError('Token exchange failed');
      const tokens = (await res.json()) as { id_token?: string };
      if (!tokens.id_token) throw new SsoError('No ID token returned');
      let claims;
      try {
        ({ payload: claims } = await jwtVerify(tokens.id_token, createRemoteJWKSet(new URL(d.jwks_uri)), { issuer: d.issuer, audience: cfg.clientId, algorithms: ['RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'PS256'] }));
      } catch {
        throw new SsoError('ID token verification failed');
      }
      if (!st.nonce || claims.nonce !== st.nonce) throw new SsoError('Nonce mismatch');
      if (typeof claims.sub !== 'string' || !claims.sub) throw new SsoError('Missing subject');
      const user = await this.resolveUser(provider, {
        subject: claims.sub,
        email: typeof claims.email === 'string' ? claims.email : undefined,
        emailVerified: claims.email_verified === true,
        name: typeof claims.name === 'string' ? claims.name : undefined,
      });
      return { provider, user };
    });
  }
}

