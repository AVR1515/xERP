import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, UnauthorizedException, UnprocessableEntityException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import nodemailer from 'nodemailer';
import type { Pool } from 'pg';
import { z } from 'zod';
import { loadConfig } from '../../config';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { decryptSecret, encryptSecret } from '../iam/crypto-secrets';
import type { AuthUser } from '../iam/iam.service';
import { SalesOrdersService } from '../sales/orders.service';
import { mapShopifyOrder, mapWooOrder, SIGNATURE_HEADER, verifyShopSignature, type ShopOrder } from './ecommerce-rules';
import { safeRequest, validateUrl } from './net-guard';
import { signS3 } from './sigv4';

type Row = Record<string, unknown>;
const uuid = z.string().uuid();
const s3Config = z.object({ endpoint: z.string().url(), region: z.string().min(1).max(40), bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/), accessKeyId: z.string().min(3).max(128), prefix: z.string().max(200).optional() });
const smtpConfig = z.object({ host: z.string().min(1).max(200), port: z.number().int().min(1).max(65535), secure: z.boolean().optional(), user: z.string().max(200).optional(), from: z.string().min(3).max(200) });
const shopConfig = z.object({ defaultCustomerId: uuid, warehouseId: uuid.nullable().optional() });
const CONFIG = { s3: s3Config, smtp: smtpConfig, shopify: shopConfig, woocommerce: shopConfig } as const;
export const connectionIn = z.object({ type: z.enum(['s3', 'smtp', 'shopify', 'woocommerce']), name: z.string().trim().min(1).max(100), config: z.record(z.string(), z.unknown()), secret: z.string().min(1).max(500).optional() });
export const connectionUpdate = z.object({ name: z.string().trim().min(1).max(100).optional(), config: z.record(z.string(), z.unknown()).optional(), secret: z.string().min(1).max(500).optional(), status: z.enum(['active', 'inactive']).optional() });
export const uploadIn = z.object({ key: z.string().min(1).max(500).regex(/^[A-Za-z0-9!_.*'()/ -]+$/, 'Invalid object key').refine((k) => !k.includes('..'), 'Invalid object key'), text: z.string().max(5_000_000).optional(), base64: z.string().max(7_000_000).optional(), contentType: z.string().max(100).optional() }).refine((v) => (v.text === undefined) !== (v.base64 === undefined), 'Send either text or base64');
export const listIn = z.object({ prefix: z.string().max(200).optional() });
export const sendMailIn = z.object({ to: z.string().email(), subject: z.string().min(1).max(200), text: z.string().min(1).max(50_000) });
export const importIn = z.object({ payload: z.record(z.string(), z.unknown()) });
const who = (u: AuthUser) => ({ id: u.id, email: u.email });

@Injectable()
export class ConnectorsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly orders: SalesOrdersService) {}
  private get allowPrivate() { return loadConfig().OUTBOUND_ALLOW_PRIVATE === 'true'; }
  private q(sql: string, p: unknown[] = []) { return this.pool.query(sql, p).then((r) => r.rows as Row[]); }
  private pub(r: Row) { return { id: r.id, type: r.type, name: r.name, config: r.config, status: r.status, hasSecret: !!r.secret_enc, lastTestAt: r.last_test_at, lastTestOk: r.last_test_ok, lastTestMessage: r.last_test_message, createdAt: r.created_at, ...(r.type === 'shopify' || r.type === 'woocommerce' ? { inboundPath: `/api/v1/connectors/inbound/${r.id as string}` } : {}) }; }
  private cfg(type: keyof typeof CONFIG, config: unknown) { const r = CONFIG[type].safeParse(config); if (!r.success) throw new BadRequestException(r.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ')); return r.data as Record<string, unknown>; }

  async list(companyId: string) { return (await this.q('SELECT * FROM conn_connections WHERE company_id = $1 ORDER BY name', [companyId])).map((r) => this.pub(r)); }
  private async row(companyId: string, id: string) { const r = (await this.q('SELECT * FROM conn_connections WHERE id = $1 AND company_id = $2', [id, companyId]))[0]; if (!r) throw new NotFoundException('Connection not found'); return r; }
  async create(companyId: string, user: AuthUser, i: z.infer<typeof connectionIn>) {
    const config = this.cfg(i.type, i.config); const ecommerce = i.type === 'shopify' || i.type === 'woocommerce'; let secret = i.secret; let generated = false;
    if (ecommerce && !secret) { secret = `whs_${randomBytes(24).toString('base64url')}`; generated = true; }
    if ((i.type === 's3' || (i.type === 'smtp' && config.user)) && !secret) throw new BadRequestException('A secret is required for this connection');
    if (i.type === 's3') validateUrl(config.endpoint as string, this.allowPrivate);
    if (ecommerce && !(await this.q(`SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND is_customer AND deleted_at IS NULL`, [config.defaultCustomerId, companyId]))[0]) throw new BadRequestException('defaultCustomerId must be a customer of this company');
    const id = uuidv7();
    try { await this.q('INSERT INTO conn_connections (id, company_id, type, name, config, secret_enc, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, i.type, i.name, JSON.stringify(config), secret ? encryptSecret(secret) : null, user.id]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A connection with that name already exists'); throw e; }
    await this.audit.record({ entity: 'connector', entityId: id, action: 'create', after: { type: i.type, name: i.name, config }, companyId, actor: who(user) });
    return { ...this.pub(await this.row(companyId, id)), ...(generated ? { sharedSecret: secret, notice: 'Paste this shared secret into the shop’s webhook settings; it cannot be shown again.' } : {}) };
  }
  async update(companyId: string, user: AuthUser, id: string, i: z.infer<typeof connectionUpdate>) {
    const cur = await this.row(companyId, id); const config = i.config ? this.cfg(cur.type as keyof typeof CONFIG, i.config) : (cur.config as Row); if (i.config && cur.type === 's3') validateUrl(config.endpoint as string, this.allowPrivate);
    await this.q('UPDATE conn_connections SET name = $2, config = $3, secret_enc = $4, status = $5 WHERE id = $1', [id, i.name ?? cur.name, JSON.stringify(config), i.secret ? encryptSecret(i.secret) : cur.secret_enc, i.status ?? cur.status]);
    await this.audit.record({ entity: 'connector', entityId: id, action: 'update', after: { name: i.name, status: i.status, config: i.config, secretChanged: !!i.secret }, companyId, actor: who(user) }); return this.pub(await this.row(companyId, id));
  }
  async remove(companyId: string, user: AuthUser, id: string) { await this.row(companyId, id); await this.q('DELETE FROM conn_connections WHERE id = $1', [id]); await this.audit.record({ entity: 'connector', entityId: id, action: 'delete', after: {}, companyId, actor: who(user) }); return { deleted: true }; }
  logs(companyId: string, id: string) { return this.q('SELECT action, ok, message, ref, created_at FROM conn_logs WHERE connection_id = $1 AND company_id = $2 ORDER BY created_at DESC LIMIT 100', [id, companyId]); }
  private async log(c: Row, action: string, ok: boolean, message: string | null, ref?: string) { await this.q('INSERT INTO conn_logs (id, company_id, connection_id, action, ok, message, ref) VALUES ($1,$2,$3,$4,$5,$6,$7)', [uuidv7(), c.company_id, c.id, action, ok, message?.slice(0, 500) ?? null, ref ?? null]); }
  private active(c: Row) { if (c.status !== 'active') throw new ConflictException('The connection is inactive'); return c; }

  // ---- S3-compatible storage ---------------------------------------------------------------------------------------------------------
  private async s3(c: Row, method: string, key: string, query: Record<string, string>, body?: string | Buffer, contentType?: string) {
    const cfg = c.config as z.infer<typeof s3Config>; const base = new URL(cfg.endpoint); const u = new URL(`${base.origin}${base.pathname.replace(/\/$/, '')}/${cfg.bucket}${key ? `/${key.split('/').map(encodeURIComponent).join('/')}` : ''}`);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    const headers = signS3({ method, url: u, region: cfg.region, accessKeyId: cfg.accessKeyId, secretAccessKey: decryptSecret(c.secret_enc as string), ...(body !== undefined ? { body } : {}), ...(contentType ? { headers: { 'content-type': contentType } } : {}) });
    return safeRequest(u.toString(), { method, headers, ...(body !== undefined ? { body } : {}), allowPrivate: this.allowPrivate, timeoutMs: 20_000, maxBytes: 2_000_000 });
  }
  async upload(companyId: string, user: AuthUser, id: string, i: z.infer<typeof uploadIn>) {
    const c = this.active(await this.row(companyId, id)); if (c.type !== 's3') throw new BadRequestException('Not a storage connection'); const prefix = ((c.config as Row).prefix as string | undefined) ?? ''; const key = `${prefix}${i.key}`.replace(/^\/+/, '');
    const body = i.text !== undefined ? i.text : Buffer.from(i.base64!, 'base64'); const r = await this.s3(c, 'PUT', key, {}, body, i.contentType ?? 'application/octet-stream');
    const ok = r.status >= 200 && r.status < 300; await this.log(c, 'upload', ok, ok ? null : `HTTP ${r.status}`, key); await this.audit.record({ entity: 'connector', entityId: id, action: 'upload', after: { key, bytes: Buffer.byteLength(body), ok }, companyId, actor: who(user) });
    if (!ok) throw new UnprocessableEntityException(`The storage service answered HTTP ${r.status}`); return { key, bytes: Buffer.byteLength(body) };
  }
  async listObjects(companyId: string, id: string, prefix?: string) {
    const c = this.active(await this.row(companyId, id)); if (c.type !== 's3') throw new BadRequestException('Not a storage connection'); const r = await this.s3(c, 'GET', '', { 'list-type': '2', 'max-keys': '100', ...(prefix ? { prefix: `${((c.config as Row).prefix as string | undefined) ?? ''}${prefix}` } : {}) });
    if (r.status !== 200) throw new UnprocessableEntityException(`The storage service answered HTTP ${r.status}`); return { objects: [...r.text.matchAll(/<Key>([^<]+)<\/Key>(?:[\s\S]*?<Size>(\d+)<\/Size>)?/g)].map((m) => ({ key: m[1], size: m[2] ? Number(m[2]) : null })) };
  }

  // ---- SMTP ------------------------------------------------------------------------------------------------------------------------
  private transport(c: Row) { const g = c.config as z.infer<typeof smtpConfig>; return nodemailer.createTransport({ host: g.host, port: g.port, secure: g.secure ?? false, ...(g.user ? { auth: { user: g.user, pass: decryptSecret(c.secret_enc as string) } } : {}), connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 15000 }); }
  async sendMail(companyId: string, user: AuthUser, id: string, i: z.infer<typeof sendMailIn>) {
    const c = this.active(await this.row(companyId, id)); if (c.type !== 'smtp') throw new BadRequestException('Not an email connection'); const g = c.config as z.infer<typeof smtpConfig>;
    try { const info = await this.transport(c).sendMail({ from: g.from, to: i.to, subject: i.subject, text: i.text }); await this.log(c, 'send', true, null, info.messageId); await this.audit.record({ entity: 'connector', entityId: id, action: 'send_mail', after: { to: i.to, subject: i.subject }, companyId, actor: who(user) }); return { accepted: info.accepted, messageId: info.messageId }; }
    catch (e) { await this.log(c, 'send', false, (e as Error).message); throw new UnprocessableEntityException(`The mail server refused the message: ${(e as Error).message}`.slice(0, 300)); }
  }

  // ---- connection test -------------------------------------------------------------------------------------------------------------
  async test(companyId: string, user: AuthUser, id: string) {
    const c = await this.row(companyId, id); let ok = false; let message: string;
    try {
      if (c.type === 's3') { const r = await this.s3(c, 'GET', '', { 'list-type': '2', 'max-keys': '1' }); ok = r.status === 200; message = ok ? 'Bucket reachable' : `HTTP ${r.status}`; }
      else if (c.type === 'smtp') { await this.transport(c).verify(); ok = true; message = 'SMTP server accepted the connection'; }
      else { const own = (await this.q('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND is_customer AND deleted_at IS NULL', [(c.config as Row).defaultCustomerId, companyId]))[0]; ok = !!own && !!c.secret_enc; message = ok ? 'Ready to receive orders' : 'Default customer missing'; }
    } catch (e) { message = ((e as Error).message ?? 'Failed').slice(0, 300); }
    await this.q('UPDATE conn_connections SET last_test_at = now(), last_test_ok = $2, last_test_message = $3 WHERE id = $1', [id, ok, message]); await this.log(c, 'test', ok, message);
    await this.audit.record({ entity: 'connector', entityId: id, action: 'test', after: { ok, message }, companyId, actor: who(user) }); return { ok, message };
  }

  // ---- e-commerce orders -----------------------------------------------------------------------------------------------------------
  private async importOrder(c: Row, shop: ShopOrder): Promise<{ status: 'created' | 'duplicate'; orderId: string; number: string }> {
    const companyId = c.company_id as string; const cfg = c.config as z.infer<typeof shopConfig>; const ref = `${c.type as string}:${c.id as string}:${shop.externalId}`;
    const dup = (await this.q('SELECT id, number FROM sales_orders WHERE company_id = $1 AND external_ref = $2 AND deleted_at IS NULL', [companyId, ref]))[0]; if (dup) return { status: 'duplicate', orderId: dup.id as string, number: dup.number as string };
    if (!shop.lines.length || shop.lines.some((l) => l.qty === '0')) throw new UnprocessableEntityException('The order has no valid lines');
    const customer = shop.email ? (await this.q(`SELECT id FROM md_parties WHERE company_id = $1 AND is_customer AND lower(email) = $2 AND deleted_at IS NULL ORDER BY created_at LIMIT 1`, [companyId, shop.email]))[0] : undefined;
    const lines: { productId: string; qty: string; unitPrice?: string; discountPct: string }[] = []; const missing: string[] = [];
    for (const l of shop.lines) {
      const p = l.sku ? (await this.q(`SELECT id FROM md_products WHERE company_id = $1 AND lower(sku) = lower($2) AND is_sellable AND status = 'active' AND deleted_at IS NULL`, [companyId, l.sku]))[0] : undefined;
      if (!p) { missing.push(l.sku ?? l.title); continue; } lines.push({ productId: p.id as string, qty: l.qty, discountPct: '0', ...(l.price !== null && Number(l.price) >= 0 ? { unitPrice: l.price } : {}) });
    }
    if (missing.length) throw new UnprocessableEntityException(`Unknown SKU: ${missing.join(', ')}`);
    const actor: AuthUser = { id: c.id as string, email: `connector:${c.name as string}`, fullName: c.name as string, permissions: new Set<string>(), companyAccess: [companyId], twoFactorEnabled: false };
    try {
      const o = await this.orders.create(companyId, actor, { customerId: (customer?.id as string | undefined) ?? cfg.defaultCustomerId, customerPo: shop.number, warehouseId: cfg.warehouseId ?? null, notes: `${c.type === 'shopify' ? 'Shopify' : 'WooCommerce'} order ${shop.number}${shop.shippingNote ? ` — ship to ${shop.shippingNote}` : ''}${shop.email && !customer ? ` — guest ${shop.customerName ?? ''} <${shop.email}>` : ''}`, lines });
      await this.q(`UPDATE sales_orders SET source = 'ecommerce', external_ref = $2 WHERE id = $1`, [o.id, ref]); return { status: 'created', orderId: o.id as string, number: o.number as string };
    } catch (e) { if ((e as { code?: string }).code === '23505') { const d = (await this.q('SELECT id, number FROM sales_orders WHERE company_id = $1 AND external_ref = $2', [companyId, ref]))[0]; if (d) return { status: 'duplicate', orderId: d.id as string, number: d.number as string }; } throw e; }
  }
  private map(c: Row, payload: Record<string, unknown>): ShopOrder { try { return c.type === 'shopify' ? mapShopifyOrder(payload) : mapWooOrder(payload); } catch (e) { throw new BadRequestException((e as Error).message); } }
  /** Manual import of one order payload (for testing a mapping or replaying a missed webhook). */
  async importManual(companyId: string, user: AuthUser, id: string, payload: Record<string, unknown>) {
    const c = this.active(await this.row(companyId, id)); if (c.type !== 'shopify' && c.type !== 'woocommerce') throw new BadRequestException('Not an e-commerce connection');
    try { const r = await this.importOrder(c, this.map(c, payload)); await this.log(c, 'import', true, r.status, r.number); await this.audit.record({ entity: 'connector', entityId: id, action: 'import_order', after: r, companyId, actor: who(user) }); return r; }
    catch (e) { await this.log(c, 'import', false, (e as Error).message); throw e; }
  }
  /** Public webhook receiver: authenticated only by the shop's HMAC signature over the raw body. */
  async inbound(id: string, raw: Buffer, headers: Record<string, string | string[] | undefined>) {
    const c = (await this.q(`SELECT * FROM conn_connections WHERE id = $1 AND status = 'active' AND type IN ('shopify', 'woocommerce')`, [id]))[0]; if (!c || !c.secret_enc) throw new NotFoundException('Unknown connection');
    const sig = headers[SIGNATURE_HEADER[c.type as 'shopify']]; if (!verifyShopSignature(decryptSecret(c.secret_enc as string), raw, Array.isArray(sig) ? sig[0] : sig)) { await this.log(c, 'inbound', false, 'Invalid signature'); throw new UnauthorizedException('Invalid signature'); }
    let payload: Record<string, unknown>; try { payload = JSON.parse(raw.toString('utf8')) as Record<string, unknown>; } catch { return { status: 'ignored' }; } // WooCommerce sends a non-JSON ping when a webhook is created
    if (payload.id === undefined) return { status: 'ignored' };
    try { const r = await this.importOrder(c, this.map(c, payload)); await this.log(c, 'inbound', true, r.status, r.number); await this.audit.record({ entity: 'connector', entityId: id, action: 'import_order', after: r, companyId: c.company_id as string, actor: { id: c.id as string, email: `connector:${c.name as string}` } }); return r; }
    catch (e) { await this.log(c, 'inbound', false, (e as Error).message); throw e; }
  }
}
