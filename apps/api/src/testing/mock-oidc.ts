import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair, type JWK, type KeyLike } from 'jose';

export interface IdpUser { sub: string; email?: string; email_verified?: boolean; name?: string }
export type Tamper = 'badSignature' | 'wrongAudience' | 'wrongNonce' | 'expired' | 'wrongIssuer' | 'noIdToken';

/** A tiny OpenID Provider for tests: discovery, JWKS, authorization (simulated), token endpoint with PKCE and client auth. */
export async function startMockOidc(clientId: string, clientSecret: string) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { nonce: string; challenge: string; user: IdpUser; redirectUri: string }>();
  let tamper: Tamper | null = null;
  let issuer = '';

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    const json = (o: unknown, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` });
    }
    if (url.pathname === '/jwks') return json({ keys: [jwk] });
    if (url.pathname === '/token' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', async () => {
        const f = new URLSearchParams(body);
        const entry = codes.get(f.get('code') ?? '');
        codes.delete(f.get('code') ?? ''); // codes are single use
        const verifierOk = entry && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === entry.challenge;
        if (!entry || !verifierOk || f.get('client_id') !== clientId || f.get('client_secret') !== clientSecret || f.get('redirect_uri') !== entry.redirectUri) {
          return json({ error: 'invalid_grant' }, 400);
        }
        if (tamper === 'noIdToken') return json({ access_token: 'x' });
        const now = Math.floor(Date.now() / 1000);
        const jwt = new SignJWT({ ...entry.user, nonce: tamper === 'wrongNonce' ? 'attacker-nonce' : entry.nonce })
          .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
          .setIssuer(tamper === 'wrongIssuer' ? 'https://evil.example' : issuer)
          .setAudience(tamper === 'wrongAudience' ? 'some-other-client' : clientId)
          .setSubject(entry.user.sub)
          .setIssuedAt(now)
          .setExpirationTime(tamper === 'expired' ? now - 3600 : now + 300);
        const idToken = await jwt.sign(tamper === 'badSignature' ? (other.privateKey as KeyLike) : (privateKey as KeyLike));
        return json({ access_token: randomBytes(8).toString('hex'), token_type: 'Bearer', id_token: idToken });
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    issuer,
    set tamper(t: Tamper | null) { tamper = t; },
    /** Simulates the user authenticating at the IdP: returns the callback path+query the browser would be sent to. */
    authorize(authUrl: string, user: IdpUser): string {
      const q = new URL(authUrl).searchParams;
      if (q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || !q.get('nonce') || q.get('response_type') !== 'code' || q.get('client_id') !== clientId) throw new Error('bad authorization request');
      const code = randomBytes(12).toString('hex');
      codes.set(code, { nonce: q.get('nonce')!, challenge: q.get('code_challenge')!, user, redirectUri: q.get('redirect_uri')! });
      const cb = new URL(q.get('redirect_uri')!);
      return `${cb.pathname}?code=${code}&state=${encodeURIComponent(q.get('state')!)}`;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
