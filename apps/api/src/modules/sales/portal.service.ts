import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { TermsService } from '../masterdata/terms.service';
import { SalesOrdersService } from './orders.service';
import { SalesPricingService } from './pricing.service';

export interface PortalOrderInput { externalRef?: string | null; customerPo?: string | null; notes?: string | null; lines: { productId: string; qty: string }[] }
const CANCELLABLE = ['draft', 'rejected', 'pending_approval', 'approved'];

/** Customer self-service ordering. A portal user is an ordinary user linked to one customer; every query is pinned to that customer and prices come only from the company's price lists and discount rules. */
@Injectable()
export class SalesPortalService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly orders: SalesOrdersService, private readonly pricing: SalesPricingService, private readonly terms: TermsService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }

  // ---- administration (sales staff) ---------------------------------------------------------
  listUsers(companyId: string) {
    return this.q(`SELECT pu.user_id, u.email, u.full_name, pu.customer_id, p.legal_name AS customer_name, pu.created_at FROM sales_portal_users pu JOIN iam_users u ON u.id = pu.user_id JOIN md_parties p ON p.id = pu.customer_id WHERE pu.company_id = $1 ORDER BY p.legal_name, u.email`, [companyId]);
  }
  async link(companyId: string, actor: AuthUser, userId: string, customerId: string) {
    if (!(await this.q('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND is_customer', [customerId, companyId])).length) throw new BadRequestException('The party must be a customer of this company');
    if (!(await this.q('SELECT 1 FROM iam_users WHERE id = $1 AND deleted_at IS NULL', [userId])).length) throw new BadRequestException('Unknown user');
    await this.pool.query('INSERT INTO sales_portal_users (company_id, user_id, customer_id, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT (company_id, user_id) DO UPDATE SET customer_id = EXCLUDED.customer_id', [companyId, userId, customerId, actor.id]);
    await this.audit.record({ entity: 'sales_portal_user', entityId: userId, action: 'link', after: { customerId }, companyId, actor: this.who(actor) });
    return this.listUsers(companyId);
  }
  async unlink(companyId: string, actor: AuthUser, userId: string) {
    const r = await this.pool.query('DELETE FROM sales_portal_users WHERE company_id = $1 AND user_id = $2', [companyId, userId]);
    if (!r.rowCount) throw new NotFoundException('That user is not linked to a customer');
    await this.audit.record({ entity: 'sales_portal_user', entityId: userId, action: 'unlink', after: {}, companyId, actor: this.who(actor) });
    return this.listUsers(companyId);
  }

  // ---- customer side ----------------------------------------------------------------------
  private async customerOf(companyId: string, user: AuthUser) {
    const v = (await this.q('SELECT pu.customer_id, p.legal_name FROM sales_portal_users pu JOIN md_parties p ON p.id = pu.customer_id WHERE pu.company_id = $1 AND pu.user_id = $2', [companyId, user.id]))[0];
    if (!v) throw new ForbiddenException('This account is not linked to a customer');
    return { customerId: v.customer_id as string, name: v.legal_name as string };
  }
  async me(companyId: string, user: AuthUser) { const c = await this.customerOf(companyId, user); return { customerId: c.customerId, name: c.name, email: user.email }; }

  /** Sellable products with this customer's own price (price lists) and a coarse availability flag; exact stock levels are never shown. */
  async catalog(companyId: string, user: AuthUser) {
    const { customerId } = await this.customerOf(companyId, user);
    const rows = await this.q(`SELECT p.id, p.sku, p.name, p.type FROM md_products p WHERE p.company_id = $1 AND p.deleted_at IS NULL AND p.status = 'active' AND p.is_sellable ORDER BY p.sku LIMIT 300`, [companyId]);
    const out = [];
    for (const p of rows) {
      let price: string;
      try { price = String((await this.terms.resolvePrice(companyId, { productId: p.id, qty: '1', partyId: customerId, kind: 'sales' })).price); } catch { continue; }
      let availability: 'in_stock' | 'backorder' | 'service' = 'service';
      if (p.type === 'goods') { const a = await this.pricing.promise(companyId, { productId: p.id, qty: '1' }); availability = a.shortfall && Number(a.shortfall) > 0 ? 'backorder' : 'in_stock'; }
      out.push({ id: p.id, sku: p.sku, name: p.name, price, availability });
    }
    return out;
  }

  async list(companyId: string, user: AuthUser) {
    const { customerId } = await this.customerOf(companyId, user);
    return this.q(`SELECT o.id, o.number, o.status, o.order_date, o.promised_date, o.customer_po, o.external_ref, o.source, o.total, o.currency FROM sales_orders o WHERE o.company_id = $1 AND o.customer_id = $2 AND o.deleted_at IS NULL ORDER BY o.order_date DESC, o.created_at DESC LIMIT 200`, [companyId, customerId]);
  }
  /** The order with its shipments (carrier and tracking) and invoices; 404 for any order of another customer. */
  async get(companyId: string, user: AuthUser, id: string) {
    const { customerId } = await this.customerOf(companyId, user);
    const own = await this.q('SELECT 1 FROM sales_orders WHERE id = $1 AND company_id = $2 AND customer_id = $3 AND deleted_at IS NULL', [id, companyId, customerId]);
    if (!own.length) throw new NotFoundException('Order not found');
    const o = await this.orders.get(companyId, id);
    const lines = o.lines.map((l: Record<string, unknown>) => ({ id: l.id, line_no: l.line_no, sku: l.sku, description: l.description, qty: l.qty, uom: l.uom, unit_price: l.unit_price, discount_pct: l.discount_pct, amount: l.amount, delivered_qty: l.delivered_qty, promised_date: l.promised_date }));
    const deliveries = await this.q('SELECT d.number, d.delivery_date, d.carrier, d.tracking_no FROM sales_deliveries d WHERE d.order_id = $1 ORDER BY d.delivery_date, d.number', [id]);
    const invoices = await this.q(`SELECT d.number, d.kind, d.doc_date, d.due_date, d.total, d.status FROM sales_order_invoices oi JOIN ar_documents d ON d.id = oi.document_id WHERE oi.order_id = $1 AND d.status = 'posted' AND d.deleted_at IS NULL ORDER BY d.doc_date, d.number`, [id]);
    return { id: o.id, number: o.number, status: o.status, order_date: o.order_date, promised_date: o.promised_date, customer_po: o.customer_po, subtotal: o.subtotal, discount_total: o.discount_total, total: o.total, currency: o.currency, notes: o.notes, lines, deliveries, invoices };
  }

  /**
   * Places an order. Prices and discounts are the company's (the customer sends only products and quantities). `externalRef` makes the call idempotent for API integrations:
   * sending it again returns the order already created. The order is submitted straight away (credit check, approval policy, stock reservation); if that step refuses, the order stays a draft and says why.
   */
  async create(companyId: string, user: AuthUser, i: PortalOrderInput) {
    const { customerId } = await this.customerOf(companyId, user);
    if (i.externalRef) {
      const ex = (await this.q('SELECT id FROM sales_orders WHERE company_id = $1 AND customer_id = $2 AND external_ref = $3 AND deleted_at IS NULL', [companyId, customerId, i.externalRef]))[0];
      if (ex) return { ...(await this.get(companyId, user, ex.id)), duplicate: true };
    }
    if (new Set(i.lines.map((l) => l.productId)).size !== i.lines.length) throw new BadRequestException('Each product can appear once; add up the quantities');
    let id: string;
    const warehouseId = (await this.pricing.getSettings(companyId)).defaultWarehouseId;
    try {
      const o = await this.orders.create(companyId, user, { customerId, warehouseId, customerPo: i.customerPo ?? i.externalRef ?? null, notes: i.notes ?? null, salespersonId: null, lines: i.lines.map((l) => ({ productId: l.productId, qty: l.qty })) });
      id = o.id;
      await this.pool.query(`UPDATE sales_orders SET source = 'portal', portal_user_id = $2, external_ref = $3, salesperson_id = NULL WHERE id = $1`, [id, user.id, i.externalRef ?? null]);
    } catch (e) {
      if ((e as { code?: string }).code === '23505' && i.externalRef) { const ex = (await this.q('SELECT id FROM sales_orders WHERE company_id = $1 AND customer_id = $2 AND external_ref = $3', [companyId, customerId, i.externalRef]))[0]; if (ex) return { ...(await this.get(companyId, user, ex.id)), duplicate: true }; }
      throw e;
    }
    await this.audit.record({ entity: 'sales_order', entityId: id, action: 'portal_order', after: { customerId, externalRef: i.externalRef ?? null }, companyId, actor: this.who(user) });
    let submitError: string | null = null;
    try { await this.orders.submit(companyId, user, id); }
    catch (e) { if (!(e instanceof ConflictException || e instanceof BadRequestException)) throw e; submitError = e.message; }
    return { ...(await this.get(companyId, user, id)), duplicate: false, submitError };
  }

  /** Re-submits a draft the customer could not place at first (e.g. after paying down the balance that blocked credit). */
  async submit(companyId: string, user: AuthUser, id: string) {
    await this.get(companyId, user, id);
    await this.orders.submit(companyId, user, id);
    return this.get(companyId, user, id);
  }
  async cancel(companyId: string, user: AuthUser, id: string, reason?: string) {
    const o = await this.get(companyId, user, id);
    if (!CANCELLABLE.includes(o.status) || o.deliveries.length) throw new ConflictException('This order can no longer be cancelled; contact us');
    await this.orders.cancel(companyId, user, id, reason ?? 'Cancelled by the customer');
    return this.get(companyId, user, id);
  }
}
