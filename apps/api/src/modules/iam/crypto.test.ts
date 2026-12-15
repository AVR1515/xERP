import { describe, expect, it } from 'vitest';
import { hashPassword, passwordPolicyIssues, verifyPassword } from './passwords';
import { signAccessToken, verifyAccessToken } from './tokens';

describe('passwords', () => {
  it('hashes and verifies', async () => {
    const h = await hashPassword('Correct-Horse-9');
    expect(await verifyPassword('Correct-Horse-9', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
  });
  it('enforces policy', () => {
    expect(passwordPolicyIssues('short')).not.toEqual([]);
    expect(passwordPolicyIssues('Longenough-Pass1')).toEqual([]);
  });
});

describe('access tokens', () => {
  const secret = 'x'.repeat(40);
  it('round-trips', () => {
    expect(verifyAccessToken(signAccessToken('u1', secret, 60), secret)?.sub).toBe('u1');
  });
  it('rejects wrong secret, tampering, expiry and alg=none', () => {
    const t = signAccessToken('u1', secret, 60);
    expect(verifyAccessToken(t, 'y'.repeat(40))).toBeNull();
    const [h, p, s] = t.split('.') as [string, string, string];
    const forged = Buffer.from(JSON.stringify({ sub: 'admin', iat: 1, exp: 9999999999, iss: 'xerp' })).toString('base64url');
    expect(verifyAccessToken(`${h}.${forged}.${s}`, secret)).toBeNull();
    expect(verifyAccessToken(t, secret, Date.now() + 120_000)).toBeNull();
    const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    expect(verifyAccessToken(`${none}.${p}.`, secret)).toBeNull();
  });
});
