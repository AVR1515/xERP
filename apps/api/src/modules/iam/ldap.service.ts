import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Client } from 'ldapts';
import { AuthProvidersService, type LdapConfig, type Provider } from './auth-providers.service';
import { SsoError, SsoService } from './sso.service';

/** RFC 4515 escaping so a username can never alter the search filter (LDAP injection). */
export function escapeLdapFilter(v: string): string {
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\\*()\u0000]/g, (c) => `\\${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

/** LDAP attribute names are case-insensitive; servers may return them in a different case than requested. */
const attr = (entry: Record<string, unknown>, name: string): unknown => entry[Object.keys(entry).find((k) => k.toLowerCase() === name.toLowerCase()) ?? name];

const first = (v: unknown): string | undefined => {
  const x = Array.isArray(v) ? v[0] : v;
  if (x === undefined || x === null) return undefined;
  return Buffer.isBuffer(x) ? x.toString('hex') : String(x);
};

@Injectable()
export class LdapService {
  constructor(private readonly providers: AuthProvidersService, private readonly sso: SsoService) {}

  private client(cfg: LdapConfig) {
    // tlsOptions is only for ldaps://; passing it with ldap:// makes the client attempt TLS on a plain port.
    return new Client({ url: cfg.url, timeout: 8000, connectTimeout: 8000, ...(cfg.url.startsWith('ldaps://') ? { tlsOptions: { rejectUnauthorized: cfg.rejectUnauthorized } } : {}) });
  }

  async login(providerId: string, username: string, password: string) {
    const provider: Provider = await this.providers.get(providerId, { enabledOnly: true, type: 'ldap' });
    const generic = new UnauthorizedException('Invalid credentials');
    // An empty password makes many servers treat the bind as anonymous and "succeed"; never allow it.
    if (!username.trim() || !password || username.length > 256 || password.length > 1024) throw generic;
    try {
      return await this.run(provider, username, password, generic);
    } catch (e) {
      if (e instanceof SsoError) throw e.message === 'Directory unavailable' ? new ServiceUnavailableException('Directory unavailable') : generic;
      throw e;
    }
  }

  private run(provider: Provider, username: string, password: string, generic: UnauthorizedException) {
    return this.sso.audited(provider, async () => {
      const cfg = provider.config as unknown as LdapConfig;
      const profile = await this.authenticate(cfg, provider.secret ?? '', username.trim(), password).catch((e: unknown) => {
        if (e instanceof UnauthorizedException) throw e;
        throw new SsoError('Directory unavailable');
      });
      let user: { id: string; email: string };
      try {
        user = await this.sso.resolveUser(provider, profile);
      } catch {
        throw generic; // do not reveal whether the directory accepted the password
      }
      return this.sso.finish(provider, user);
    });
  }

  private async authenticate(cfg: LdapConfig, bindPassword: string, username: string, password: string) {
    const svc = this.client(cfg);
    let dn: string;
    let entry: Record<string, unknown>;
    try {
      if (cfg.startTls) await svc.startTLS({ rejectUnauthorized: cfg.rejectUnauthorized });
      await svc.bind(cfg.bindDn, bindPassword);
      const attrs = [...new Set([cfg.emailAttr, cfg.nameAttr, ...(cfg.subjectAttr === 'dn' ? [] : [cfg.subjectAttr])])];
      const { searchEntries } = await svc.search(cfg.baseDn, { scope: 'sub', filter: cfg.userFilter.replace(/\{u\}/g, escapeLdapFilter(username)), attributes: attrs, sizeLimit: 2 });
      if (searchEntries.length !== 1) throw new UnauthorizedException('Invalid credentials'); // none, or ambiguous
      entry = searchEntries[0] as unknown as Record<string, unknown>;
      dn = String(entry.dn);
    } finally {
      await svc.unbind().catch(() => undefined);
    }
    const userClient = this.client(cfg);
    try {
      if (cfg.startTls) await userClient.startTLS({ rejectUnauthorized: cfg.rejectUnauthorized });
      await userClient.bind(dn, password);
    } catch {
      throw new UnauthorizedException('Invalid credentials');
    } finally {
      await userClient.unbind().catch(() => undefined);
    }
    const subject = cfg.subjectAttr === 'dn' ? dn.toLowerCase() : first(attr(entry, cfg.subjectAttr)) ?? dn.toLowerCase();
    // The directory is the authority for its own users, so its email is treated as verified.
    return { subject, email: first(attr(entry, cfg.emailAttr)), emailVerified: true, name: first(attr(entry, cfg.nameAttr)) };
  }
}
