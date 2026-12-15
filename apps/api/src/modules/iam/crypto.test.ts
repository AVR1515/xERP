import { describe, expect, it } from 'vitest';
import { hashPassword, passwordPolicyIssues, verifyPassword } from './passwords';
import { decryptSecret, encryptSecret } from './crypto-secrets';
import { signAccessToken, verifyAccessToken } from './tokens';
import { base32Decode, base32Encode, hotp, totpCode, verifyTotp } from './totp';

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


describe('totp (RFC 6238 / RFC 4226 vectors)', () => {
  const ascii = Buffer.from('12345678901234567890');
  it('matches the RFC 4226 HOTP test vectors', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expected.forEach((e, i) => expect(hotp(ascii, i)).toBe(e));
  });
  it('matches the RFC 6238 SHA-1 vector (T=59s -> 94287082, 8 digits)', () => {
    expect(hotp(ascii, Math.floor(59 / 30), 8)).toBe('94287082');
  });
  it('base32 round-trips', () => {
    expect(base32Decode(base32Encode(ascii)).equals(ascii)).toBe(true);
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
  });
  it('accepts +-1 step, rejects further drift, malformed input', () => {
    const secret = base32Encode(ascii);
    const now = 1_700_000_000_000;
    const code = totpCode(secret, now);
    expect(verifyTotp(secret, code, now)).toBe(Math.floor(now / 30000));
    expect(verifyTotp(secret, code, now + 30_000)).not.toBeNull();
    expect(verifyTotp(secret, code, now + 90_000)).toBeNull();
    expect(verifyTotp(secret, '12345', now)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', now)).toBeNull();
  });
});

describe('secrets at rest', () => {
  it('encrypts, decrypts, and detects tampering', () => {
    const enc = encryptSecret('s3cret');
    expect(enc).not.toContain('s3cret');
    expect(decryptSecret(enc)).toBe('s3cret');
    expect(encryptSecret('s3cret')).not.toBe(enc); // random IV
    const parts = enc.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret(parts.join('.'))).toThrow();
  });
});
