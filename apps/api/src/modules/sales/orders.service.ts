import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { CreditService } from '../ar/credit.service';
import { AuditService } from '../audit/audit.service';
import { AvailabilityService } from '../inv/availability.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { ApprovalsService, type Decision } from '../workflow/approvals.service';
import { type SalesLineIn, SalesPricingService } from './pricing.service';
import { invoicingStatus } from './sales-rules';

export const SO_ENTITY = 'sales_order';
export interface OrderInput { customerId: string; orderDate?: string; customerPo?: string | null; warehouseId?: string | null; salespersonId?: string | null; notes?: string | null; lines: SalesLineIn[] }
const EDITABLE = ['draft', 'rejected'];
const CANCELLABLE = ['draft', 'rejected', 'pending_approval', 'approved'];
const today = () => new Date().toISOString().slice(0, 10);
const COLS = `o.id, o.number, o.status, o.customer_id, c.legal_name AS customer_name, o.quote_id, q.number AS quote_number, o.order_date, o.promised_date, o.customer_po, o.currency, o.warehouse_id, w.code AS warehouse_code, o.salesperson_id, u.email AS salesperson_email, o.notes, o.subtotal, o.discount_total, o.total, o.approval_id, o.version`;
const FROM = `FROM sales_orders o JOIN md_parties c ON c.id = o.customer_id LEFT JOIN sales_quotes q ON q.id = o.quote_id LEFT JOIN inv_warehouses w ON w.id = o.warehouse_id LEFT JOIN iam_users u ON u.id = o.salesperson_id`;

@Injectable()
export class SalesOrdersService implements OnModuleInit {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly approvals: ApprovalsService,
    private readonly pricing: SalesPricingService, private readonly credit: CreditService, private readonly avail: AvailabilityService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }
  onModuleInit() { this.approvals.onDecision((d) => this.onDecision(d)); }

  private async nextNumber(companyId: string, date: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'SALES_ORDER', date, c); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'SALES_ORDER', format: 'SO-{YYYY}-{N:5}', reset: 'yearly', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'SALES_ORDER', date, c);
    }
  }

  private async onDecision(d: Decision) {
    if (d.entityType !== SO_ENTITY) return;
    const to = d.status === 'approved' ? 'approved' : d.status === 'rejected' ? 'rejected' : null;
    if (!to) return;
    const r = await this.pool.query(`UPDATE sales_orders SET status = $3, approved_at = CASE WHEN $3 = 'approved' THEN now() ELSE NULL END, version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND status = 'pending_approval'`, [d.entityId, d.companyId, to]);
    if (r.rowCount) {
      await this.audit.record({ entity: SO_ENTITY, entityId: d.entityId, action: `approval_${to}`, after: { requestId: d.requestId }, companyId: d.companyId, actor: d.decidedBy ? { id: d.decidedBy, email: '' } : null });
      if (to === 'approved') await this.reserve(d.companyId, d.decidedBy ?? null, d.entityId).catch(() => undefined);
    }
  }

  async list(companyId: string, f: { status?: string; customerId?: string; q?: string }) {
    const where = ['o.company_id = $1', 'o.deleted_at IS NULL']; const p: unknown[] = [companyId];
    if (f.status) { p.push(f.status); where.push(`o.status = $${p.length}`); }
    if (f.customerId) { p.push(f.customerId); where.push(`o.customer_id = $${p.length}`); }
    if (f.q) { p.push(`%${f.q.replace(/[%_\\]/g, '\\$&')}%`); where.push(`(o.number ILIKE $${p.length} OR c.legal_name ILIKE $${p.length} OR o.customer_po ILIKE $${p.length})`); }
    return this.q(`SELECT ${COLS}, (SELECT count(*)::int FROM sales_order_lines l WHERE l.order_id = o.id) AS line_count ${FROM} WHERE ${where.join(' AND ')} ORDER BY o.order_date DESC, o.created_at DESC LIMIT 500`, p);
  }
  async get(companyId: string, id: string, db: Pick<Pool, 'query'> = this.pool) {
    const h = (await db.query(`SELECT ${COLS} ${FROM} WHERE o.id = $1 AND o.company_id = $2 AND o.deleted_at IS NULL`, [id, companyId])).rows[0];
    if (!h) throw new NotFoundException('Sales order not found');
    const lines = (await db.query(`SELECT l.id, l.line_no, l.product_id, p.sku, l.description, l.qty, l.uom_id, um.code AS uom, l.list_price, l.discount_pct, l.unit_price, l.amount, l.warehouse_id, l.promised_date, l.reservation_id, l.reserved_qty, l.delivered_qty, COALESCE((SELECT sum(CASE WHEN i.kind = 'credit_note' THEN -il.qty ELSE il.qty END) FROM sales_order_invoice_lines il JOIN sales_order_invoices i ON i.id = il.link_id JOIN ar_documents d ON d.id = i.document_id WHERE il.order_line_id = l.id AND d.status <> 'void' AND d.deleted_at IS NULL), 0) AS invoiced_qty, (l.qty - l.delivered_qty) AS open_qty
      FROM sales_order_lines l LEFT JOIN md_products p ON p.id = l.product_id LEFT JOIN md_uoms um ON um.id = l.uom_id WHERE l.order_id = $1 ORDER BY l.line_no`, [id])).rows;
    return { ...h, lines, invoicing_status: invoicingStatus((lines as { qty: string; invoiced_qty: string }[]).map((l) => ({ qty: String(l.qty), invoicedQty: String(l.invoiced_qty) }))) };
  }

  private async writeLines(c: PoolClient, companyId: string, user: AuthUser, id: string, customerId: string, date: string, warehouseId: string | null, lines: SalesLineIn[]) {
    const priced = await this.pricing.priceLines(companyId, user, customerId, date, lines, { warehouseId, promise: true });
    await c.query('DELETE FROM sales_order_lines WHERE order_id = $1', [id]);
    let n = 0;
    for (const l of priced.lines) {
      await c.query(`INSERT INTO sales_order_lines (id, order_id, company_id, line_no, product_id, description, qty, uom_id, list_price, discount_pct, discount_rule_id, unit_price, amount, warehouse_id, promised_date) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [uuidv7(), id, companyId, ++n, l.productId, l.description, l.qty, l.uomId, l.listPrice, l.discountPct, l.discountRuleId, l.unitPrice, l.amount, l.warehouseId, l.promisedDate]);
    }
    const dates = priced.lines.map((l) => l.promisedDate).filter((d): d is string => !!d).sort();
    const unknown = priced.lines.some((l) => l.isGoods && !l.promisedDate);
    await c.query('UPDATE sales_orders SET subtotal = $2, discount_total = $3, total = $4, promised_date = $5 WHERE id = $1', [id, priced.subtotal, priced.discountTotal, priced.total, unknown ? null : dates[dates.length - 1] ?? null]);
  }

  async create(companyId: string, user: AuthUser, i: OrderInput, quoteId?: string) {
    await this.pricing.customer(companyId, i.customerId);
    const date = i.orderDate ?? today();
    if (i.warehouseId && !(await this.q('SELECT 1 FROM inv_warehouses WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.warehouseId, companyId])).length) throw new BadRequestException('Unknown warehouse');
    const currency = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0]?.base_currency as string;
    const id = uuidv7();
    await this.tx(async (c) => {
      const number = await this.nextNumber(companyId, date, c);
      await c.query('INSERT INTO sales_orders (id, company_id, number, customer_id, quote_id, order_date, customer_po, currency, warehouse_id, salesperson_id, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
        [id, companyId, number, i.customerId, quoteId ?? null, date, i.customerPo ?? null, currency, i.warehouseId ?? null, i.salespersonId ?? user.id, i.notes ?? null, user.id]);
      await this.writeLines(c, companyId, user, id, i.customerId, date, i.warehouseId ?? null, i.lines);
      await this.audit.record({ entity: SO_ENTITY, entityId: id, action: 'create', after: { number, customerId: i.customerId, quoteId: quoteId ?? null }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }

  private async lock(c: PoolClient, companyId: string, id: string) {
    const h = (await c.query('SELECT id, number, status, version, approval_id, customer_id, order_date, warehouse_id FROM sales_orders WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [id, companyId])).rows[0];
    if (!h) throw new NotFoundException('Sales order not found');
    return h as { id: string; number: string; status: string; version: number; approval_id: string | null; customer_id: string; order_date: Date | string; warehouse_id: string | null };
  }

  async update(companyId: string, user: AuthUser, id: string, i: Partial<Omit<OrderInput, 'customerId'>> & { version: number }) {
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (!EDITABLE.includes(h.status)) throw new ConflictException(`A ${h.status.replace('_', ' ')} order cannot be edited`);
      if (h.version !== i.version) throw new ConflictException('The order was changed by someone else');
      const sets = ['version = version + 1', 'updated_at = now()', "status = 'draft'", 'approval_id = NULL']; const p: unknown[] = [id];
      const set = (col: string, v: unknown) => { p.push(v); sets.push(`${col} = $${p.length}`); };
      if (i.orderDate !== undefined) set('order_date', i.orderDate);
      if (i.customerPo !== undefined) set('customer_po', i.customerPo);
      if (i.warehouseId !== undefined) set('warehouse_id', i.warehouseId);
      if (i.salespersonId !== undefined && i.salespersonId) set('salesperson_id', i.salespersonId);
      if (i.notes !== undefined) set('notes', i.notes);
      await c.query(`UPDATE sales_orders SET ${sets.join(', ')} WHERE id = $1`, p);
      if (i.lines) {
        const date = i.orderDate ?? (typeof h.order_date === 'string' ? h.order_date : h.order_date.toISOString()).slice(0, 10);
        await this.writeLines(c, companyId, user, id, h.customer_id, date, i.warehouseId === undefined ? h.warehouse_id : i.warehouseId, i.lines);
      }
      await this.audit.record({ entity: SO_ENTITY, entityId: id, action: 'update', after: { number: h.number }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }

  /** Credit check, then approval (when a policy applies) or straight to approved, which reserves stock. */
  async submit(companyId: string, user: AuthUser, id: string) {
    const o = await this.get(companyId, id);
    if (!EDITABLE.includes(o.status)) throw new ConflictException(`A ${o.status.replace('_', ' ')} order cannot be submitted`);
    if (!o.lines.length) throw new BadRequestException('Add at least one line');
    const amount = String(o.total);
    const chk = await this.credit.check(companyId, o.customer_id, amount);
    if (!chk.allowed && !user.permissions.has('sales.credit.override')) throw new ConflictException(chk.reason ?? 'Credit check failed');
    const policy = (await this.q(`SELECT 1 FROM wf_policies WHERE company_id = $1 AND entity_type = $2 AND active AND ($3::numeric >= COALESCE(min_amount, $3::numeric)) AND ($3::numeric <= COALESCE(max_amount, $3::numeric)) LIMIT 1`, [companyId, SO_ENTITY, amount]))[0];
    if (!policy) {
      await this.pool.query(`UPDATE sales_orders SET status = 'approved', approved_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: SO_ENTITY, entityId: id, action: 'submit', after: { approval: 'not required', creditCheck: chk.reason ?? 'ok' }, companyId, actor: this.who(user) });
      await this.reserve(companyId, user.id, id);
      return this.get(companyId, id);
    }
    await this.pool.query(`UPDATE sales_orders SET status = 'pending_approval', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    try {
      const req = await this.approvals.submit(companyId, user, { entityType: SO_ENTITY, entityId: id, amount, summary: `Sales order ${o.number} · ${o.customer_name}` });
      await this.pool.query('UPDATE sales_orders SET approval_id = $2 WHERE id = $1', [id, req.id]);
    } catch (e) {
      await this.pool.query('UPDATE sales_orders SET status = $2, version = version + 1 WHERE id = $1', [id, o.status]);
      throw e;
    }
    await this.audit.record({ entity: SO_ENTITY, entityId: id, action: 'submit', after: { approval: 'requested' }, companyId, actor: this.who(user) });
    return this.get(companyId, id);
  }

  /** Reserves what is on hand for each goods line (never more than available); the rest stays a backorder with its promised date. */
  async reserve(companyId: string, userId: string | null, id: string) {
    const o = await this.get(companyId, id);
    const actor = userId ?? (await this.q('SELECT created_by FROM sales_orders WHERE id = $1', [id]))[0]?.created_by ?? null;
    if (!['approved', 'partially_delivered'].includes(o.status)) return o;
    for (const l of o.lines as { id: string; product_id: string | null; qty: string; delivered_qty: string; reserved_qty: string; uom_id: string | null; warehouse_id: string | null }[]) {
      if (!l.product_id || !l.warehouse_id || Number(l.reserved_qty) > 0) continue;
      const need = new Decimal(l.qty).minus(l.delivered_qty);
      const p = (await this.q('SELECT type, base_uom_id FROM md_products WHERE id = $1', [l.product_id]))[0];
      if (p?.type !== 'goods' || need.lte(0)) continue;
      const have = (await this.avail.availability(companyId, { productId: l.product_id, warehouseId: l.warehouse_id })).reduce((a, r) => a.plus(r.available), new Decimal(0));
      const qty = Decimal.min(need, have);
      if (qty.lte(0)) continue;
      try {
        const r = await this.avail.reserve(companyId, { id: actor } as AuthUser, { productId: l.product_id, warehouseId: l.warehouse_id, qty: qty.toFixed(), uomId: l.uom_id ?? p.base_uom_id, sourceType: 'sales_order', sourceId: id, reference: o.number });
        await this.pool.query('UPDATE sales_order_lines SET reservation_id = $2, reserved_qty = $3 WHERE id = $1', [l.id, r.id, qty.toFixed()]);
      } catch (e) { if (!(e instanceof ConflictException || e instanceof BadRequestException)) throw e; }
    }
    return this.get(companyId, id);
  }

  async cancel(companyId: string, user: AuthUser, id: string, reason?: string) {
    let approvalId: string | null = null;
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (!CANCELLABLE.includes(h.status)) throw new ConflictException(`A ${h.status.replace('_', ' ')} order cannot be cancelled`);
      if ((await c.query('SELECT 1 FROM sales_order_lines WHERE order_id = $1 AND (delivered_qty > 0 OR invoiced_qty > 0) LIMIT 1', [id])).rowCount) throw new ConflictException('Part of this order has already been delivered or invoiced');
      if (h.status === 'pending_approval') approvalId = h.approval_id;
      await c.query(`UPDATE sales_orders SET status = 'cancelled', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: SO_ENTITY, entityId: id, action: 'cancel', after: { reason: reason ?? null }, companyId, actor: this.who(user) }, c);
    });
    for (const r of await this.q('SELECT reservation_id FROM sales_order_lines WHERE order_id = $1 AND reservation_id IS NOT NULL', [id])) await this.avail.release(companyId, r.reservation_id).catch(() => undefined);
    await this.pool.query('UPDATE sales_order_lines SET reserved_qty = 0 WHERE order_id = $1', [id]);
    if (approvalId) await this.approvals.cancel(companyId, user, approvalId, reason).catch(() => undefined);
    return this.get(companyId, id);
  }

  /** Stops the order from being fulfilled further (customer will not take the rest); releases remaining reservations. */
  async close(companyId: string, user: AuthUser, id: string) {
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (!['approved', 'partially_delivered', 'delivered'].includes(h.status)) throw new ConflictException(`A ${h.status.replace('_', ' ')} order cannot be closed`);
      await c.query(`UPDATE sales_orders SET status = 'closed', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: SO_ENTITY, entityId: id, action: 'close', after: { number: h.number }, companyId, actor: this.who(user) }, c);
    });
    for (const r of await this.q('SELECT reservation_id FROM sales_order_lines WHERE order_id = $1 AND reservation_id IS NOT NULL', [id])) await this.avail.release(companyId, r.reservation_id).catch(() => undefined);
    await this.pool.query('UPDATE sales_order_lines SET reserved_qty = 0 WHERE order_id = $1', [id]);
    return this.get(companyId, id);
  }
}
