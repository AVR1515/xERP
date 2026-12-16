import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { AvailabilityService } from '../inv/availability.service';
import type { AuthUser } from '../iam/iam.service';
import { TermsService } from '../masterdata/terms.service';
import { type DiscountRule, gross, lineAmount, netPrice, pickDiscount, promiseDate } from './sales-rules';

export interface SalesLineIn { productId?: string | null; description?: string; qty: string; uomId?: string | null; unitPrice?: string; discountPct?: string; warehouseId?: string | null }
export interface PricedLine { productId: string | null; description: string; qty: string; uomId: string | null; listPrice: string; discountPct: string; discountRuleId: string | null; unitPrice: string; amount: string; gross: string; warehouseId: string | null; promisedDate: string | null; isGoods: boolean }
export interface RuleIn { name: string; percent: string; productId?: string | null; customerId?: string | null; minQty?: string; validFrom?: string | null; validTo?: string | null; active?: boolean }
export interface SettingsIn { maxDiscountPct?: string; quoteValidityDays?: number; defaultWarehouseId?: string | null; revenueAccountId?: string | null }
const today = () => new Date().toISOString().slice(0, 10);
const day = (v: Date | string | null) => (v === null ? null : typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));

@Injectable()
export class SalesPricingService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly terms: TermsService, private readonly avail: AvailabilityService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  // ---- settings ----------------------------------------------------------------------------
  async getSettings(companyId: string) {
    const r = (await this.q('SELECT max_discount_pct, quote_validity_days, default_warehouse_id, revenue_account_id FROM sales_settings WHERE company_id = $1', [companyId]))[0];
    return { maxDiscountPct: r ? new Decimal(r.max_discount_pct).toFixed() : '100', quoteValidityDays: (r?.quote_validity_days ?? 30) as number, defaultWarehouseId: (r?.default_warehouse_id ?? null) as string | null, revenueAccountId: (r?.revenue_account_id ?? null) as string | null };
  }
  async setSettings(companyId: string, user: AuthUser, i: SettingsIn) {
    const cur = await this.getSettings(companyId);
    const next = { maxDiscountPct: i.maxDiscountPct ?? cur.maxDiscountPct, quoteValidityDays: i.quoteValidityDays ?? cur.quoteValidityDays, defaultWarehouseId: i.defaultWarehouseId === undefined ? cur.defaultWarehouseId : i.defaultWarehouseId, revenueAccountId: i.revenueAccountId === undefined ? cur.revenueAccountId : i.revenueAccountId };
    if (next.revenueAccountId && !(await this.q(`SELECT 1 FROM gl_accounts WHERE id = $1 AND company_id = $2 AND type = 'revenue' AND deleted_at IS NULL`, [next.revenueAccountId, companyId])).length) throw new BadRequestException('The revenue account must be an existing revenue account');
    if (next.defaultWarehouseId && !(await this.q('SELECT 1 FROM inv_warehouses WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [next.defaultWarehouseId, companyId])).length) throw new BadRequestException('Unknown warehouse');
    await this.pool.query(`INSERT INTO sales_settings (company_id, max_discount_pct, quote_validity_days, default_warehouse_id, revenue_account_id) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (company_id) DO UPDATE SET max_discount_pct = $2, quote_validity_days = $3, default_warehouse_id = $4, revenue_account_id = $5, updated_at = now()`, [companyId, next.maxDiscountPct, next.quoteValidityDays, next.defaultWarehouseId, next.revenueAccountId]);
    await this.audit.record({ entity: 'sales_settings', entityId: companyId, action: 'update', before: cur, after: next, companyId, actor: { id: user.id, email: user.email } });
    return this.getSettings(companyId);
  }

  // ---- discount rules ----------------------------------------------------------------------
  async listRules(companyId: string) {
    return this.q(`SELECT r.id, r.name, r.percent, r.product_id, p.sku, r.customer_id, c.legal_name AS customer_name, r.min_qty, r.valid_from, r.valid_to, r.active FROM sales_discount_rules r LEFT JOIN md_products p ON p.id = r.product_id LEFT JOIN md_parties c ON c.id = r.customer_id WHERE r.company_id = $1 ORDER BY r.active DESC, r.name`, [companyId]);
  }
  private async checkRule(companyId: string, i: RuleIn) {
    if (i.productId && !(await this.q('SELECT 1 FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.productId, companyId])).length) throw new BadRequestException('Unknown product');
    if (i.customerId && !(await this.q('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND is_customer', [i.customerId, companyId])).length) throw new BadRequestException('Unknown customer');
    if (i.validFrom && i.validTo && i.validFrom > i.validTo) throw new BadRequestException('The validity period ends before it starts');
  }
  async createRule(companyId: string, user: AuthUser, i: RuleIn) {
    await this.checkRule(companyId, i);
    const id = uuidv7();
    await this.pool.query('INSERT INTO sales_discount_rules (id, company_id, name, percent, product_id, customer_id, min_qty, valid_from, valid_to, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, companyId, i.name, i.percent, i.productId ?? null, i.customerId ?? null, i.minQty ?? '0', i.validFrom ?? null, i.validTo ?? null, i.active ?? true]);
    await this.audit.record({ entity: 'sales_discount_rule', entityId: id, action: 'create', after: i, companyId, actor: { id: user.id, email: user.email } });
    return (await this.listRules(companyId)).find((r) => r.id === id);
  }
  async updateRule(companyId: string, user: AuthUser, id: string, i: Partial<RuleIn>) {
    const cur = (await this.q('SELECT * FROM sales_discount_rules WHERE id = $1 AND company_id = $2', [id, companyId]))[0];
    if (!cur) throw new NotFoundException('Discount rule not found');
    const n = { name: i.name ?? cur.name, percent: i.percent ?? String(cur.percent), productId: i.productId === undefined ? cur.product_id : i.productId, customerId: i.customerId === undefined ? cur.customer_id : i.customerId, minQty: i.minQty ?? String(cur.min_qty), validFrom: i.validFrom === undefined ? day(cur.valid_from) : i.validFrom, validTo: i.validTo === undefined ? day(cur.valid_to) : i.validTo, active: i.active ?? cur.active };
    await this.checkRule(companyId, n);
    await this.pool.query('UPDATE sales_discount_rules SET name = $2, percent = $3, product_id = $4, customer_id = $5, min_qty = $6, valid_from = $7, valid_to = $8, active = $9 WHERE id = $1', [id, n.name, n.percent, n.productId, n.customerId, n.minQty, n.validFrom, n.validTo, n.active]);
    await this.audit.record({ entity: 'sales_discount_rule', entityId: id, action: 'update', after: n, companyId, actor: { id: user.id, email: user.email } });
    return (await this.listRules(companyId)).find((r) => r.id === id);
  }
  private async activeRules(companyId: string): Promise<DiscountRule[]> {
    return (await this.q('SELECT id, percent, product_id, customer_id, min_qty, valid_from, valid_to, active FROM sales_discount_rules WHERE company_id = $1 AND active', [companyId]))
      .map((r) => ({ id: r.id, percent: String(r.percent), productId: r.product_id, customerId: r.customer_id, minQty: String(r.min_qty), validFrom: day(r.valid_from), validTo: day(r.valid_to), active: r.active }));
  }

  // ---- availability / promised date ----------------------------------------------------------
  /** Stock available to promise now (on hand − reserved) and the open supply still to arrive, in the product's base unit. */
  async promise(companyId: string, i: { productId: string; qty: string; warehouseId?: string | null }) {
    const p = (await this.q('SELECT id, sku, name, type, base_uom_id FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.productId, companyId]))[0];
    if (!p) throw new NotFoundException('Product not found');
    if (p.type !== 'goods') return { productId: p.id, sku: p.sku, qty: i.qty, available: null, incoming: [], promisedDate: today(), fromStock: true, shortfall: '0' };
    const rows = await this.avail.availability(companyId, { productId: i.productId, warehouseId: i.warehouseId ?? undefined });
    const available = rows.reduce((a, r) => a.plus(r.available), new Decimal(0)).toFixed();
    const params: unknown[] = [companyId, i.productId]; let w = '';
    if (i.warehouseId) { params.push(i.warehouseId); w = ' AND (o.warehouse_id IS NULL OR o.warehouse_id = $3)'; }
    const incoming = (await this.q(`SELECT o.number AS po_number, COALESCE(l.needed_by, o.expected_date, o.order_date) AS date, (l.qty - l.received_qty) AS qty
      FROM proc_po_lines l JOIN proc_purchase_orders o ON o.id = l.po_id WHERE l.company_id = $1 AND l.product_id = $2 AND o.deleted_at IS NULL AND o.status IN ('approved', 'partially_received') AND l.qty > l.received_qty AND (l.uom_id IS NULL OR l.uom_id = '${p.base_uom_id}')${w} ORDER BY 2`, params))
      .map((r) => ({ po_number: r.po_number as string, date: day(r.date) as string, qty: String(r.qty) }));
    const res = promiseDate(available, incoming, i.qty, today());
    return { productId: p.id, sku: p.sku, qty: i.qty, available, incoming, promisedDate: res.date, fromStock: res.fromStock, shortfall: res.shortfall };
  }

  // ---- line pricing --------------------------------------------------------------------------
  /** Prices every line from the customer's price list (or a manual price), applies the best discount rule (or a manual %), enforces the discount cap and, for orders, promises a date. */
  async priceLines(companyId: string, user: AuthUser, customerId: string, date: string, lines: SalesLineIn[], o: { warehouseId?: string | null; promise?: boolean } = {}) {
    if (!lines.length) throw new BadRequestException('Add at least one line');
    const settings = await this.getSettings(companyId);
    const rules = await this.activeRules(companyId);
    const canOverride = user.permissions.has('sales.discounts.override');
    const out: PricedLine[] = [];
    for (const l of lines) {
      let description = l.description?.trim() ?? ''; let uomId = l.uomId ?? null; let isGoods = false;
      if (l.productId) {
        const p = (await this.q('SELECT name, base_uom_id, type, is_sellable, status FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [l.productId, companyId]))[0];
        if (!p) throw new BadRequestException('Unknown product');
        if (!p.is_sellable || p.status !== 'active') throw new BadRequestException(`${p.name} is not available for sale`);
        description = description || p.name; uomId = uomId ?? p.base_uom_id; isGoods = p.type === 'goods';
      }
      if (!description) throw new BadRequestException('Each line needs a product or a description');
      let list = l.unitPrice;
      if (list === undefined) {
        if (!l.productId) throw new BadRequestException(`Enter a price for "${description}"`);
        try { list = (await this.terms.resolvePrice(companyId, { productId: l.productId, uomId: uomId ?? undefined, qty: l.qty, date, partyId: customerId, kind: 'sales' })).price; }
        catch (e) { if (e instanceof NotFoundException) throw new BadRequestException(`No sales price for "${description}"; enter one manually`); throw e; }
      }
      let pct = l.discountPct; let ruleId: string | null = null;
      if (pct === undefined) { const d = pickDiscount(rules, { productId: l.productId ?? null, customerId, qty: l.qty, date }); pct = d?.percent ?? '0'; ruleId = d?.ruleId ?? null; }
      if (new Decimal(pct).gt(settings.maxDiscountPct) && !canOverride) throw new ForbiddenException(`A ${new Decimal(pct).toFixed()}% discount is above the ${settings.maxDiscountPct}% limit; it needs the discount override permission`);
      const unit = netPrice(list, pct);
      let promised: string | null = null; const warehouseId = l.warehouseId ?? o.warehouseId ?? settings.defaultWarehouseId;
      if (o.promise && isGoods && l.productId) promised = (await this.promise(companyId, { productId: l.productId, qty: l.qty, warehouseId })).promisedDate;
      out.push({ productId: l.productId ?? null, description, qty: l.qty, uomId, listPrice: new Decimal(list).toFixed(), discountPct: new Decimal(pct).toFixed(), discountRuleId: ruleId, unitPrice: unit, amount: lineAmount(l.qty, unit), gross: gross(l.qty, list), warehouseId: isGoods ? warehouseId : null, promisedDate: promised, isGoods });
    }
    const subtotal = out.reduce((a, l) => a.plus(l.gross), new Decimal(0));
    const total = out.reduce((a, l) => a.plus(l.amount), new Decimal(0));
    return { lines: out, subtotal: subtotal.toFixed(2), total: total.toFixed(2), discountTotal: subtotal.minus(total).toFixed(2) };
  }

  /** Customer must exist, be flagged as a customer and be active. */
  async customer(companyId: string, id: string) {
    const c = (await this.q('SELECT id, legal_name, is_customer, status FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]))[0];
    if (!c) throw new BadRequestException('Unknown customer');
    if (!c.is_customer) throw new BadRequestException('The party is not flagged as a customer');
    return c as { id: string; legal_name: string };
  }
}
