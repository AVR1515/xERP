import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { CatalogService } from './catalog.service';
import { pickPrice, termDates } from './terms-rules';

const dup = (e: unknown, msg: string) => { if ((e as { code?: string }).code === '23505') throw new ConflictException(msg); throw e; };
const INCOTERMS: [string, string][] = [['EXW', 'Ex Works'], ['FCA', 'Free Carrier'], ['CPT', 'Carriage Paid To'], ['CIP', 'Carriage and Insurance Paid To'], ['DAP', 'Delivered at Place'], ['DPU', 'Delivered at Place Unloaded'], ['DDP', 'Delivered Duty Paid'], ['FAS', 'Free Alongside Ship'], ['FOB', 'Free On Board'], ['CFR', 'Cost and Freight'], ['CIF', 'Cost, Insurance and Freight']];

@Injectable()
export class TermsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly catalog: CatalogService) {}

  // ---- payment terms / methods / delivery terms ---------------------------------
  listPaymentTerms(companyId: string) { return this.pool.query('SELECT id, code, name, due_days, end_of_month, discount_percent, discount_days, active FROM md_payment_terms WHERE company_id = $1 ORDER BY code', [companyId]).then((r) => r.rows); }
  async createPaymentTerms(companyId: string, i: { code: string; name: string; dueDays: number; endOfMonth?: boolean; discountPercent?: string; discountDays?: number }) {
    if (Number(i.discountPercent ?? 0) > 0 && (i.discountDays ?? 0) > i.dueDays) throw new BadRequestException('The discount window cannot be longer than the due days');
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO md_payment_terms (id, company_id, code, name, due_days, end_of_month, discount_percent, discount_days) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, i.code, i.name, i.dueDays, i.endOfMonth ?? false, i.discountPercent ?? '0', i.discountDays ?? 0]); }
    catch (e) { dup(e, 'Payment terms with that code already exist'); }
    await this.audit.record({ entity: 'payment_terms', entityId: id, action: 'create', after: i, companyId });
    return (await this.listPaymentTerms(companyId)).find((t) => t.id === id);
  }
  async paymentTermDates(companyId: string, id: string, docDate: string) {
    const t = (await this.pool.query('SELECT due_days, end_of_month, discount_percent, discount_days FROM md_payment_terms WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0];
    if (!t) throw new NotFoundException('Payment terms not found');
    return termDates(docDate, { dueDays: t.due_days, endOfMonth: t.end_of_month, discountPercent: t.discount_percent, discountDays: t.discount_days });
  }

  listPaymentMethods(companyId: string) { return this.pool.query('SELECT id, code, name, type, active FROM md_payment_methods WHERE company_id = $1 ORDER BY code', [companyId]).then((r) => r.rows); }
  async createPaymentMethod(companyId: string, i: { code: string; name: string; type: string }) {
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO md_payment_methods (id, company_id, code, name, type) VALUES ($1,$2,$3,$4,$5)', [id, companyId, i.code, i.name, i.type]); }
    catch (e) { dup(e, 'A payment method with that code already exists'); }
    await this.audit.record({ entity: 'payment_method', entityId: id, action: 'create', after: i, companyId });
    return { id, ...i, active: true };
  }

  listDeliveryTerms(companyId: string) { return this.pool.query('SELECT id, code, name, description FROM md_delivery_terms WHERE company_id = $1 ORDER BY code', [companyId]).then((r) => r.rows); }
  async createDeliveryTerms(companyId: string, i: { code: string; name: string; description?: string | null }) {
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO md_delivery_terms (id, company_id, code, name, description) VALUES ($1,$2,$3,$4,$5)', [id, companyId, i.code, i.name, i.description ?? null]); }
    catch (e) { dup(e, 'Delivery terms with that code already exist'); }
    await this.audit.record({ entity: 'delivery_terms', entityId: id, action: 'create', after: i, companyId });
    return { id, ...i };
  }
  async seedIncoterms(companyId: string) {
    let added = 0;
    for (const [code, name] of INCOTERMS) added += (await this.pool.query('INSERT INTO md_delivery_terms (id, company_id, code, name, description) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [uuidv7(), companyId, code, name, 'Incoterms® 2020'])).rowCount ?? 0;
    return { added };
  }

  // ---- price lists --------------------------------------------------------------
  listPriceLists(companyId: string, kind?: string) { return this.pool.query('SELECT id, code, name, kind, currency, valid_from, valid_to, is_default, active, version FROM md_price_lists WHERE company_id = $1 AND ($2::text IS NULL OR kind = $2) ORDER BY code', [companyId, kind ?? null]).then((r) => r.rows); }

  async createPriceList(companyId: string, i: { code: string; name: string; kind: 'sales' | 'purchase'; currency?: string; validFrom?: string | null; validTo?: string | null; isDefault?: boolean }) {
    if (i.validFrom && i.validTo && i.validFrom > i.validTo) throw new BadRequestException('validFrom must be on or before validTo');
    const id = uuidv7();
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      if (i.isDefault) await c.query('UPDATE md_price_lists SET is_default = false WHERE company_id = $1 AND kind = $2', [companyId, i.kind]);
      await c.query('INSERT INTO md_price_lists (id, company_id, code, name, kind, currency, valid_from, valid_to, is_default) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, i.code, i.name, i.kind, i.currency ?? 'USD', i.validFrom ?? null, i.validTo ?? null, !!i.isDefault]);
      await this.audit.record({ entity: 'price_list', entityId: id, action: 'create', after: i, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); dup(e, 'A price list with that code already exists'); } finally { c.release(); }
    return (await this.listPriceLists(companyId)).find((p) => p.id === id);
  }

  private async list(companyId: string, id: string) {
    const l = (await this.pool.query('SELECT id, kind, currency FROM md_price_lists WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0];
    if (!l) throw new NotFoundException('Price list not found');
    return l;
  }

  listItems(companyId: string, listId: string) {
    return this.pool.query(
      `SELECT i.id, i.product_id, p.sku, p.name, i.variant_id, v.sku AS variant_sku, i.uom_id, u.code AS uom, i.min_qty, i.price
         FROM md_price_list_items i JOIN md_products p ON p.id = i.product_id JOIN md_uoms u ON u.id = i.uom_id LEFT JOIN md_product_variants v ON v.id = i.variant_id
        WHERE i.price_list_id = $1 AND i.company_id = $2 ORDER BY p.sku, i.min_qty`, [listId, companyId]).then((r) => r.rows);
  }

  async setItem(companyId: string, listId: string, i: { productId: string; variantId?: string | null; uomId?: string; minQty?: string; price: string }) {
    await this.list(companyId, listId);
    const p = (await this.pool.query('SELECT base_uom_id FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.productId, companyId])).rows[0];
    if (!p) throw new BadRequestException('Product not found');
    if (i.variantId && !(await this.pool.query('SELECT 1 FROM md_product_variants WHERE id = $1 AND product_id = $2 AND deleted_at IS NULL', [i.variantId, i.productId])).rowCount) throw new BadRequestException('Variant not found');
    const uomId = i.uomId ?? p.base_uom_id;
    const id = uuidv7();
    const r = await this.pool.query(
      `INSERT INTO md_price_list_items (id, company_id, price_list_id, product_id, variant_id, uom_id, min_qty, price) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (price_list_id, product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), uom_id, min_qty) DO UPDATE SET price = EXCLUDED.price RETURNING id, (xmax = 0) AS inserted`,
      [id, companyId, listId, i.productId, i.variantId ?? null, uomId, i.minQty ?? '1', i.price]);
    await this.audit.record({ entity: 'price_list_item', entityId: r.rows[0].id, action: r.rows[0].inserted ? 'create' : 'update', after: { listId, ...i }, companyId });
    return this.listItems(companyId, listId);
  }

  async removeItem(companyId: string, listId: string, itemId: string) {
    const r = await this.pool.query('DELETE FROM md_price_list_items WHERE id = $1 AND price_list_id = $2 AND company_id = $3', [itemId, listId, companyId]);
    if (!r.rowCount) throw new NotFoundException('Price item not found');
    await this.audit.record({ entity: 'price_list_item', entityId: itemId, action: 'delete', companyId });
  }

  /** Price for a product in a list (or the party's / default list), for a date and quantity. */
  async resolvePrice(companyId: string, q: { productId: string; variantId?: string | null; uomId?: string; qty?: string; date?: string; priceListId?: string; partyId?: string; kind?: 'sales' | 'purchase' }) {
    const kind = q.kind ?? 'sales';
    const date = q.date ?? new Date().toISOString().slice(0, 10);
    let listId = q.priceListId;
    if (!listId && q.partyId) listId = (await this.pool.query(`SELECT ${kind}_price_list_id AS id FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [q.partyId, companyId])).rows[0]?.id;
    const lists = (await this.pool.query(
      `SELECT id, currency FROM md_price_lists WHERE company_id = $1 AND kind = $2 AND active AND (valid_from IS NULL OR valid_from <= $3) AND (valid_to IS NULL OR valid_to >= $3)
         AND (($4::uuid IS NOT NULL AND id = $4) OR ($4::uuid IS NULL AND is_default))`, [companyId, kind, date, listId ?? null])).rows;
    if (!lists[0]) throw new NotFoundException('No applicable price list');
    const prod = (await this.pool.query('SELECT base_uom_id FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [q.productId, companyId])).rows[0];
    if (!prod) throw new NotFoundException('Product not found');
    const uomId = q.uomId ?? prod.base_uom_id;
    const items = (await this.pool.query('SELECT id, variant_id, uom_id, min_qty, price FROM md_price_list_items WHERE price_list_id = $1 AND product_id = $2', [lists[0].id, q.productId])).rows
      .map((r) => ({ id: r.id, variantId: r.variant_id, uomId: r.uom_id, minQty: r.min_qty, price: r.price }));
    const ratios = new Map<string, string | null>();
    for (const u of new Set(items.map((x) => x.uomId).filter((x) => x !== uomId))) {
      try { ratios.set(u, (await this.catalog.convert(companyId, { qty: '1', from: u, to: uomId, productId: q.productId })).qty); } catch { ratios.set(u, null); }
    }
    const hit = pickPrice(items, { qty: q.qty ?? '1', variantId: q.variantId, uomId, ratio: (from) => ratios.get(from) ?? null });
    if (!hit) throw new NotFoundException('No price for this product, quantity and date');
    return { ...hit, currency: lists[0].currency, priceListId: lists[0].id, uomId };
  }

  /** Default commercial conditions of a party. */
  async setPartyDefaults(companyId: string, partyId: string, i: { paymentTermsId?: string | null; paymentMethodId?: string | null; deliveryTermsId?: string | null; salesPriceListId?: string | null; purchasePriceListId?: string | null }) {
    const cols: [string, string, string | null | undefined][] = [
      ['payment_terms_id', 'md_payment_terms', i.paymentTermsId], ['payment_method_id', 'md_payment_methods', i.paymentMethodId], ['delivery_terms_id', 'md_delivery_terms', i.deliveryTermsId],
      ['sales_price_list_id', 'md_price_lists', i.salesPriceListId], ['purchase_price_list_id', 'md_price_lists', i.purchasePriceListId]];
    const sets: string[] = []; const vals: unknown[] = [partyId, companyId];
    for (const [col, table, v] of cols) {
      if (v === undefined) continue;
      if (v && !(await this.pool.query(`SELECT 1 FROM ${table} WHERE id = $1 AND company_id = $2`, [v, companyId])).rowCount) throw new BadRequestException(`${col} refers to an unknown record`);
      vals.push(v); sets.push(`${col} = $${vals.length}`);
    }
    if (!sets.length) throw new BadRequestException('Nothing to update');
    const r = await this.pool.query(`UPDATE md_parties SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL RETURNING payment_terms_id, payment_method_id, delivery_terms_id, sales_price_list_id, purchase_price_list_id`, vals);
    if (!r.rows[0]) throw new NotFoundException('Party not found');
    await this.audit.record({ entity: 'party', entityId: partyId, action: 'set_commercial_defaults', after: r.rows[0], companyId });
    return r.rows[0];
  }
}
