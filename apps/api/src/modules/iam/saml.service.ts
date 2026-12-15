import { Injectable } from '@nestjs/common';
import { SAML, ValidateInResponseTo } from '@node-saml/node-saml';
import { loadConfig } from '../../config';
import { AuthProvidersService, type Provider, type SamlConfig } from './auth-providers.service';
import { SsoError, SsoService } from './sso.service';

@Injectable()
export class SamlService {
  private readonly config = loadConfig();
  constructor(private readonly providers: AuthProvidersService, private readonly sso: SsoService) {}

  acsUrl(providerId: string) { return `${this.config.PUBLIC_URL}/api/v1/auth/saml/${providerId}/acs`; }

  private saml(provider: Provider) {
    const cfg = provider.config as unknown as SamlConfig;
    return new SAML({
      callbackUrl: this.acsUrl(provider.id),
      entryPoint: cfg.entryPoint,
      issuer: cfg.issuer,
      audience: cfg.issuer,
      idpCert: cfg.idpCert,
      wantAssertionsSigned: true, // the assertion itself must carry a valid signature
      wantAuthnResponseSigned: false,
      validateInResponseTo: ValidateInResponseTo.ifPresent,
      disableRequestedAuthnContext: true,
      acceptedClockSkewMs: 120_000,
    });
  }

  async start(providerId: string): Promise<string> {
    const provider = await this.providers.get(providerId, { enabledOnly: true, type: 'saml' });
    const relayState = await this.sso.newState(provider.id);
    return this.saml(provider).getAuthorizeUrlAsync(relayState, undefined, {});
  }

  async acs(providerId: string, samlResponse: string, relayState: string) {
    const provider = await this.providers.get(providerId, { enabledOnly: true, type: 'saml' });
    return this.sso.audited(provider, async () => {
      // Only responses to a login we started (IdP-initiated logins are not accepted).
      const st = await this.sso.consumeState(relayState);
      if (st.providerId !== provider.id) throw new SsoError('State does not belong to this provider');
      const cfg = provider.config as unknown as SamlConfig;
      let profile;
      try {
        ({ profile } = await this.saml(provider).validatePostResponseAsync({ SAMLResponse: samlResponse }));
      } catch {
        throw new SsoError('SAML response validation failed');
      }
      if (!profile?.nameID) throw new SsoError('Missing NameID');
      // node-saml does not expose the assertion ID on the profile; read it from the validated assertion XML.
      const assertionId = /^\s*<[^>]*?\sID="([^"]+)"/.exec((profile as { getAssertionXml?: () => string }).getAssertionXml?.() ?? '')?.[1];
      if (!assertionId || !(await this.sso.claimOnce(provider.id, assertionId))) throw new SsoError('Assertion already used');
      const attr = (name: string) => {
        const v = (profile as unknown as Record<string, unknown>)[name] ?? (profile.attributes as Record<string, unknown> | undefined)?.[name];
        return Array.isArray(v) ? String(v[0]) : v === undefined ? undefined : String(v);
      };
      const email = attr(cfg.emailAttr) ?? (profile.nameIDFormat?.includes('emailAddress') ? profile.nameID : undefined);
      const user = await this.sso.resolveUser(provider, { subject: profile.nameID, email, emailVerified: true, name: attr(cfg.nameAttr) });
      return { provider, user };
    });
  }
}
