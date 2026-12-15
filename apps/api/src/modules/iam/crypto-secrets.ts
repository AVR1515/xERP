import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { loadConfig } from '../../config';

/** AES-256-GCM for secrets at rest (TOTP seeds, client secrets, bind passwords). Key comes from SECRETS_KEY, else JWT_SECRET. */
function key(): Buffer {
  const c = loadConfig();
  return createHash('sha256').update(`xerp-secrets:${c.SECRETS_KEY ?? c.JWT_SECRET}`).digest();
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

export function decryptSecret(stored: string): string {
  const [v, iv, tag, ct] = stored.split('.');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('Unsupported secret format');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

/** Deterministic keyed hash for looking up / de-duplicating sensitive values (tax IDs) without storing them in clear. */
export function blindIndex(value: string): string {
  return createHmac('sha256', key()).update(value).digest('hex');
}
