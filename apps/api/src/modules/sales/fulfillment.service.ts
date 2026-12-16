import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { InvGlService } from '../inv/inv-gl.service';
import { InvService } from '../inv/inv.service';
import { NumberingService } from '../platform/numbering.service';
import { deliveryStatus } from './sales-rules';

export const DELIVERY_ENTITY = 'sales_delivery';
export const RETURN_ENTITY = 'sales_return';
export interface DeliveryLineIn { orderLineId: string; qty: string; locationId?: string | null; lotId?: string | null; lotNo?: string | null; serials?: string[] | null }
export interface DeliveryInput { orderId: string; deliveryDate?: string; carrier?: string | null; trackingNo?: string | null; reference?: string | null; notes?: string | null; lines: DeliveryLineIn[] }
export interface SalesReturnLineIn { deliveryLineId: string; qty: string; locationId?: string | null; serials?: string[] | null }
export interface SalesReturnInput { deliveryId: string; returnDate?: string; reason: string; restock?: boolean; notes?: string | null; lines: SalesReturnLineIn[] }
const today = () => new Date().toISOString().slice(0, 10);

/** Shipping goods against approved orders and taking them back: stock, cost of sales and order status move together in one transaction. */
@Injectable()
export class FulfillmentService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly inv: InvService, private readonly invGl: InvGlService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }
  private async number(companyId: string, docType: string, format: string, date: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, docType, date, c); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType, format, reset: 'yearly', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, docType, date, c);
    }
  }
  private async defaultLocation(c: PoolClient, companyId: string, warehouseId: string | null) {
    if (!warehouseId) return null;
    return (await c.query(`SELECT id FROM inv_locations WHERE warehouse_id = $1 AND company_id = $2 AND deleted_at IS NULL AND status = 'active' AND is_storable ORDER BY (code = 'MAIN') DESC, code LIMIT 1`, [warehouseId, companyId])).rows[0]?.id as string | undefined ?? null;
  }
  /** The order's status follows what has really been delivered; closed and cancelled orders keep theirs. */
  private async refreshOrderStatus(c: PoolClient, orderId: string) {
    const o = (await c.query('SELECT status FROM sales_orders WHERE id = $1', [orderId])).rows[0];
    if (!['approved', 'partially_delivered', 'delivered'].includes(o.status)) return;
    const lines = (await c.query('SELECT qty, delivered_qty FROM sales_order_lines WHERE order_id = $1', [orderId])).rows.map((l) => ({ qty: String(l.qty), deliveredQty: String(l.delivered_qty) }));
    await c.query('UPDATE sales_orders SET status = $2, version = version + 1, updated_at = now() WHERE id = $1 AND status <> $2', [orderId, deliveryStatus(lines)]);
  }

  // ---- reads ---------------------------------------------------------------------------
  listDeliveries(companyId: string, f: { orderId?: string; customerId?: string }) {
    return this.q(`SELECT d.id, d.number, d.delivery_date, d.carrier, d.tracking_no, d.reference, d.order_id, o.number AS order_number, d.customer_id, c.legal_name AS customer_name,
        (SELECT count(*)::int FROM sales_delivery_lines l WHERE l.delivery_id = d.id) AS line_count, (SELECT COALESCE(sum(l.returned_qty), 0) FROM sales_delivery_lines l WHERE l.delivery_id = d.id) AS returned_qty
      FROM sales_deliveries d JOIN sales_orders o ON o.id = d.order_id JOIN md_parties c ON c.id = d.customer_id
      WHERE d.company_id = $1 AND ($2::uuid IS NULL OR d.order_id = $2) AND ($3::uuid IS NULL OR d.customer_id = $3) ORDER BY d.delivery_date DESC, d.number DESC LIMIT 500`, [companyId, f.orderId ?? null, f.customerId ?? null]);
  }
  async getDelivery(companyId: string, id: string) {
    const h = (await this.q(`SELECT d.id, d.number, d.delivery_date, d.carrier, d.tracking_no, d.reference, d.notes, d.order_id, o.number AS order_number, d.customer_id, c.legal_name AS customer_name FROM sales_deliveries d JOIN sales_orders o ON o.id = d.order_id JOIN md_parties c ON c.id = d.customer_id WHERE d.id = $1 AND d.company_id = $2`, [id, companyId]))[0];
    if (!h) throw new NotFoundException('Delivery not found');
    const lines = await this.q(`SELECT l.id, l.line_no, l.order_line_id, p.sku, l.description, l.qty, um.code AS uom, l.unit_cost, l.location_id, loc.code AS location_code, lt.lot_no, l.serials, l.move_id, l.returned_qty
      FROM sales_delivery_lines l LEFT JOIN md_products p ON p.id = l.product_id LEFT JOIN md_uoms um ON um.id = l.uom_id LEFT JOIN inv_locations loc ON loc.id = l.location_id LEFT JOIN inv_lots lt ON lt.id = l.lot_id WHERE l.delivery_id = $1 ORDER BY l.line_no`, [id]);
    const returns = await this.q('SELECT id, number, return_date, reason FROM sales_returns WHERE delivery_id = $1 ORDER BY number', [id]);
    return { ...h, lines, returns };
  }
  listReturns(companyId: string, orderId?: string) {
    return this.q(`SELECT r.id, r.number, r.return_date, r.reason, r.restock, r.credit_note_id, r.delivery_id, dl.number AS delivery_number, o.number AS order_number, r.order_id, c.legal_name AS customer_name
      FROM sales_returns r JOIN sales_deliveries dl ON dl.id = r.delivery_id JOIN sales_orders o ON o.id = r.order_id JOIN md_parties c ON c.id = r.customer_id
      WHERE r.company_id = $1 AND ($2::uuid IS NULL OR r.order_id = $2) ORDER BY r.return_date DESC, r.number DESC LIMIT 500`, [companyId, orderId ?? null]);
  }
  async getReturn(companyId: string, id: string) {
    const h = (await this.q(`SELECT r.id, r.number, r.return_date, r.reason, r.restock, r.notes, r.credit_note_id, r.delivery_id, dl.number AS delivery_number, r.order_id, o.number AS order_number, r.customer_id, c.legal_name AS customer_name FROM sales_returns r JOIN sales_deliveries dl ON dl.id = r.delivery_id JOIN sales_orders o ON o.id = r.order_id JOIN md_parties c ON c.id = r.customer_id WHERE r.id = $1 AND r.company_id = $2`, [id, companyId]))[0];
    if (!h) throw new NotFoundException('Return not found');
    const lines = await this.q(`SELECT l.id, l.line_no, l.delivery_line_id, l.order_line_id, p.sku, dl.description, l.qty, um.code AS uom, loc.code AS location_code, l.move_id
      FROM sales_return_lines l JOIN sales_delivery_lines dl ON dl.id = l.delivery_line_id LEFT JOIN md_products p ON p.id = dl.product_id LEFT JOIN md_uoms um ON um.id = dl.uom_id LEFT JOIN inv_locations loc ON loc.id = l.location_id WHERE l.return_id = $1 ORDER BY l.line_no`, [id]);
    return { ...h, lines };
  }

  // ---- delivery ------------------------------------------------------------------------
  /** Ships (part of) an approved order: stock is issued at cost, reservations are consumed and the order's open quantities fall. */
  async deliver(companyId: string, user: AuthUser, i: DeliveryInput) {
    const id = uuidv7();
    await this.tx(async (c) => {
      const o = (await c.query('SELECT id, number, status, customer_id, warehouse_id FROM sales_orders WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [i.orderId, companyId])).rows[0];
      if (!o) throw new NotFoundException('Sales order not found');
      if (!['approved', 'partially_delivered'].includes(o.status)) throw new ConflictException(`A ${String(o.status).replace('_', ' ')} order cannot be delivered`);
      if (!i.lines.length) throw new BadRequestException('Add at least one line');
      const date = i.deliveryDate ?? today();
      const seen = new Set<string>();
      const prepared: { in: DeliveryLineIn; ol: { id: string; product_id: string | null; description: string; uom_id: string | null; warehouse_id: string | null; qty: string; delivered_qty: string; reservation_id: string | null; ptype: string | null }; loc: string | null; stock: boolean }[] = [];
      for (const l of i.lines) {
        if (seen.has(l.orderLineId)) throw new BadRequestException('A line can only be delivered once per delivery');
        seen.add(l.orderLineId);
        const ol = (await c.query('SELECT l.id, l.product_id, l.description, l.uom_id, l.warehouse_id, l.qty, l.delivered_qty, l.reservation_id, p.type AS ptype FROM sales_order_lines l LEFT JOIN md_products p ON p.id = l.product_id WHERE l.id = $1 AND l.order_id = $2 FOR UPDATE OF l', [l.orderLineId, i.orderId])).rows[0];
        if (!ol) throw new BadRequestException('The line does not belong to the order');
        if (new Decimal(l.qty).lte(0)) throw new BadRequestException('The quantity must be positive');
        if (new Decimal(ol.delivered_qty).plus(l.qty).gt(ol.qty)) throw new BadRequestException(`Only ${new Decimal(ol.qty).minus(ol.delivered_qty).toFixed()} is still open on line "${ol.description}"`);
        const stock = ol.ptype === 'goods';
        const loc = stock ? (l.locationId ?? await this.defaultLocation(c, companyId, ol.warehouse_id ?? o.warehouse_id)) : null;
        if (stock && !loc) throw new BadRequestException(`Choose a location to ship "${ol.description}" from`);
        prepared.push({ in: l, ol, loc, stock });
      }
      const number = await this.number(companyId, 'SALES_DL', 'DL-{YYYY}-{N:6}', date, c);
      await c.query('INSERT INTO sales_deliveries (id, company_id, number, order_id, customer_id, delivery_date, carrier, tracking_no, reference, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, companyId, number, i.orderId, o.customer_id, date, i.carrier ?? null, i.trackingNo ?? null, i.reference ?? null, i.notes ?? null, user.id]);
      const stockRows = prepared.filter((p) => p.stock);
      // consume the order's own reservations first, so they do not block the issue they were made for
      for (const p of stockRows) {
        if (p.ol.reservation_id) await c.query(`UPDATE inv_reservations SET fulfilled_qty = LEAST(qty, fulfilled_qty + $2::numeric), status = CASE WHEN fulfilled_qty + $2::numeric >= qty THEN 'fulfilled' ELSE status END, updated_at = now() WHERE id = $1 AND status = 'active'`, [p.ol.reservation_id, p.in.qty]);
      }
      const moves = stockRows.length ? await this.inv.postMoveIn(c, companyId, user, { movementType: 'ISSUE', date, memo: `Delivery ${number} · ${o.number}`, sourceType: DELIVERY_ENTITY, sourceId: id,
        lines: stockRows.map((p) => ({ productId: p.ol.product_id!, locationId: p.loc!, qty: p.in.qty, uomId: p.ol.uom_id, lotId: p.in.lotId, lotNo: p.in.lotNo, serials: p.in.serials })) }) : { moveIds: [] as string[], lines: [] as { qty: string }[] };
      let n = 0, k = 0;
      for (const p of prepared) {
        const moveId = p.stock ? moves.moveIds[k++]! : null;
        const mv = moveId ? (await c.query('SELECT lot_id FROM inv_stock_moves WHERE id = $1', [moveId])).rows[0] : null;
        const cost = moveId ? (await c.query(`SELECT value FROM inv_cost_entries WHERE move_id = $1 AND kind = 'issue' LIMIT 1`, [moveId])).rows[0] : null;
        const unitCost = cost ? new Decimal(cost.value).abs().div(p.in.qty).toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN).toFixed() : null;
        await c.query('INSERT INTO sales_delivery_lines (id, delivery_id, company_id, line_no, order_line_id, product_id, description, qty, uom_id, location_id, lot_id, serials, move_id, unit_cost) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
          [uuidv7(), id, companyId, ++n, p.ol.id, p.ol.product_id, p.ol.description, p.in.qty, p.ol.uom_id, p.loc, mv?.lot_id ?? null, p.in.serials?.length ? p.in.serials : null, moveId, unitCost]);
        await c.query('UPDATE sales_order_lines SET delivered_qty = delivered_qty + $2::numeric, reserved_qty = GREATEST(reserved_qty - $2::numeric, 0) WHERE id = $1', [p.ol.id, p.in.qty]);
      }
      await this.refreshOrderStatus(c, i.orderId);
      await this.audit.record({ entity: DELIVERY_ENTITY, entityId: id, action: 'deliver', after: { number, order: o.number, lines: prepared.length }, companyId, actor: this.who(user) }, c);
    });
    await this.invGl.autoPost(companyId);
    return this.getDelivery(companyId, id);
  }

  // ---- returns -------------------------------------------------------------------------
  /** Takes delivered goods back: stock returns at the cost it left with (credited to cost of sales) and the order's delivered quantity falls. */
  async returnGoods(companyId: string, user: AuthUser, i: SalesReturnInput) {
    const id = uuidv7();
    await this.tx(async (c) => {
      const dl = (await c.query('SELECT d.id, d.number, d.order_id, d.customer_id, o.number AS order_number, o.status FROM sales_deliveries d JOIN sales_orders o ON o.id = d.order_id WHERE d.id = $1 AND d.company_id = $2 FOR UPDATE OF o', [i.deliveryId, companyId])).rows[0];
      if (!dl) throw new NotFoundException('Delivery not found');
      if (!i.lines.length) throw new BadRequestException('Add at least one line');
      if (!i.reason.trim()) throw new BadRequestException('A reason is required');
      const restock = i.restock ?? true;
      const date = i.returnDate ?? today();
      const seen = new Set<string>();
      const prepared: { in: SalesReturnLineIn; dl: { id: string; order_line_id: string; product_id: string | null; qty: string; returned_qty: string; uom_id: string | null; location_id: string | null; lot_id: string | null; unit_cost: string | null; move_id: string | null; description: string } }[] = [];
      for (const l of i.lines) {
        if (seen.has(l.deliveryLineId)) throw new BadRequestException('A line can only be returned once per return');
        seen.add(l.deliveryLineId);
        const r = (await c.query('SELECT id, order_line_id, product_id, qty, returned_qty, uom_id, location_id, lot_id, unit_cost, move_id, description FROM sales_delivery_lines WHERE id = $1 AND delivery_id = $2 FOR UPDATE', [l.deliveryLineId, i.deliveryId])).rows[0];
        if (!r) throw new BadRequestException('The line does not belong to the delivery');
        if (new Decimal(l.qty).lte(0)) throw new BadRequestException('The quantity must be positive');
        if (new Decimal(r.returned_qty).plus(l.qty).gt(r.qty)) throw new BadRequestException(`Only ${new Decimal(r.qty).minus(r.returned_qty).toFixed()} can still be returned on line "${r.description}"`);
        prepared.push({ in: l, dl: r });
      }
      const number = await this.number(companyId, 'SALES_RT', 'RT-{YYYY}-{N:5}', date, c);
      await c.query('INSERT INTO sales_returns (id, company_id, number, delivery_id, order_id, customer_id, return_date, reason, restock, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, companyId, number, i.deliveryId, dl.order_id, dl.customer_id, date, i.reason.trim(), restock, i.notes ?? null, user.id]);
      const stockRows = restock ? prepared.filter((p) => p.dl.move_id) : [];
      const moves = stockRows.length ? await this.inv.postMoveIn(c, companyId, user, { movementType: 'CUSTOMER_RETURN', date, memo: `Return ${number} · ${dl.order_number}`, sourceType: RETURN_ENTITY, sourceId: id,
        lines: stockRows.map((p) => ({ productId: p.dl.product_id!, locationId: p.in.locationId ?? p.dl.location_id!, qty: p.in.qty, uomId: p.dl.uom_id, lotId: p.dl.lot_id, serials: p.in.serials, unitCost: p.dl.unit_cost })) }) : { moveIds: [] as string[] };
      let n = 0, k = 0;
      for (const p of prepared) {
        const moveId = stockRows.includes(p) ? moves.moveIds[k++]! : null;
        await c.query('INSERT INTO sales_return_lines (id, return_id, company_id, line_no, delivery_line_id, order_line_id, qty, location_id, move_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [uuidv7(), id, companyId, ++n, p.dl.id, p.dl.order_line_id, p.in.qty, moveId ? (p.in.locationId ?? p.dl.location_id) : null, moveId]);
        await c.query('UPDATE sales_delivery_lines SET returned_qty = returned_qty + $2::numeric WHERE id = $1', [p.dl.id, p.in.qty]);
        await c.query('UPDATE sales_order_lines SET delivered_qty = delivered_qty - $2::numeric WHERE id = $1', [p.dl.order_line_id, p.in.qty]);
      }
      await this.refreshOrderStatus(c, dl.order_id);
      await this.audit.record({ entity: RETURN_ENTITY, entityId: id, action: 'return', after: { number, delivery: dl.number, reason: i.reason, restock }, companyId, actor: this.who(user) }, c);
    });
    await this.invGl.autoPost(companyId);
    return this.getReturn(companyId, id);
  }
}
