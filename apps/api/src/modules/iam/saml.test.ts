import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { SignedXml } from 'xml-crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';

const SP_ISSUER = 'urn:xerp:test-sp';
const IDP_ISSUER = 'urn:idp:test';

function makeIdentity() {
  const dir = mkdtempSync(join(tmpdir(), 'saml-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=test-idp'], { stdio: 'ignore' });
    return { key: readFileSync(join(dir, 'k.pem'), 'utf8'), cert: readFileSync(join(dir, 'c.pem'), 'utf8') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('SAML sign-in', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let admin: string;
  let providerId: string;
  const idp = makeIdentity();
  const other = makeIdentity();
  const http = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  const signedResponse = (opts: { key?: string; email?: string; audience?: string; id?: string; notOnOrAfterMs?: number; name?: string } = {}) => {
    const id = opts.id ?? `_${randomUUID()}`;
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const assertion =
      `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" Version="2.0" IssueInstant="${iso(now)}">` +
      `<saml:Issuer>${IDP_ISSUER}</saml:Issuer>` +
      `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${opts.email ?? 'saml.user@example.com'}</saml:NameID>` +
      `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${iso(opts.notOnOrAfterMs ?? now + 300_000)}" Recipient="http://app.test/api/v1/auth/saml/${providerId}/acs"/></saml:SubjectConfirmation></saml:Subject>` +
      `<saml:Conditions NotBefore="${iso(now - 60_000)}" NotOnOrAfter="${iso(opts.notOnOrAfterMs ?? now + 300_000)}"><saml:AudienceRestriction><saml:Audience>${opts.audience ?? SP_ISSUER}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
      `<saml:AuthnStatement AuthnInstant="${iso(now)}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
      `<saml:AttributeStatement><saml:Attribute Name="displayName"><saml:AttributeValue>${opts.name ?? 'Sam Ldp'}</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>` +
      `</saml:Assertion>`;
    const sig = new SignedXml({
      privateKey: opts.key ?? idp.key,
      publicCert: undefined,
      signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
      canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
    });
    sig.addReference({
      xpath: "//*[local-name(.)='Assertion']",
      transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/2001/10/xml-exc-c14n#'],
      digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
    });
    sig.computeSignature(assertion, { location: { reference: "//*[local-name(.)='Issuer']", action: 'after' } });
    const response =
      `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_r${randomUUID()}" Version="2.0" IssueInstant="${iso(now)}">` +
      `<saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${IDP_ISSUER}</saml:Issuer>` +
      `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${sig.getSignedXml()}</samlp:Response>`;
    return Buffer.from(response).toString('base64');
  };

  const begin = async () => {
    const r = await http().get(`/api/v1/auth/sso/${providerId}/start?mode=json`).expect(200);
    const u = new URL(r.body.url);
    return u.searchParams.get('RelayState') as string;
  };
  const post = (SAMLResponse: string, RelayState: string) => http().post(`/api/v1/auth/saml/${providerId}/acs`).type('form').send({ SAMLResponse, RelayState });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    providerId = (await http().post('/api/v1/iam/auth-providers').set(auth(admin)).send({
      type: 'saml', name: 'Corporate SAML', autoProvision: true,
      config: { entryPoint: 'https://idp.example.com/sso', issuer: SP_ISSUER, idpCert: idp.cert, trustEmail: true },
    }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('redirects to the IdP with a state and accepts a correctly signed response once', async () => {
    const state = await begin();
    expect(state.length).toBeGreaterThan(10);
    const res = await post(signedResponse({ id: '_one' }), state).expect(303);
    const loc = new URL(res.headers.location as string, 'http://app.test');
    const code = loc.searchParams.get('sso_code');
    expect(code).toBeTruthy();
    const tokens = (await http().post('/api/v1/auth/sso/exchange').send({ code }).expect(201)).body;
    expect((await http().get('/api/v1/auth/me').set(auth(tokens.accessToken)).expect(200)).body.email).toBe('saml.user@example.com');
    // the code is single use
    await http().post('/api/v1/auth/sso/exchange').send({ code }).expect(401);
  });

  it('rejects replayed assertions, reused state, forged signatures, wrong audience, expired and IdP-initiated responses', async () => {
    const denied = (r: request.Response) => expect(new URL(r.headers.location as string, 'http://app.test').searchParams.get('sso_error')).toBeTruthy();
    // replay of the same assertion id with a fresh state
    denied(await post(signedResponse({ id: '_one' }), await begin()).expect(303));
    // state is single use
    const s = await begin();
    await post(signedResponse(), s).expect(303);
    denied(await post(signedResponse(), s).expect(303));
    // signed by a different key
    denied(await post(signedResponse({ key: other.key }), await begin()).expect(303));
    // wrong audience
    denied(await post(signedResponse({ audience: 'urn:someone:else' }), await begin()).expect(303));
    // expired
    denied(await post(signedResponse({ notOnOrAfterMs: Date.now() - 3_600_000 }), await begin()).expect(303));
    // no/unknown state (IdP-initiated)
    denied(await post(signedResponse(), 'not-a-state').expect(303));
  });
});
