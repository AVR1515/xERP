import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { SalesOrdersService } from './orders.service';
import { type SalesLineIn, SalesPricingService } from './pricing.service';

export const SQ_ENTITY = 'sales_quote';
export interface QuoteInput { customerId: string; quoteDate?: string; validUntil?: string; warehouseId?: string | null; salespersonId?: string | null; notes?: string | null; lines: SalesLineIn[] }
const today = () => new Date().toISOString().slice(0, 10);
const day = (v: Date | string) => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
const COLS = `q.id, q.number, q.status, q.customer_id, c.legal_name AS customer_name, q.quote_date, q.valid_until, (q.status IN ('draft', 'sent') AND q.valid_until < CURRENT_DATE) AS is_expired, q.currency, q.warehouse_id, q.salesperson_id, u.email AS salesperson_email, q.notes, q.subtotal, q.discount_total, q.total, q.version,
  (SELECT o.id FROM sales_orders o WHERE o.quote_id = q.id AND o.status <> 'cancelled' AND o.deleted_at IS NULL LIMIT 1) AS order_id`;
const FROM = `FROM sales_quotes q JOIN md_parties c ON c.id = q.customer_id LEFT JOIN iam_users u ON u.id = q.salesperson_id`;

@Injectable()
export class SalesQuotesService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly pricing: SalesPricingService, private readonly orders: SalesOrdersService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }
  private async nextNumber(companyId: string, date: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'SALES_QUOTE', date, c); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'SALES_QUOTE', format: 'SQ-{YYYY}-{N:5}', reset: 'yearly', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'SALES_QUOTE', date, c);
    }
  }

  async list(companyId: string, f: { status?: string; customerId?: string; q?: string }) {
    const where = ['q.company_id = $1', 'q.deleted_at IS NULL']; const p: unknown[] = [companyId];
    if (f.status) { p.push(f.status); where.push(`q.status = $${p.length}`); }
    if (f.customerId) { p.push(f.customerId); where.push(`q.customer_id = $${p.length}`); }
    if (f.q) { p.push(`%${f.q.replace(/[%_\\]/g, '\\$&')}%`); where.push(`(q.number ILIKE $${p.length} OR c.legal_name ILIKE $${p.length})`); }
    return this.q(`SELECT ${COLS}, (SELECT count(*)::int FROM sales_quote_lines l WHERE l.quote_id = q.id) AS line_count ${FROM} WHERE ${where.join(' AND ')} ORDER BY q.quote_date DESC, q.created_at DESC LIMIT 500`, p);
  }
  async get(companyId: string, id: string, db: Pick<Pool, 'query'> = this.pool) {
    const h = (await db.query(`SELECT ${COLS} ${FROM} WHERE q.id = $1 AND q.company_id = $2 AND q.deleted_at IS NULL`, [id, companyId])).rows[0];
    if (!h) throw new NotFoundException('Quotation not found');
    const lines = (await db.query(`SELECT l.id, l.line_no, l.product_id, p.sku, l.description, l.qty, l.uom_id, um.code AS uom, l.list_price, l.discount_pct, l.unit_price, l.amount
      FROM sales_quote_lines l LEFT JOIN md_products p ON p.id = l.product_id LEFT JOIN md_uoms um ON um.id = l.uom_id WHERE l.quote_id = $1 ORDER BY l.line_no`, [id])).rows;
    return { ...h, lines };
  }

  private async writeLines(c: PoolClient, companyId: string, user: AuthUser, id: string, customerId: string, date: string, warehouseId: string | null, lines: SalesLineIn[]) {
    const priced = await this.pricing.priceLines(companyId, user, customerId, date, lines, { warehouseId });
    await c.query('DELETE FROM sales_quote_lines WHERE quote_id = $1', [id]);
    let n = 0;
    for (const l of priced.lines) await c.query('INSERT INTO sales_quote_lines (id, quote_id, company_id, line_no, product_id, description, qty, uom_id, list_price, discount_pct, discount_rule_id, unit_price, amount) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [uuidv7(), id, companyId, ++n, l.productId, l.description, l.qty, l.uomId, l.listPrice, l.discountPct, l.discountRuleId, l.unitPrice, l.amount]);
    await c.query('UPDATE sales_quotes SET subtotal = $2, discount_total = $3, total = $4 WHERE id = $1', [id, priced.subtotal, priced.discountTotal, priced.total]);
  }

  async create(companyId: string, user: AuthUser, i: QuoteInput) {
    await this.pricing.customer(companyId, i.customerId);
    const date = i.quoteDate ?? today();
    const settings = await this.pricing.getSettings(companyId);
    const validUntil = i.validUntil ?? addDays(date, settings.quoteValidityDays);
    if (validUntil < date) throw new BadRequestException('The quotation expires before its date');
    const currency = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0]?.base_currency as string;
    const id = uuidv7();
    await this.tx(async (c) => {
      const number = await this.nextNumber(companyId, date, c);
      await c.query('INSERT INTO sales_quotes (id, company_id, number, customer_id, quote_date, valid_until, currency, warehouse_id, salesperson_id, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [id, companyId, number, i.customerId, date, validUntil, currency, i.warehouseId ?? null, i.salespersonId ?? user.id, i.notes ?? null, user.id]);
      await this.writeLines(c, companyId, user, id, i.customerId, date, i.warehouseId ?? null, i.lines);
      await this.audit.record({ entity: SQ_ENTITY, entityId: id, action: 'create', after: { number, customerId: i.customerId }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }

  private async lock(c: PoolClient, companyId: string, id: string) {
    const h = (await c.query('SELECT id, number, status, version, customer_id, quote_date, warehouse_id, valid_until FROM sales_quotes WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [id, companyId])).rows[0];
    if (!h) throw new NotFoundException('Quotation not found');
    return h as { id: string; number: string; status: string; version: number; customer_id: string; quote_date: Date | string; warehouse_id: string | null; valid_until: Date | string };
  }

  async update(companyId: string, user: AuthUser, id: string, i: Partial<Omit<QuoteInput, 'customerId'>> & { version: number }) {
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (h.status !== 'draft') throw new ConflictException(`A ${h.status} quotation cannot be edited`);
      if (h.version !== i.version) throw new ConflictException('The quotation was changed by someone else');
      const sets = ['version = version + 1', 'updated_at = now()']; const p: unknown[] = [id];
      const set = (col: string, v: unknown) => { p.push(v); sets.push(`${col} = $${p.length}`); };
      if (i.quoteDate !== undefined) set('quote_date', i.quoteDate);
      if (i.validUntil !== undefined) set('valid_until', i.validUntil);
      if (i.warehouseId !== undefined) set('warehouse_id', i.warehouseId);
      if (i.salespersonId) set('salesperson_id', i.salespersonId);
      if (i.notes !== undefined) set('notes', i.notes);
      await c.query(`UPDATE sales_quotes SET ${sets.join(', ')} WHERE id = $1`, p);
      const qd = i.quoteDate ?? day(h.quote_date); const vu = i.validUntil ?? day(h.valid_until);
      if (vu < qd) throw new BadRequestException('The quotation expires before its date');
      if (i.lines) await this.writeLines(c, companyId, user, id, h.customer_id, qd, i.warehouseId === undefined ? h.warehouse_id : i.warehouseId, i.lines);
      await this.audit.record({ entity: SQ_ENTITY, entityId: id, action: 'update', after: { number: h.number }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }

  private async move(companyId: string, user: AuthUser, id: string, from: string[], to: string, action: string, checkExpiry = false) {
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (!from.includes(h.status)) throw new ConflictException(`A ${h.status} quotation cannot be ${action === 'send' ? 'sent' : action === 'accept' ? 'accepted' : action === 'reject' ? 'rejected' : 'cancelled'}`);
      if (checkExpiry && day(h.valid_until) < today()) throw new ConflictException('The quotation has expired');
      await c.query('UPDATE sales_quotes SET status = $2, version = version + 1, updated_at = now() WHERE id = $1', [id, to]);
      await this.audit.record({ entity: SQ_ENTITY, entityId: id, action, after: { number: h.number }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }
  send(companyId: string, user: AuthUser, id: string) { return this.move(companyId, user, id, ['draft'], 'sent', 'send', true); }
  accept(companyId: string, user: AuthUser, id: string) { return this.move(companyId, user, id, ['sent'], 'accepted', 'accept', true); }
  reject(companyId: string, user: AuthUser, id: string) { return this.move(companyId, user, id, ['sent'], 'rejected', 'reject'); }
  cancel(companyId: string, user: AuthUser, id: string) { return this.move(companyId, user, id, ['draft', 'sent', 'accepted'], 'cancelled', 'cancel'); }

  /** An accepted quotation becomes a draft sales order at exactly the quoted prices and discounts. */
  async convert(companyId: string, user: AuthUser, id: string) {
    const q = await this.get(companyId, id);
    if (q.status !== 'accepted') throw new ConflictException('Only an accepted quotation can be converted to an order');
    const order = await this.orders.create(companyId, user, {
      customerId: q.customer_id, warehouseId: q.warehouse_id, salespersonId: q.salesperson_id, notes: q.notes,
      lines: q.lines.map((l: { product_id: string | null; description: string; qty: string; uom_id: string | null; list_price: string; discount_pct: string }) => ({ productId: l.product_id, description: l.description, qty: String(Number(l.qty)), uomId: l.uom_id, unitPrice: String(Number(l.list_price)), discountPct: String(Number(l.discount_pct)) })),
    }, id);
    await this.pool.query(`UPDATE sales_quotes SET status = 'converted', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ entity: SQ_ENTITY, entityId: id, action: 'convert', after: { orderId: order.id, orderNumber: order.number }, companyId, actor: this.who(user) });
    return order;
  }
}
