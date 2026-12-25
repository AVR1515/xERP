import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { z } from 'zod';
import { loadConfig } from '../../config';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { safeRequest, OutboundError } from '../integrations/net-guard';
import { CustomFieldsService } from '../platform/custom-fields.service';
import { PlatformService } from '../platform/platform.service';
import { codeHash, isEd25519, manifestSchema, MAX_CODE_BYTES, packageDigest, verifyPluginLicense, verifySignature, type Manifest } from './package';
import { runSandboxed, type HostFn } from './sandbox';

type Row = Record<string, unknown>;
export const publisherIn = z.object({ keyId: z.string().regex(/^[a-z0-9._-]{3,60}$/), name: z.string().trim().min(1).max(100), publicKey: z.string().min(40).max(2000) });
export const installIn = z.object({ package: z.object({ manifest: z.unknown(), code: z.string().min(1), signature: z.string().max(500).optional() }), grant: z.array(z.string()).default([]), allowUnsigned: z.boolean().optional(), license: z.string().max(2000).optional() });
export const licenseIn = z.object({ token: z.string().min(10).max(2000) });
export const invokeIn = z.object({ event: z.record(z.string(), z.unknown()).default({}) });
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const ver = (v: string) => v.split('.').map(Number);
const newer = (a: string, b: string) => { const x = ver(a), y = ver(b); for (let i = 0; i < 3; i++) if (x[i]! !== y[i]!) return x[i]! > y[i]!; return false; };
const KV_MAX_BYTES = 100_000; const KV_MAX_KEYS = 100;

@Injectable()
export class PluginsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly cf: CustomFieldsService, private readonly platform: PlatformService) {}
  private q(sql: string, p: unknown[] = []) { return this.pool.query(sql, p).then((r) => r.rows as Row[]); }
  private pub(r: Row) { const m = r.manifest as Manifest; return { id: r.id, key: r.key, name: r.name, version: r.version, description: m.description ?? null, declaredPermissions: m.permissions, hosts: m.hosts, grantedPermissions: r.granted_permissions, publisher: r.publisher_key_id, signed: !!r.publisher_key_id, licensed: !!m.licensed, licenseExpiresAt: r.license_expires_at, status: r.status, codeSha256: r.code_sha256, runs: r.runs, failures: r.failures, lastRunAt: r.last_run_at }; }

  // ---- trusted publishers ---------------------------------------------------------------------------------------------------
  publishers(companyId: string) { return this.q('SELECT key_id, name, created_at FROM plg_publishers WHERE company_id = $1 ORDER BY key_id', [companyId]); }
  async addPublisher(companyId: string, user: AuthUser, i: z.infer<typeof publisherIn>) {
    if (!isEd25519(i.publicKey)) throw new BadRequestException('The public key must be an Ed25519 PEM key');
    try { await this.q('INSERT INTO plg_publishers (id, company_id, key_id, name, public_key, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), companyId, i.keyId, i.name, i.publicKey, user.id]); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('That publisher key is already trusted'); throw e; }
    await this.audit.record({ entity: 'plugin_publisher', entityId: i.keyId, action: 'trust', after: { keyId: i.keyId, name: i.name }, companyId, actor: who(user) }); return { keyId: i.keyId, name: i.name };
  }
  async removePublisher(companyId: string, user: AuthUser, keyId: string) {
    if ((await this.q('SELECT 1 FROM plg_plugins WHERE company_id = $1 AND publisher_key_id = $2', [companyId, keyId]))[0]) throw new ConflictException('Plugins from this publisher are installed; uninstall them first');
    await this.q('DELETE FROM plg_publishers WHERE company_id = $1 AND key_id = $2', [companyId, keyId]); await this.audit.record({ entity: 'plugin_publisher', entityId: keyId, action: 'revoke', after: {}, companyId, actor: who(user) }); return { deleted: true };
  }
  private async publisherKey(companyId: string, keyId: string) { return (await this.q('SELECT public_key FROM plg_publishers WHERE company_id = $1 AND key_id = $2', [companyId, keyId]))[0]?.public_key as string | undefined; }

  // ---- catalogue --------------------------------------------------------------------------------------------------------------
  async list(companyId: string) { return (await this.q(`SELECT p.*, (SELECT count(*)::int FROM plg_runs r WHERE r.plugin_id = p.id) AS runs, (SELECT count(*)::int FROM plg_runs r WHERE r.plugin_id = p.id AND r.status <> 'ok') AS failures, (SELECT max(created_at) FROM plg_runs r WHERE r.plugin_id = p.id) AS last_run_at FROM plg_plugins p WHERE company_id = $1 ORDER BY name`, [companyId])).map((r) => this.pub(r)); }
  private async row(companyId: string, key: string) { const r = (await this.q('SELECT * FROM plg_plugins WHERE company_id = $1 AND key = $2', [companyId, key]))[0]; if (!r) throw new NotFoundException('Plugin not found'); return r; }
  private async checkLicense(companyId: string, manifest: Manifest, token: string | undefined | null): Promise<Date | null> {
    if (!manifest.licensed) return null; if (!token) throw new BadRequestException('This plugin requires a license');
    const pem = manifest.publisher ? await this.publisherKey(companyId, manifest.publisher) : undefined; if (!pem) throw new BadRequestException('A licensed plugin must name a trusted publisher');
    const c = verifyPluginLicense(token, pem); if (!c) throw new BadRequestException('The license is not valid for this publisher');
    if (c.plugin !== manifest.key || c.companyId !== companyId) throw new BadRequestException('The license was issued for another plugin or company'); const exp = new Date(c.expires); if (Number.isNaN(exp.getTime()) || exp.getTime() <= Date.now()) throw new BadRequestException('The license has expired'); return exp;
  }
  async install(companyId: string, user: AuthUser, i: z.infer<typeof installIn>) {
    const mp = manifestSchema.safeParse(i.package.manifest); if (!mp.success) throw new BadRequestException(`Invalid manifest: ${mp.error.issues.map((x) => `${x.path.join('.')} ${x.message}`).join('; ')}`); const m = mp.data; const code = i.package.code;
    if (Buffer.byteLength(code) > MAX_CODE_BYTES) throw new BadRequestException(`The plugin code exceeds ${MAX_CODE_BYTES} bytes`);
    const extra = i.grant.filter((g) => !(m.permissions as string[]).includes(g)); if (extra.length) throw new BadRequestException(`Cannot grant permissions the plugin does not declare: ${extra.join(', ')}`);
    if (m.publisher) {
      const pem = await this.publisherKey(companyId, m.publisher); if (!pem) throw new BadRequestException(`Publisher "${m.publisher}" is not trusted by this company`);
      if (!i.package.signature || !verifySignature(pem, packageDigest(i.package.manifest, code), i.package.signature)) throw new BadRequestException('The package signature is not valid');
    } else if (!i.allowUnsigned) throw new BadRequestException('Unsigned plugins need explicit confirmation (allowUnsigned)');
    const lic = await this.checkLicense(companyId, m, i.license); const cur = (await this.q('SELECT * FROM plg_plugins WHERE company_id = $1 AND key = $2', [companyId, m.key]))[0];
    if (cur && !newer(m.version, cur.version as string)) throw new ConflictException(`Version ${m.version} is not newer than the installed ${cur.version as string}`);
    const grant = [...new Set(i.grant)]; const id = (cur?.id as string | undefined) ?? uuidv7();
    if (cur) await this.q(`UPDATE plg_plugins SET name = $2, version = $3, manifest = $4, code = $5, code_sha256 = $6, publisher_key_id = $7, granted_permissions = $8, license_expires_at = $9, license_token = $10, updated_at = now() WHERE id = $1`, [id, m.name, m.version, JSON.stringify(m), code, codeHash(code), m.publisher ?? null, grant, lic, i.license ?? null]);
    else await this.q(`INSERT INTO plg_plugins (id, company_id, key, name, version, manifest, code, code_sha256, publisher_key_id, granted_permissions, license_expires_at, license_token, installed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [id, companyId, m.key, m.name, m.version, JSON.stringify(m), code, codeHash(code), m.publisher ?? null, grant, lic, i.license ?? null, user.id]);
    await this.audit.record({ entity: 'plugin', entityId: id, action: cur ? 'upgrade' : 'install', after: { key: m.key, version: m.version, signed: !!m.publisher, granted: grant, sha256: codeHash(code) }, companyId, actor: who(user) });
    return (await this.list(companyId)).find((p) => p.key === m.key)!;
  }
  async setStatus(companyId: string, user: AuthUser, key: string, status: 'enabled' | 'disabled') { const p = await this.row(companyId, key); await this.q('UPDATE plg_plugins SET status = $2, updated_at = now() WHERE id = $1', [p.id, status]); await this.audit.record({ entity: 'plugin', entityId: p.id as string, action: status === 'enabled' ? 'enable' : 'disable', after: { key }, companyId, actor: who(user) }); return (await this.list(companyId)).find((x) => x.key === key)!; }
  async setLicense(companyId: string, user: AuthUser, key: string, token: string) {
    const p = await this.row(companyId, key); const exp = await this.checkLicense(companyId, p.manifest as Manifest, token); if (!exp) throw new BadRequestException('This plugin does not need a license');
    await this.q('UPDATE plg_plugins SET license_token = $2, license_expires_at = $3, updated_at = now() WHERE id = $1', [p.id, token, exp]); await this.audit.record({ entity: 'plugin', entityId: p.id as string, action: 'license', after: { key, expires: exp }, companyId, actor: who(user) }); return (await this.list(companyId)).find((x) => x.key === key)!;
  }
  async uninstall(companyId: string, user: AuthUser, key: string) { const p = await this.row(companyId, key); await this.q('DELETE FROM plg_plugins WHERE id = $1', [p.id]); await this.audit.record({ entity: 'plugin', entityId: p.id as string, action: 'uninstall', after: { key }, companyId, actor: who(user) }); return { deleted: true }; }
  async runs(companyId: string, key: string) { const p = await this.row(companyId, key); return this.q('SELECT id, trigger, status, duration_ms, logs, error, created_at FROM plg_runs WHERE plugin_id = $1 ORDER BY created_at DESC, id DESC LIMIT 100', [p.id]); }

  // ---- execution --------------------------------------------------------------------------------------------------------------
  private hostFor(p: Row, companyId: string, event: Record<string, unknown>): HostFn {
    const granted = new Set(p.granted_permissions as string[]); const m = p.manifest as Manifest; let notifies = 0, https = 0; const need = (perm: string) => { if (!granted.has(perm)) throw new Error(`Permission "${perm}" was not granted to this plugin`); };
    return async (name, raw) => {
      const a = (raw ?? {}) as Record<string, unknown>;
      switch (name) {
        case 'kv.get': { need('kv'); return (await this.q('SELECT v FROM plg_kv WHERE plugin_id = $1 AND k = $2', [p.id, String(a.k)]))[0]?.v ?? null; }
        case 'kv.set': {
          need('kv'); const k = String(a.k); const v = JSON.stringify(a.v ?? null); if (!k || k.length > 100) throw new Error('Invalid key'); if (Buffer.byteLength(v) > 20_000) throw new Error('Value too large (20 KB max)');
          const u = (await this.q(`SELECT count(*)::int AS n, COALESCE(sum(length(v::text)), 0)::int AS bytes, COALESCE(sum(length(v::text)) FILTER (WHERE k = $2), 0)::int AS mine, bool_or(k = $2) AS has FROM plg_kv WHERE plugin_id = $1`, [p.id, k]))[0]!;
          if (!u.has && (u.n as number) >= KV_MAX_KEYS) throw new Error('Storage key limit reached'); if ((u.bytes as number) - (u.mine as number) + Buffer.byteLength(v) > KV_MAX_BYTES) throw new Error('Storage quota exceeded (100 KB)');
          await this.q('INSERT INTO plg_kv (plugin_id, k, v) VALUES ($1,$2,$3::jsonb) ON CONFLICT (plugin_id, k) DO UPDATE SET v = EXCLUDED.v', [p.id, k, v]); return true;
        }
        case 'kv.delete': need('kv'); await this.q('DELETE FROM plg_kv WHERE plugin_id = $1 AND k = $2', [p.id, String(a.k)]); return true;
        case 'notify': {
          need('notify'); if (++notifies > 5) throw new Error('At most 5 notifications per run'); const title = String(a.title ?? '').slice(0, 200); if (!title) throw new Error('title is required');
          const u = a.userId ? (await this.q(`SELECT id FROM iam_users WHERE id = $1`, [String(a.userId)]))[0] : (await this.q('SELECT id FROM iam_users WHERE email = $1', [String(event.actor ?? '')]))[0]; if (!u) throw new Error('Unknown user to notify');
          await this.platform.notify({ userId: u.id as string, companyId, type: 'plugin.notify', title: `[${m.name}] ${title}`, ...(a.body ? { body: String(a.body).slice(0, 1000) } : {}) }); return true;
        }
        case 'http.post': {
          need('http'); if (++https > 5) throw new Error('At most 5 HTTP calls per run'); let u: URL; try { u = new URL(String(a.url)); } catch { throw new Error('Invalid URL'); }
          if (!m.hosts.includes(u.hostname)) throw new Error(`Host "${u.hostname}" is not declared in the plugin manifest`); const body = JSON.stringify(a.body ?? null); if (Buffer.byteLength(body) > 100_000) throw new Error('Body too large');
          try { const r = await safeRequest(u.toString(), { method: 'POST', allowPrivate: loadConfig().OUTBOUND_ALLOW_PRIVATE === 'true', timeoutMs: 8000, maxBytes: 4096, headers: { 'Content-Type': 'application/json', 'User-Agent': `xERP-Plugin/${m.key}` }, body }); return { status: r.status }; } catch (e) { throw new Error(e instanceof OutboundError ? e.message : 'Request failed', { cause: e }); }
        }
        case 'customFields.set': { need('customfields.write'); await this.cf.set(companyId, String(a.entity), String(a.id), { [String(a.key)]: a.value }); return true; }
        default: throw new Error(`Unknown host call ${name}`);
      }
    };
  }
  /** Runs a plugin's `handle(event)` in the sandbox and records the run. Never throws for plugin failures. */
  async invoke(companyId: string, key: string, event: Record<string, unknown>, trigger: string) {
    const p = await this.row(companyId, key); if (p.status !== 'enabled') throw new ConflictException('The plugin is disabled');
    const m = p.manifest as Manifest; if (m.licensed) { if (!p.license_expires_at || new Date(p.license_expires_at as string).getTime() <= Date.now()) throw new ConflictException('The plugin license has expired'); }
    const t0 = Date.now(); const r = await runSandboxed(p.code as string, event, this.hostFor(p, companyId, event)); const ms = Date.now() - t0; const status = r.ok ? 'ok' : r.timedOut ? 'timeout' : 'failed';
    await this.q('INSERT INTO plg_runs (id, company_id, plugin_id, trigger, status, duration_ms, logs, error) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [uuidv7(), companyId, p.id, trigger, status, ms, JSON.stringify(r.logs), r.error ?? null]);
    return { ok: r.ok, result: r.result ?? null, error: r.error ?? null, logs: r.logs, durationMs: ms };
  }
}
