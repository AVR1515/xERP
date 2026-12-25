import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';

export const PERMISSIONS = ['kv', 'notify', 'http', 'customfields.write'] as const;
export const manifestSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9-]{2,39}$/), name: z.string().trim().min(1).max(100), version: z.string().regex(/^\d+\.\d+\.\d+$/), description: z.string().max(500).optional(),
  permissions: z.array(z.enum(PERMISSIONS)).max(10).default([]), hosts: z.array(z.string().regex(/^[a-z0-9.-]+$/)).max(10).default([]),
  publisher: z.string().regex(/^[a-z0-9._-]{3,60}$/).optional(), licensed: z.boolean().optional(),
}).strict().refine((m) => !m.permissions.includes('http') || m.hosts.length > 0, 'The http permission needs a list of hosts');
export type Manifest = z.infer<typeof manifestSchema>;
export const MAX_CODE_BYTES = 200_000;
/** What the publisher signs: the manifest and the code, bound together. */
export const packageDigest = (manifest: unknown, code: string) => createHash('sha256').update(`${JSON.stringify(manifest)}\n${code}`).digest('hex');
export const codeHash = (code: string) => createHash('sha256').update(code).digest('hex');
const b64u = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

export function verifySignature(publicKeyPem: string, message: string, signatureB64: string): boolean {
  try { return verify(null, Buffer.from(message), createPublicKey(publicKeyPem), Buffer.from(signatureB64, 'base64')); } catch { return false; }
}
export interface LicenseClaims { plugin: string; companyId: string; expires: string; issuedTo?: string }
/** `payload.signature`, both base64url; signed by the publisher's Ed25519 key. */
export function verifyPluginLicense(token: string, publicKeyPem: string): LicenseClaims | null {
  const [p, s] = token.split('.'); if (!p || !s) return null;
  try { if (!verify(null, Buffer.from(p), createPublicKey(publicKeyPem), b64u(s))) return null; return JSON.parse(b64u(p).toString('utf8')) as LicenseClaims; } catch { return null; }
}
export const isEd25519 = (pem: string) => { try { return createPublicKey(pem).asymmetricKeyType === 'ed25519'; } catch { return false; } };
