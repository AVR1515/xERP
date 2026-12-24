import { createHash, createHmac } from 'node:crypto';

const sha = (d: string | Buffer) => createHash('sha256').update(d).digest('hex');
const hmac = (k: string | Buffer, d: string) => createHmac('sha256', k).update(d).digest();
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export interface SigInput { method: string; url: URL; region: string; accessKeyId: string; secretAccessKey: string; body?: string | Buffer; now?: Date; service?: string; headers?: Record<string, string> }
/** AWS Signature V4 for S3-compatible storage (AWS, Cloudflare R2, MinIO). Returns the headers to send. */
export function signS3(i: SigInput): Record<string, string> {
  const now = i.now ?? new Date(); const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); const day = amzDate.slice(0, 8); const service = i.service ?? 's3';
  const payloadHash = sha(i.body ?? ''); const host = i.url.host;
  const headers: Record<string, string> = { ...(i.headers ?? {}), host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort(); const canonHeaders = names.map((n) => `${n}:${String(Object.entries(headers).find(([k]) => k.toLowerCase() === n)![1]).trim()}\n`).join('');
  const path = i.url.pathname.split('/').map((s) => enc(decodeURIComponent(s))).join('/') || '/';
  const query = [...i.url.searchParams.entries()].map(([k, v]) => [enc(k), enc(v)] as const).sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const canonical = [i.method.toUpperCase(), path, query, canonHeaders, names.join(';'), payloadHash].join('\n'); const scope = `${day}/${i.region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${i.secretAccessKey}`, day), i.region), service), 'aws4_request'); const signature = createHmac('sha256', key).update(toSign).digest('hex');
  const { host: _h, ...send } = headers; void _h;
  return { ...send, Authorization: `AWS4-HMAC-SHA256 Credential=${i.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}
