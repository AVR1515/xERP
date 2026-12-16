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
import { receiptStatus } from './proc-rules';

export const RECEIPT_ENTITY = 'proc_receipt';
export const RETURN_ENTITY = 'proc_return';
export interface ReceiptLineIn { poLineId: string; qty: string; locationId?: string | null; lotId?: string | null; lotNo?: string | null; expiryDate?: string | null; mfgDate?: string | null; serials?: string[] | null }
export interface ReceiptInput { poId: string; receiptDate?: string; reference?: string | null; notes?: string | null; lines: ReceiptLineIn[] }
export interface ReturnLineIn { receiptLineId: string; qty: string; locationId?: string | null; serials?: string[] | null }
export interface ReturnInput { receiptId: string; returnDate?: string; reason: string; notes?: string | null; lines: ReturnLineIn[] }
const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class ReceivingService {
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

  // ---- reads ---------------------------------------------------------------------------
  listReceipts(companyId: string, f: { poId?: string; vendorId?: string }) {
    return this.q(`SELECT r.id, r.number, r.receipt_date, r.reference, o.number AS po_number, r.po_id, v.legal_name AS vendor_name, r.vendor_id,
        (SELECT count(*)::int FROM proc_receipt_lines l WHERE l.receipt_id = r.id) AS line_count, (SELECT COALESCE(sum(l.returned_qty), 0) FROM proc_receipt_lines l WHERE l.receipt_id = r.id) AS returned_qty
      FROM proc_receipts r JOIN proc_purchase_orders o ON o.id = r.po_id JOIN md_parties v ON v.id = r.vendor_id
      WHERE r.company_id = $1 AND ($2::uuid IS NULL OR r.po_id = $2) AND ($3::uuid IS NULL OR r.vendor_id = $3) ORDER BY r.receipt_date DESC, r.number DESC LIMIT 500`, [companyId, f.poId ?? null, f.vendorId ?? null]);
  }
  async getReceipt(companyId: string, id: string) {
    const h = (await this.q(`SELECT r.id, r.number, r.receipt_date, r.reference, r.notes, r.po_id, o.number AS po_number, r.vendor_id, v.legal_name AS vendor_name FROM proc_receipts r JOIN proc_purchase_orders o ON o.id = r.po_id JOIN md_parties v ON v.id = r.vendor_id WHERE r.id = $1 AND r.company_id = $2`, [id, companyId]))[0];
    if (!h) throw new NotFoundException('Receipt not found');
    const lines = await this.q(`SELECT l.id, l.line_no, l.po_line_id, p.sku, l.description, l.qty, um.code AS uom, l.unit_cost, l.location_id, loc.code AS location_code, lt.lot_no, l.serials, l.move_id, l.returned_qty
      FROM proc_receipt_lines l LEFT JOIN md_products p ON p.id = l.product_id LEFT JOIN md_uoms um ON um.id = l.uom_id LEFT JOIN inv_locations loc ON loc.id = l.location_id LEFT JOIN inv_lots lt ON lt.id = l.lot_id WHERE l.receipt_id = $1 ORDER BY l.line_no`, [id]);
    const returns = await this.q('SELECT id, number, return_date, reason FROM proc_returns WHERE receipt_id = $1 ORDER BY number', [id]);
    return { ...h, lines, returns };
  }
  listReturns(companyId: string, poId?: string) {
    return this.q(`SELECT r.id, r.number, r.return_date, r.reason, r.receipt_id, rc.number AS receipt_number, o.number AS po_number, v.legal_name AS vendor_name FROM proc_returns r JOIN proc_receipts rc ON rc.id = r.receipt_id JOIN proc_purchase_orders o ON o.id = r.po_id JOIN md_parties v ON v.id = r.vendor_id
      WHERE r.company_id = $1 AND ($2::uuid IS NULL OR r.po_id = $2) ORDER BY r.return_date DESC, r.number DESC LIMIT 500`, [companyId, poId ?? null]);
  }
  async getReturn(companyId: string, id: string) {
    const h = (await this.q(`SELECT r.id, r.number, r.return_date, r.reason, r.notes, r.receipt_id, rc.number AS receipt_number, r.po_id, o.number AS po_number, v.legal_name AS vendor_name FROM proc_returns r JOIN proc_receipts rc ON rc.id = r.receipt_id JOIN proc_purchase_orders o ON o.id = r.po_id JOIN md_parties v ON v.id = r.vendor_id WHERE r.id = $1 AND r.company_id = $2`, [id, companyId]))[0];
    if (!h) throw new NotFoundException('Return not found');
    const lines = await this.q(`SELECT l.id, l.line_no, l.receipt_line_id, p.sku, rl.description, l.qty, um.code AS uom, loc.code AS location_code, l.move_id FROM proc_return_lines l JOIN proc_receipt_lines rl ON rl.id = l.receipt_line_id LEFT JOIN md_products p ON p.id = rl.product_id LEFT JOIN md_uoms um ON um.id = rl.uom_id LEFT JOIN inv_locations loc ON loc.id = l.location_id WHERE l.return_id = $1 ORDER BY l.line_no`, [id]);
    return { ...h, lines };
  }

  // ---- helpers -------------------------------------------------------------------------
  /** The order's status follows what has actually arrived; closed and cancelled orders keep theirs. */
  private async refreshOrderStatus(c: PoolClient, poId: string) {
    const o = (await c.query('SELECT status FROM proc_purchase_orders WHERE id = $1', [poId])).rows[0];
    if (!['approved', 'partially_received', 'received'].includes(o.status)) return;
    const lines = (await c.query('SELECT qty, received_qty FROM proc_po_lines WHERE po_id = $1', [poId])).rows.map((l) => ({ qty: String(l.qty), receivedQty: String(l.received_qty) }));
    await c.query('UPDATE proc_purchase_orders SET status = $2, version = version + 1, updated_at = now() WHERE id = $1 AND status <> $2', [poId, receiptStatus(lines)]);
  }
  private async defaultLocation(c: PoolClient, companyId: string, warehouseId: string | null) {
    if (!warehouseId) return null;
    return (await c.query(`SELECT id FROM inv_locations WHERE warehouse_id = $1 AND company_id = $2 AND deleted_at IS NULL AND status = 'active' AND is_storable ORDER BY (code = 'MAIN') DESC, code LIMIT 1`, [warehouseId, companyId])).rows[0]?.id as string | undefined ?? null;
  }

  // ---- receiving -----------------------------------------------------------------------
  /** Receives goods (partially or fully) against an approved order: stock is posted at the order price and the order's open quantities fall. */
  async receive(companyId: string, user: AuthUser, i: ReceiptInput) {
    const id = uuidv7();
    await this.tx(async (c) => {
      const po = (await c.query('SELECT id, number, status, vendor_id, warehouse_id FROM proc_purchase_orders WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [i.poId, companyId])).rows[0];
      if (!po) throw new NotFoundException('Purchase order not found');
      if (!['approved', 'partially_received'].includes(po.status)) throw new ConflictException(`A ${String(po.status).replace('_', ' ')} order cannot receive goods`);
      if (!i.lines.length) throw new BadRequestException('Add at least one line');
      const date = i.receiptDate ?? today();
      const seen = new Set<string>();
      const prepared: { in: ReceiptLineIn; pl: { id: string; product_id: string | null; description: string; uom_id: string | null; unit_price: string; warehouse_id: string | null; ptype: string | null; qty: string; received_qty: string }; loc: string | null; stock: boolean }[] = [];
      for (const l of i.lines) {
        if (seen.has(l.poLineId)) throw new BadRequestException('A line can only be received once per receipt');
        seen.add(l.poLineId);
        const pl = (await c.query('SELECT l.id, l.product_id, l.description, l.uom_id, l.unit_price, l.warehouse_id, l.qty, l.received_qty, p.type AS ptype FROM proc_po_lines l LEFT JOIN md_products p ON p.id = l.product_id WHERE l.id = $1 AND l.po_id = $2 FOR UPDATE OF l', [l.poLineId, i.poId])).rows[0];
        if (!pl) throw new BadRequestException('The line does not belong to the order');
        if (new Decimal(l.qty).lte(0)) throw new BadRequestException('The quantity must be positive');
        if (new Decimal(pl.received_qty).plus(l.qty).gt(pl.qty)) throw new BadRequestException(`Only ${new Decimal(pl.qty).minus(pl.received_qty).toFixed()} is still outstanding on line "${pl.description}"`);
        const stock = pl.ptype === 'goods';
        const loc = stock ? (l.locationId ?? await this.defaultLocation(c, companyId, pl.warehouse_id ?? po.warehouse_id)) : null;
        if (stock && !loc) throw new BadRequestException(`Choose a receiving location for "${pl.description}"`);
        prepared.push({ in: l, pl, loc, stock });
      }
      const number = await this.number(companyId, 'PROC_GR', 'GR-{YYYY}-{N:6}', date, c);
      await c.query('INSERT INTO proc_receipts (id, company_id, number, po_id, vendor_id, receipt_date, reference, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, number, i.poId, po.vendor_id, date, i.reference ?? null, i.notes ?? null, user.id]);
      const stockRows = prepared.filter((p) => p.stock);
      const moves = stockRows.length ? await this.inv.postMoveIn(c, companyId, user, { movementType: 'RECEIPT', date, memo: `Receipt ${number} · ${po.number}`, sourceType: RECEIPT_ENTITY, sourceId: id,
        lines: stockRows.map((p) => ({ productId: p.pl.product_id!, locationId: p.loc!, qty: p.in.qty, uomId: p.pl.uom_id, unitCost: String(p.pl.unit_price), lotId: p.in.lotId, lotNo: p.in.lotNo, expiryDate: p.in.expiryDate, mfgDate: p.in.mfgDate, serials: p.in.serials })) }) : { moveIds: [] as string[] };
      let n = 0, k = 0;
      for (const p of prepared) {
        const moveId = p.stock ? moves.moveIds[k++]! : null;
        const lotId = moveId ? (await c.query('SELECT lot_id FROM inv_stock_moves WHERE id = $1', [moveId])).rows[0]?.lot_id ?? null : null;
        await c.query('INSERT INTO proc_receipt_lines (id, receipt_id, company_id, line_no, po_line_id, product_id, description, qty, uom_id, unit_cost, location_id, lot_id, serials, move_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
          [uuidv7(), id, companyId, ++n, p.pl.id, p.pl.product_id, p.pl.description, p.in.qty, p.pl.uom_id, p.pl.unit_price, p.loc, lotId, p.in.serials?.length ? p.in.serials : null, moveId]);
        await c.query('UPDATE proc_po_lines SET received_qty = received_qty + $2::numeric WHERE id = $1', [p.pl.id, p.in.qty]);
      }
      await this.refreshOrderStatus(c, i.poId);
      await this.audit.record({ entity: RECEIPT_ENTITY, entityId: id, action: 'receive', after: { number, po: po.number, lines: prepared.length }, companyId, actor: this.who(user) }, c);
    });
    await this.invGl.autoPost(companyId);
    return this.getReceipt(companyId, id);
  }

  /** Sends received goods back to the vendor: stock leaves, the order's received quantity is restored and inventory is credited against the clearing account. */
  async returnGoods(companyId: string, user: AuthUser, i: ReturnInput) {
    const id = uuidv7();
    await this.tx(async (c) => {
      const rc = (await c.query('SELECT id, number, po_id, vendor_id FROM proc_receipts WHERE id = $1 AND company_id = $2', [i.receiptId, companyId])).rows[0];
      if (!rc) throw new NotFoundException('Receipt not found');
      const po = (await c.query('SELECT id, number FROM proc_purchase_orders WHERE id = $1 FOR UPDATE', [rc.po_id])).rows[0];
      if (!i.lines.length) throw new BadRequestException('Add at least one line');
      const date = i.returnDate ?? today();
      const seen = new Set<string>();
      const prepared: { in: ReturnLineIn; rl: { id: string; po_line_id: string; product_id: string | null; uom_id: string | null; location_id: string | null; lot_id: string | null; move_id: string | null; qty: string; returned_qty: string; serials: string[] | null; ptype: string | null; tracking: string | null } }[] = [];
      for (const l of i.lines) {
        if (seen.has(l.receiptLineId)) throw new BadRequestException('A line can only be returned once per return');
        seen.add(l.receiptLineId);
        const rl = (await c.query(`SELECT l.id, l.po_line_id, l.product_id, l.uom_id, l.location_id, l.lot_id, l.move_id, l.qty, l.returned_qty, l.serials, p.type AS ptype, t.tracking
          FROM proc_receipt_lines l LEFT JOIN md_products p ON p.id = l.product_id LEFT JOIN inv_product_tracking t ON t.product_id = l.product_id WHERE l.id = $1 AND l.receipt_id = $2 FOR UPDATE OF l`, [l.receiptLineId, i.receiptId])).rows[0];
        if (!rl) throw new BadRequestException('The line does not belong to the receipt');
        if (new Decimal(l.qty).lte(0)) throw new BadRequestException('The quantity must be positive');
        if (new Decimal(rl.returned_qty).plus(l.qty).gt(rl.qty)) throw new BadRequestException(`Only ${new Decimal(rl.qty).minus(rl.returned_qty).toFixed()} can still be returned from this line`);
        if (rl.tracking === 'serial' && (l.serials?.length ?? 0) !== Number(l.qty)) throw new BadRequestException('List the serial numbers being returned');
        prepared.push({ in: l, rl });
      }
      const number = await this.number(companyId, 'PROC_VR', 'VR-{YYYY}-{N:5}', date, c);
      await c.query('INSERT INTO proc_returns (id, company_id, number, receipt_id, po_id, vendor_id, return_date, reason, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, companyId, number, i.receiptId, rc.po_id, rc.vendor_id, date, i.reason, i.notes ?? null, user.id]);
      const stockRows = prepared.filter((p) => p.rl.move_id);
      const moves = stockRows.length ? await this.inv.postMoveIn(c, companyId, user, { movementType: 'VENDOR_RETURN', date, memo: `Return ${number} · ${po.number}`, sourceType: RETURN_ENTITY, sourceId: id,
        lines: stockRows.map((p) => ({ productId: p.rl.product_id!, locationId: p.in.locationId ?? p.rl.location_id!, qty: p.in.qty, uomId: p.rl.uom_id, lotId: p.rl.lot_id, serials: p.in.serials })) }) : { moveIds: [] as string[] };
      let n = 0, k = 0;
      for (const p of prepared) {
        const moveId = p.rl.move_id ? moves.moveIds[k++]! : null;
        await c.query('INSERT INTO proc_return_lines (id, return_id, company_id, line_no, receipt_line_id, po_line_id, qty, location_id, move_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [uuidv7(), id, companyId, ++n, p.rl.id, p.rl.po_line_id, p.in.qty, p.in.locationId ?? p.rl.location_id, moveId]);
        await c.query('UPDATE proc_receipt_lines SET returned_qty = returned_qty + $2::numeric WHERE id = $1', [p.rl.id, p.in.qty]);
        await c.query('UPDATE proc_po_lines SET received_qty = received_qty - $2::numeric WHERE id = $1', [p.rl.po_line_id, p.in.qty]);
      }
      await this.refreshOrderStatus(c, rc.po_id);
      await this.audit.record({ entity: RETURN_ENTITY, entityId: id, action: 'return', after: { number, receipt: rc.number, reason: i.reason }, companyId, actor: this.who(user) }, c);
    });
    await this.invGl.autoPost(companyId);
    return this.getReturn(companyId, id);
  }
}
