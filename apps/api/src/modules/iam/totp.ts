import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of s.replace(/=+$/, '').toUpperCase()) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const generateTotpSecret = () => base32Encode(randomBytes(20));

/** RFC 4226 HOTP with SHA-1. */
export function hotp(secret: Buffer, counter: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', secret).update(msg).digest();
  const off = h[h.length - 1]! & 0xf;
  const code = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(code % 10 ** digits).padStart(digits, '0');
}

export const totpStep = (nowMs = Date.now(), period = 30) => Math.floor(nowMs / 1000 / period);

export function totpCode(secretBase32: string, nowMs = Date.now(), digits = 6): string {
  return hotp(base32Decode(secretBase32), totpStep(nowMs), digits);
}

/**
 * Checks a code against the current step and one step either side (clock drift).
 * Returns the matched step so callers can refuse to accept the same step twice (replay), or null.
 */
export function verifyTotp(secretBase32: string, code: string, nowMs = Date.now(), window = 1): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(secretBase32);
  const step = totpStep(nowMs);
  let matched: number | null = null;
  for (let w = -window; w <= window; w++) {
    const expected = Buffer.from(hotp(secret, step + w));
    // Evaluate every candidate so timing does not reveal which one matched.
    if (timingSafeEqual(expected, Buffer.from(code)) && matched === null) matched = step + w;
  }
  return matched;
}

export const otpauthUri = (issuer: string, account: string, secret: string) =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

/** Ten single-use recovery codes like `k3f9-x2m7q8`. Only their hashes are stored. */
export function newRecoveryCodes(n = 10): { codes: string[]; hashes: string[] } {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const pick = (len: number) => Array.from(randomBytes(len), (b) => chars[b % chars.length]).join('');
  const codes = Array.from({ length: n }, () => `${pick(4)}-${pick(6)}`);
  return { codes, hashes: codes.map(hashRecoveryCode) };
}
export const hashRecoveryCode = (c: string) => createHash('sha256').update(c.trim().toLowerCase()).digest('hex');
