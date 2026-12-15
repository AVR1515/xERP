import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { z } from 'zod';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { decryptSecret, encryptSecret } from './crypto-secrets';

const url = (schemes: string[]) => z.string().url().refine((u) => schemes.some((s) => u.startsWith(s)), `must start with ${schemes.join(' or ')}`);

export const oidcConfig = z.object({ issuer: url(['https://', 'http://']), clientId: z.string().min(1), scopes: z.string().default('openid email profile'), trustEmail: z.boolean().default(false) });
export const ldapConfig = z.object({
  url: url(['ldap://', 'ldaps://']),
  bindDn: z.string().min(1),
  baseDn: z.string().min(1),
  /** `{u}` is replaced by the escaped username. */
  userFilter: z.string().default('(|(mail={u})(uid={u})(sAMAccountName={u}))'),
  emailAttr: z.string().default('mail'),
  nameAttr: z.string().default('cn'),
  subjectAttr: z.string().default('dn'),
  startTls: z.boolean().default(false),
  rejectUnauthorized: z.boolean().default(true),
  trustEmail: z.boolean().default(true),
});
export const samlConfig = z.object({
  entryPoint: url(['https://', 'http://']),
  issuer: z.string().min(1),
  idpCert: z.string().min(20),
  emailAttr: z.string().default('email'),
  nameAttr: z.string().default('displayName'),
  trustEmail: z.boolean().default(false),
});

const configSchemas = { oidc: oidcConfig, ldap: ldapConfig, saml: samlConfig } as const;
export type ProviderType = keyof typeof configSchemas;
export type OidcConfig = z.infer<typeof oidcConfig>;
export type LdapConfig = z.infer<typeof ldapConfig>;
export type SamlConfig = z.infer<typeof samlConfig>;

export interface Provider<C = Record<string, unknown>> {
  id: string; type: ProviderType; name: string; enabled: boolean; config: C; secret: string | null;
  autoProvision: boolean; defaultRoleId: string | null; version: number;
}

const toProvider = (r: Record<string, any>): Provider => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
  id: r.id, type: r.type, name: r.name, enabled: r.enabled, config: r.config, secret: r.secret_enc ? decryptSecret(r.secret_enc) : null,
  autoProvision: r.auto_provision, defaultRoleId: r.default_role_id, version: r.version,
});

/** What admins see: never the secret itself, only whether one is stored. */
const toView = (p: Provider) => ({ id: p.id, type: p.type, name: p.name, enabled: p.enabled, config: p.config, hasSecret: !!p.secret, autoProvision: p.autoProvision, defaultRoleId: p.defaultRoleId, version: p.version });

@Injectable()
export class AuthProvidersService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  /** For the sign-in page: only what is needed to render buttons. */
  async listPublic() {
    return (await this.pool.query('SELECT id, type, name FROM iam_auth_providers WHERE enabled ORDER BY name')).rows;
  }

  async list() {
    return (await this.pool.query('SELECT * FROM iam_auth_providers ORDER BY name')).rows.map(toProvider).map(toView);
  }

  async get(id: string, opts: { enabledOnly?: boolean; type?: ProviderType } = {}): Promise<Provider> {
    const r = await this.pool.query('SELECT * FROM iam_auth_providers WHERE id = $1', [id]);
    const row = r.rows[0];
    if (!row || (opts.enabledOnly && !row.enabled) || (opts.type && row.type !== opts.type)) throw new NotFoundException('Provider not found');
    return toProvider(row);
  }

  private parseConfig(type: ProviderType, config: unknown) {
    const r = configSchemas[type].safeParse(config);
    if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `config.${i.path.join('.')}: ${i.message}`));
    return r.data as Record<string, unknown>;
  }

  async create(input: { type: ProviderType; name: string; config: unknown; secret?: string; autoProvision?: boolean; defaultRoleId?: string | null; enabled?: boolean }) {
    const config = this.parseConfig(input.type, input.config);
    if ((input.type === 'oidc' || input.type === 'ldap') && !input.secret) throw new BadRequestException(input.type === 'oidc' ? 'client secret is required' : 'bind password is required');
    const id = uuidv7();
    try {
      await this.pool.query(
        'INSERT INTO iam_auth_providers (id, type, name, enabled, config, secret_enc, auto_provision, default_role_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [id, input.type, input.name, input.enabled ?? true, JSON.stringify(config), input.secret ? encryptSecret(input.secret) : null, input.autoProvision ?? false, input.defaultRoleId ?? null],
      );
    } catch (e) {
      if ((e as { code?: string }).code === '23503') throw new BadRequestException('Unknown default role');
      throw e;
    }
    const view = toView(await this.get(id));
    await this.audit.record({ entity: 'auth_provider', entityId: id, action: 'create', after: view });
    return view;
  }

  async update(id: string, patch: { name?: string; enabled?: boolean; config?: unknown; secret?: string; autoProvision?: boolean; defaultRoleId?: string | null; version: number }) {
    const before = await this.get(id);
    const config = patch.config === undefined ? before.config : this.parseConfig(before.type, patch.config);
    const r = await this.pool.query(
      `UPDATE iam_auth_providers SET name = $2, enabled = $3, config = $4, secret_enc = COALESCE($5, secret_enc), auto_provision = $6, default_role_id = $7,
         version = version + 1, updated_at = now() WHERE id = $1 AND version = $8`,
      [id, patch.name ?? before.name, patch.enabled ?? before.enabled, JSON.stringify(config), patch.secret ? encryptSecret(patch.secret) : null,
        patch.autoProvision ?? before.autoProvision, patch.defaultRoleId === undefined ? before.defaultRoleId : patch.defaultRoleId, patch.version],
    );
    if (!r.rowCount) throw new ConflictException('Modified by someone else; reload and retry');
    const after = toView(await this.get(id));
    await this.audit.record({ entity: 'auth_provider', entityId: id, action: 'update', before: toView(before), after });
    return after;
  }

  async remove(id: string) {
    const before = toView(await this.get(id));
    await this.pool.query('DELETE FROM iam_auth_providers WHERE id = $1', [id]);
    await this.audit.record({ entity: 'auth_provider', entityId: id, action: 'delete', before });
  }
}
