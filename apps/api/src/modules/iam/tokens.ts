import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const HEADER = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

export type TokenPurpose = 'access' | 'mfa' | 'api';
export interface AccessClaims { sub: string; iat: number; exp: number; iss: string; pur: TokenPurpose }

export function signAccessToken(sub: string, secret: string, ttlSeconds: number, now = Date.now(), pur: TokenPurpose = 'access'): string {
  const iat = Math.floor(now / 1000);
  const payload = b64(JSON.stringify({ sub, iat, exp: iat + ttlSeconds, iss: 'xerp', pur } satisfies AccessClaims));
  const sig = createHmac('sha256', secret).update(`${HEADER}.${payload}`).digest();
  return `${HEADER}.${payload}.${b64(sig)}`;
}

/** Returns claims or null (bad format, bad signature, wrong alg, expired). */
export function verifyAccessToken(token: string, secret: string, now = Date.now(), pur: TokenPurpose = 'access'): AccessClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  if (h !== HEADER) return null; // rejects alg=none and any other algorithm
  const expected = createHmac('sha256', secret).update(`${h}.${p}`).digest();
  const given = Buffer.from(s, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const c = JSON.parse(Buffer.from(p, 'base64url').toString()) as AccessClaims;
    if (c.iss !== 'xerp' || c.pur !== pur || typeof c.sub !== 'string' || c.exp * 1000 <= now) return null;
    return c;
  } catch {
    return null;
  }
}

export function newRefreshToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashRefreshToken(token) };
}
export const hashRefreshToken = (t: string) => createHash('sha256').update(t).digest('hex');
