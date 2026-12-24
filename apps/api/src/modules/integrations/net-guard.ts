import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

/** True for addresses an outbound integration must never reach (loopback, private, link-local/metadata, CGNAT, multicast, unspecified). */
export function isPrivateAddress(ip: string): boolean {
  const v = net.isIP(ip); if (!v) return true;
  if (v === 6) {
    const l = ip.toLowerCase(); if (l === '::1' || l === '::') return true; const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(l); if (mapped) return isPrivateAddress(mapped[1]!);
    return /^f[cd]/.test(l) || /^fe[89ab]/.test(l) || /^ff/.test(l);
  }
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || a >= 224;
}
export interface OutResponse { status: number; headers: http.IncomingHttpHeaders; text: string }
export interface OutOptions { method: string; headers?: Record<string, string>; body?: string | Buffer; timeoutMs?: number; allowPrivate?: boolean; maxBytes?: number }
export class OutboundError extends Error {}
export function validateUrl(raw: string, allowPrivate: boolean): URL {
  let u: URL; try { u = new URL(raw); } catch { throw new OutboundError('Invalid URL'); }
  if (u.username || u.password) throw new OutboundError('Credentials in the URL are not allowed');
  if (u.protocol !== 'https:' && !(allowPrivate && u.protocol === 'http:')) throw new OutboundError('Only https:// URLs are allowed');
  return u;
}
/** HTTP(S) request that refuses private destinations. The address is validated at connect time (no DNS-rebinding window) and redirects are never followed. */
export function safeRequest(rawUrl: string, o: OutOptions): Promise<OutResponse> {
  const allowPrivate = o.allowPrivate ?? false; const u = validateUrl(rawUrl, allowPrivate);
  const literal = u.hostname.replace(/^\[|\]$/g, ''); if (net.isIP(literal) && !allowPrivate && isPrivateAddress(literal)) throw new OutboundError('Destination is not allowed'); const lib = u.protocol === 'https:' ? https : http; const max = o.maxBytes ?? 1_000_000;
  const lookup: net.LookupFunction = (host, opts, cb) => { dns.lookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return (cb as (e: Error) => void)(err); const list = addrs as dns.LookupAddress[]; const bad = list.find((a) => !allowPrivate && isPrivateAddress(a.address));
    if (bad || !list.length) return (cb as (e: Error) => void)(new OutboundError('Destination is not allowed')); const a = list[0]!; (cb as (e: null, a: string, f: number) => void)(null, a.address, a.family);
  }); };
  return new Promise((resolve, reject) => {
    const req = lib.request(u, { method: o.method, headers: { ...(o.headers ?? {}), ...(o.body !== undefined ? { 'Content-Length': String(Buffer.byteLength(o.body)) } : {}) }, lookup, timeout: o.timeoutMs ?? 10_000 }, (res) => {
      const chunks: Buffer[] = []; let n = 0; res.on('data', (c: Buffer) => { n += c.length; if (n <= max) chunks.push(c); }); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') })); res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new OutboundError('Timed out'))); req.on('error', reject); if (o.body !== undefined) req.write(o.body); req.end();
  });
}
