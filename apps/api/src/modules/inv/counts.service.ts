import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { classifyAbc, cycleDue, variance } from './counts-rules';
import { fitsScale } from './inv-rules';
import { InvService } from './inv.service';

const dstr = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const D = (v: unknown) => new Decimal(String(v ?? 0));
const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class CountsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly inv: InvService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }
  private async nextNumber(companyId: string, date: string) {
    try { return await this.numbering.allocate(companyId, 'INV_CNT', date); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'INV_CNT', format: 'CNT-{YYYY}-{N:5}', reset: 'yearly', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'INV_CNT', date);
    }
  }

  /** Cycle-count planner: ABC classes by inventory value and which products are due, given when each was last counted. */
  async cycleSuggestions(companyId: string, warehouseId: string) {
    const rows = await this.q(`SELECT p.id AS product_id, p.sku, p.name, COALESCE(pos.value, 0) AS value, COALESCE(pos.qty, 0) AS qty,
        (SELECT max(c.posted_at)::date FROM inv_count_lines cl JOIN inv_counts c ON c.id = cl.count_id WHERE cl.product_id = p.id AND c.status = 'posted' AND cl.counted_qty IS NOT NULL) AS last_counted,
        COALESCE((SELECT sum(sl.qty) FROM inv_stock_levels sl JOIN inv_locations l ON l.id = sl.location_id WHERE sl.product_id = p.id AND l.warehouse_id = $2), 0) AS wh_qty
      FROM md_products p LEFT JOIN inv_valuation_positions pos ON pos.product_id = p.id LEFT JOIN inv_product_tracking t ON t.product_id = p.id
      WHERE p.company_id = $1 AND p.type = 'goods' AND p.deleted_at IS NULL AND t.tracking IS DISTINCT FROM 'serial'`, [companyId, warehouseId]);
    const cls = classifyAbc(rows.filter((r) => D(r.qty).gt(0) || D(r.wh_qty).gt(0)).map((r) => ({ id: r.product_id, value: D(r.value).toFixed(2) })));
    const t = today();
    return rows.filter((r) => D(r.wh_qty).gt(0)).map((r) => {
      const a = cls.get(r.product_id) ?? 'C';
      const d = cycleDue(a, dstr(r.last_counted), t);
      return { product_id: r.product_id, sku: r.sku, name: r.name, abc: a, value: D(r.value).toFixed(2), warehouse_qty: D(r.wh_qty).toFixed(), last_counted: dstr(r.last_counted), days_since: d.daysSince, due: d.due };
    }).sort((x, y) => Number(y.due) - Number(x.due) || x.abc.localeCompare(y.abc) || x.sku.localeCompare(y.sku));
  }

  async create(companyId: string, user: AuthUser, i: { kind: 'full' | 'cycle'; warehouseId: string; locationId?: string | null; productIds?: string[]; blind?: boolean; countDate?: string; memo?: string | null }) {
    const w = (await this.q('SELECT is_transit, status FROM inv_warehouses WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.warehouseId, companyId]))[0];
    if (!w || w.is_transit) throw new BadRequestException('Choose an existing, non-transit warehouse');
    if (i.locationId) {
      const l = await this.q('SELECT 1 FROM inv_locations WHERE id = $1 AND warehouse_id = $2 AND deleted_at IS NULL', [i.locationId, i.warehouseId]);
      if (!l.length) throw new BadRequestException('The location does not belong to the warehouse');
    }
    if (i.kind === 'cycle' && !i.productIds?.length) throw new BadRequestException('A cycle count needs the products to count');
    const date = i.countDate ?? today();
    const id = uuidv7();
    const number = await this.nextNumber(companyId, date);
    await this.tx(async (c) => {
      await c.query('INSERT INTO inv_counts (id, company_id, number, kind, warehouse_id, location_id, blind, count_date, memo, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, companyId, number, i.kind, i.warehouseId, i.locationId ?? null, i.blind ?? false, date, i.memo ?? null, user.id]);
      const snap = await c.query(`INSERT INTO inv_count_lines (id, count_id, company_id, product_id, variant_id, lot_id, location_id, system_qty)
        SELECT gen_random_uuid(), $1, $2, sl.product_id, sl.variant_id, sl.lot_id, sl.location_id, sl.qty
        FROM inv_stock_levels sl JOIN inv_locations l ON l.id = sl.location_id JOIN md_products p ON p.id = sl.product_id LEFT JOIN inv_product_tracking t ON t.product_id = sl.product_id
        WHERE sl.company_id = $2 AND l.warehouse_id = $3 AND ($4::uuid IS NULL OR sl.location_id = $4) AND sl.qty <> 0 AND t.tracking IS DISTINCT FROM 'serial' AND ($5::uuid[] IS NULL OR sl.product_id = ANY($5))`,
        [id, companyId, i.warehouseId, i.locationId ?? null, i.kind === 'cycle' ? i.productIds : null]);
      if (!snap.rowCount) throw new BadRequestException('There is no stock to count in that scope');
      await this.audit.record({ entity: 'inv_count', entityId: id, action: 'create', after: { number, kind: i.kind, lines: snap.rowCount }, companyId }, c);
    });
    return this.get(companyId, id);
  }

  list(companyId: string, status?: string) {
    return this.q(`SELECT c.id, c.number, c.kind, c.status, w.code AS warehouse_code, c.count_date, c.blind, c.memo, c.posted_at,
        (SELECT count(*)::int FROM inv_count_lines l WHERE l.count_id = c.id) AS line_count, (SELECT count(*)::int FROM inv_count_lines l WHERE l.count_id = c.id AND l.counted_qty IS NOT NULL) AS counted_count
      FROM inv_counts c JOIN inv_warehouses w ON w.id = c.warehouse_id WHERE c.company_id = $1 AND ($2::text IS NULL OR c.status = $2) ORDER BY c.created_at DESC LIMIT 300`, [companyId, status ?? null]);
  }

  async get(companyId: string, id: string) {
    const h = (await this.q(`SELECT c.id, c.number, c.kind, c.status, c.warehouse_id, w.code AS warehouse_code, c.location_id, c.count_date, c.blind, c.memo, c.posted_at
      FROM inv_counts c JOIN inv_warehouses w ON w.id = c.warehouse_id WHERE c.id = $1 AND c.company_id = $2`, [id, companyId]))[0];
    if (!h) throw new NotFoundException('Count not found');
    const hide = h.blind && h.status === 'counting';
    const lines = await this.q(`SELECT l.id, l.product_id, p.sku, p.name AS product_name, l.variant_id, l.lot_id, lt.lot_no, l.location_id, loc.code AS location_code, l.system_qty, l.counted_qty, l.adjustment_move_id,
        CASE WHEN pos.qty > 0 THEN pos.value / pos.qty ELSE NULL END AS unit_cost
      FROM inv_count_lines l JOIN md_products p ON p.id = l.product_id JOIN inv_locations loc ON loc.id = l.location_id LEFT JOIN inv_lots lt ON lt.id = l.lot_id LEFT JOIN inv_valuation_positions pos ON pos.product_id = l.product_id
      WHERE l.count_id = $1 ORDER BY p.sku, loc.code, lt.lot_no NULLS FIRST`, [id]);
    h.lines = lines.map((l) => {
      const v = variance(D(l.system_qty).toFixed(), l.counted_qty === null ? null : D(l.counted_qty).toFixed());
      return { ...l, system_qty: hide ? null : l.system_qty, variance: hide ? null : v, variance_value: hide || v === null || l.unit_cost === null ? null : D(v).mul(l.unit_cost).toDecimalPlaces(2).toFixed(2) };
    });
    h.total_variance_value = hide ? null : h.lines.reduce((a: Decimal, l: { variance_value: string | null }) => a.plus(l.variance_value ?? 0), new Decimal(0)).toFixed(2);
    return h;
  }

  private async open(c: PoolClient, companyId: string, id: string) {
    const h = (await c.query('SELECT id, number, status, warehouse_id, count_date FROM inv_counts WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId])).rows[0];
    if (!h) throw new NotFoundException('Count not found');
    if (h.status !== 'counting') throw new ConflictException(`The count is ${h.status}`);
    return h as { id: string; number: string; status: string; warehouse_id: string; count_date: string };
  }

  async enter(companyId: string, user: AuthUser, id: string, entries: { lineId: string; countedQty: string | null }[]) {
    await this.tx(async (c) => {
      await this.open(c, companyId, id);
      for (const e of entries) {
        if (e.countedQty !== null && !fitsScale(e.countedQty)) throw new BadRequestException('Quantity has more than 6 decimals');
        const r = await c.query('UPDATE inv_count_lines SET counted_qty = $3, counted_by = $4, counted_at = CASE WHEN $3::numeric IS NULL THEN NULL ELSE now() END WHERE id = $1 AND count_id = $2', [e.lineId, id, e.countedQty, user.id]);
        if (!r.rowCount) throw new BadRequestException('Unknown count line');
      }
    });
    return this.get(companyId, id);
  }

  /** Adds stock found at a place where the system expected none (or that was empty when the count started). */
  async addLine(companyId: string, user: AuthUser, id: string, i: { productId: string; locationId: string; lotId?: string | null; variantId?: string | null; countedQty: string }) {
    await this.tx(async (c) => {
      const h = await this.open(c, companyId, id);
      const loc = (await c.query('SELECT warehouse_id FROM inv_locations WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.locationId, companyId])).rows[0];
      if (!loc || loc.warehouse_id !== h.warehouse_id) throw new BadRequestException('The location must belong to the count\'s warehouse');
      const p = (await c.query(`SELECT p.type, t.tracking FROM md_products p LEFT JOIN inv_product_tracking t ON t.product_id = p.id WHERE p.id = $1 AND p.company_id = $2 AND p.deleted_at IS NULL`, [i.productId, companyId])).rows[0];
      if (!p || p.type !== 'goods') throw new BadRequestException('Only goods can be counted');
      if (p.tracking === 'serial') throw new BadRequestException('Serial-tracked products are adjusted through serial movements, not counts');
      if (p.tracking === 'lot' && !i.lotId) throw new BadRequestException('A lot is required for this product');
      if (!fitsScale(i.countedQty)) throw new BadRequestException('Quantity has more than 6 decimals');
      const cur = (await c.query(`SELECT COALESCE(sum(qty), 0) AS q FROM inv_stock_levels WHERE company_id = $1 AND product_id = $2 AND location_id = $3 AND COALESCE(lot_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($4::uuid, '00000000-0000-0000-0000-000000000000'::uuid) AND COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($5::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`, [companyId, i.productId, i.locationId, i.lotId ?? null, i.variantId ?? null])).rows[0];
      try {
        await c.query('INSERT INTO inv_count_lines (id, count_id, company_id, product_id, variant_id, lot_id, location_id, system_qty, counted_qty, counted_by, counted_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())', [uuidv7(), id, companyId, i.productId, i.variantId ?? null, i.lotId ?? null, i.locationId, cur.q, i.countedQty, user.id]);
      } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('That item and location is already on the count'); throw e; }
    });
    return this.get(companyId, id);
  }

  /** Posts one ADJUSTMENT per variance line: counted minus the snapshot, so movements made during the count are preserved. */
  async post(companyId: string, user: AuthUser, id: string, o: { skipUncounted?: boolean }) {
    await this.tx(async (c) => {
      const h = await this.open(c, companyId, id);
      const lines = (await c.query('SELECT id, product_id, variant_id, lot_id, location_id, system_qty, counted_qty FROM inv_count_lines WHERE count_id = $1 ORDER BY id FOR UPDATE', [id])).rows;
      const uncounted = lines.filter((l) => l.counted_qty === null);
      if (uncounted.length && !o.skipUncounted) throw new ConflictException(`${uncounted.length} line(s) have not been counted; count them or post with skipUncounted`);
      let adjusted = 0;
      for (const l of lines) {
        if (l.counted_qty === null) continue;
        const diff = D(l.counted_qty).minus(l.system_qty);
        if (diff.isZero()) continue;
        const [moveId] = await this.inv.applyMoves(c, companyId, user, 'ADJUSTMENT', today(), `Count ${h.number}`, { type: 'inv_count', id }, [{ productId: l.product_id, variantId: l.variant_id, locationId: l.location_id, qty: diff.toFixed(), lotId: l.lot_id }], false);
        await c.query('UPDATE inv_count_lines SET adjustment_move_id = $2 WHERE id = $1', [l.id, moveId]);
        adjusted++;
      }
      await c.query(`UPDATE inv_counts SET status = 'posted', posted_by = $2, posted_at = now() WHERE id = $1`, [id, user.id]);
      await this.audit.record({ entity: 'inv_count', entityId: id, action: 'post', after: { adjusted, skipped: uncounted.length }, companyId }, c);
    });
    return this.get(companyId, id);
  }

  async cancel(companyId: string, id: string) {
    await this.tx(async (c) => {
      await this.open(c, companyId, id);
      await c.query(`UPDATE inv_counts SET status = 'cancelled' WHERE id = $1`, [id]);
      await this.audit.record({ entity: 'inv_count', entityId: id, action: 'cancel', companyId }, c);
    });
    return this.get(companyId, id);
  }
}
