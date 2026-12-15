import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

/** What a signed licence grants. Dates are `YYYY-MM-DD` (inclusive). */
export interface LicensePayload {
  v: 1;
  id: string;
  customer: string;
  modules: string[];
  maxUsers: number;
  maxCompanies: number;
  issuedAt: string;
  expiresAt: string;
  /** Days after expiry during which the system keeps working and warns. */
  graceDays?: number;
}

export type LicenseCheck = { ok: true; payload: LicensePayload } | { ok: false; reason: string };

const b64u = (b: Buffer) => b.toString('base64url');
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Accepts a PEM or the base64 DER (SPKI) form of an Ed25519 public key. */
export function parsePublicKey(text: string): KeyObject {
  const t = text.trim();
  return t.includes('BEGIN') ? createPublicKey(t) : createPublicKey({ key: Buffer.from(t, 'base64'), format: 'der', type: 'spki' });
}

/** Licence format: `base64url(JSON payload) . base64url(Ed25519 signature over the first part)`. Verified fully offline. */
export function signLicense(payload: LicensePayload, privateKeyPem: string): string {
  const body = b64u(Buffer.from(JSON.stringify(payload)));
  return `${body}.${b64u(sign(null, Buffer.from(body), createPrivateKey(privateKeyPem)))}`;
}

export function verifyLicense(token: string, publicKey: KeyObject): LicenseCheck {
  const parts = token.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed licence' };
  let valid: boolean;
  try { valid = verify(null, Buffer.from(parts[0]), publicKey, Buffer.from(parts[1], 'base64url')); } catch { valid = false; }
  if (!valid) return { ok: false, reason: 'signature does not match' };
  let p: Partial<LicensePayload>;
  try { p = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch { return { ok: false, reason: 'unreadable payload' }; }
  if (p.v !== 1 || typeof p.id !== 'string' || typeof p.customer !== 'string' || !Array.isArray(p.modules) || !p.modules.every((m) => typeof m === 'string')
    || !Number.isInteger(p.maxUsers) || !Number.isInteger(p.maxCompanies) || !DATE.test(p.issuedAt ?? '') || !DATE.test(p.expiresAt ?? '')) {
    return { ok: false, reason: 'invalid payload' };
  }
  return { ok: true, payload: p as LicensePayload };
}

export type LicenseState = 'valid' | 'grace' | 'expired' | 'evaluation' | 'invalid';

export function stateFor(p: LicensePayload, today: string): 'valid' | 'grace' | 'expired' {
  if (today <= p.expiresAt) return 'valid';
  const graceEnd = new Date(`${p.expiresAt}T00:00:00Z`);
  graceEnd.setUTCDate(graceEnd.getUTCDate() + (p.graceDays ?? 30));
  return today <= graceEnd.toISOString().slice(0, 10) ? 'grace' : 'expired';
}
