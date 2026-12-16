import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { CatalogService } from '../masterdata/catalog.service';
import { available } from './counts-rules';
import { fitsScale } from './inv-rules';
import { InvService } from './inv.service';

/** Usable = excludes stock of lots that are quarantined or past expiry; stock in transit never counts. */
const USABLE_SQL = `SELECT l.warehouse_id, sl.product_id, sl.lot_id,
    sum(sl.qty) AS on_hand,
    sum(CASE WHEN lt.id IS NOT NULL AND (lt.status = 'quarantine' OR (lt.expiry_date IS NOT NULL AND lt.expiry_date < CURRENT_DATE)) THEN 0 ELSE sl.qty END) AS usable
  FROM inv_stock_levels sl JOIN inv_locations l ON l.id = sl.location_id JOIN inv_warehouses w ON w.id = l.warehouse_id LEFT JOIN inv_lots lt ON lt.id = sl.lot_id
  WHERE sl.company_id = $1 AND NOT w.is_transit AND w.deleted_at IS NULL AND ($2::uuid IS NULL OR sl.product_id = $2) AND ($3::uuid IS NULL OR l.warehouse_id = $3)
  GROUP BY l.warehouse_id, sl.product_id, sl.lot_id`;
const RESERVED_SQL = `SELECT warehouse_id, product_id, lot_id, sum(qty - fulfilled_qty) AS reserved FROM inv_reservations
  WHERE company_id = $1 AND status = 'active' AND (expires_on IS NULL OR expires_on >= CURRENT_DATE) AND ($2::uuid IS NULL OR product_id = $2) AND ($3::uuid IS NULL OR warehouse_id = $3)
  GROUP BY warehouse_id, product_id, lot_id`;

export interface ReserveInput { productId: string; warehouseId: string; qty: string; uomId?: string | null; lotId?: string | null; sourceType?: string | null; sourceId?: string | null; reference?: string | null; expiresOn?: string | null }

@Injectable()
export class AvailabilityService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly catalog: CatalogService, private readonly inv: InvService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }

  /** On hand, usable, reserved and available-to-promise per product and warehouse. */
  async availability(companyId: string, f: { productId?: string; warehouseId?: string }) {
    const [stock, res, meta, transit] = await Promise.all([
      this.q(USABLE_SQL, [companyId, f.productId ?? null, f.warehouseId ?? null]),
      this.q(RESERVED_SQL, [companyId, f.productId ?? null, f.warehouseId ?? null]),
      this.q(`SELECT p.id AS product_id, p.sku, p.name, w.id AS warehouse_id, w.code AS warehouse_code FROM md_products p CROSS JOIN inv_warehouses w WHERE p.company_id = $1 AND w.company_id = $1`, [companyId]),
      this.q(`SELECT sl.product_id, sum(sl.qty) AS qty FROM inv_stock_levels sl JOIN inv_locations l ON l.id = sl.location_id JOIN inv_warehouses w ON w.id = l.warehouse_id WHERE sl.company_id = $1 AND w.is_transit GROUP BY sl.product_id`, [companyId]),
    ]);
    const key = (p: string, w: string) => `${p}|${w}`;
    const rows = new Map<string, { product_id: string; warehouse_id: string; on_hand: Decimal; usable: Decimal; reserved: Decimal }>();
    const get = (p: string, w: string) => { const k = key(p, w); let r = rows.get(k); if (!r) { r = { product_id: p, warehouse_id: w, on_hand: new Decimal(0), usable: new Decimal(0), reserved: new Decimal(0) }; rows.set(k, r); } return r; };
    for (const s of stock) { const r = get(s.product_id, s.warehouse_id); r.on_hand = r.on_hand.plus(s.on_hand); r.usable = r.usable.plus(s.usable); }
    for (const x of res) get(x.product_id, x.warehouse_id).reserved = get(x.product_id, x.warehouse_id).reserved.plus(x.reserved);
    const info = new Map(meta.map((m) => [key(m.product_id, m.warehouse_id), m]));
    const tr = new Map(transit.map((t) => [t.product_id as string, t.qty as string]));
    return [...rows.values()].filter((r) => !r.on_hand.isZero() || !r.reserved.isZero()).map((r) => {
      const m = info.get(key(r.product_id, r.warehouse_id));
      return { product_id: r.product_id, sku: m?.sku, name: m?.name, warehouse_id: r.warehouse_id, warehouse_code: m?.warehouse_code, on_hand: r.on_hand.toFixed(), quarantined_or_expired: r.on_hand.minus(r.usable).toFixed(), reserved: r.reserved.toFixed(), available: available(r.usable.toFixed(), r.reserved.toFixed()), in_transit_company_wide: tr.get(r.product_id) ?? '0' };
    }).sort((a, b) => String(a.sku).localeCompare(String(b.sku)) || String(a.warehouse_code).localeCompare(String(b.warehouse_code)));
  }

  // ---- reservations ---------------------------------------------------------------------------
  async reserve(companyId: string, user: AuthUser, i: ReserveInput) {
    const p = (await this.q('SELECT base_uom_id, type FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.productId, companyId]))[0];
    if (!p) throw new NotFoundException('Product not found');
    if (p.type !== 'goods') throw new BadRequestException('Only goods can be reserved');
    const w = (await this.q('SELECT is_transit, status FROM inv_warehouses WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.warehouseId, companyId]))[0];
    if (!w || w.is_transit || w.status !== 'active') throw new BadRequestException('Reservations need an active, non-transit warehouse');
    let qty = i.qty;
    if (i.uomId && i.uomId !== p.base_uom_id) qty = (await this.catalog.convert(companyId, { qty, from: i.uomId, to: p.base_uom_id, productId: i.productId })).qty;
    if (!fitsScale(qty) || new Decimal(qty).lte(0)) throw new BadRequestException('Quantity must be positive with at most 6 decimals');
    if (i.lotId) {
      const lot = await this.q('SELECT 1 FROM inv_lots WHERE id = $1 AND product_id = $2 AND company_id = $3', [i.lotId, i.productId, companyId]);
      if (!lot.length) throw new NotFoundException('Lot not found');
    }
    const id = uuidv7();
    await this.tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`inv-res:${i.productId}:${i.warehouseId}`]);
      const stock = (await c.query(USABLE_SQL, [companyId, i.productId, i.warehouseId])).rows;
      const res = (await c.query(RESERVED_SQL, [companyId, i.productId, i.warehouseId])).rows;
      const sum = (rows: Record<string, string>[], k: string, lot?: string | null) => rows.filter((r) => lot === undefined || r.lot_id === lot).reduce((a, r) => a.plus(r[k]!), new Decimal(0));
      const avail = new Decimal(available(sum(stock, 'usable').toFixed(), sum(res, 'reserved').toFixed()));
      if (new Decimal(qty).gt(avail)) throw new ConflictException(`Only ${avail.toFixed()} available to reserve`);
      if (i.lotId) {
        const lotAvail = new Decimal(available(sum(stock, 'usable', i.lotId).toFixed(), sum(res, 'reserved', i.lotId).toFixed()));
        if (new Decimal(qty).gt(lotAvail)) throw new ConflictException(`Only ${lotAvail.toFixed()} available in that lot`);
      }
      await c.query('INSERT INTO inv_reservations (id, company_id, product_id, warehouse_id, lot_id, qty, source_type, source_id, reference, expires_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [id, companyId, i.productId, i.warehouseId, i.lotId ?? null, qty, i.sourceType ?? null, i.sourceId ?? null, i.reference ?? null, i.expiresOn ?? null, user.id]);
      await this.audit.record({ entity: 'inv_reservation', entityId: id, action: 'reserve', after: { ...i, qty }, companyId }, c);
    });
    return this.getReservation(companyId, id);
  }

  async getReservation(companyId: string, id: string) {
    const r = (await this.list(companyId, {})).find((x) => x.id === id);
    if (!r) throw new NotFoundException('Reservation not found');
    return r;
  }
  list(companyId: string, f: { status?: string; productId?: string; sourceType?: string; sourceId?: string }) {
    return this.q(`SELECT r.id, r.product_id, p.sku, p.name AS product_name, r.warehouse_id, w.code AS warehouse_code, r.lot_id, lt.lot_no, r.qty, r.fulfilled_qty, (r.qty - r.fulfilled_qty) AS remaining,
        r.status, r.source_type, r.source_id, r.reference, r.expires_on, r.created_at,
        (r.status = 'active' AND r.expires_on IS NOT NULL AND r.expires_on < CURRENT_DATE) AS is_expired
      FROM inv_reservations r JOIN md_products p ON p.id = r.product_id JOIN inv_warehouses w ON w.id = r.warehouse_id LEFT JOIN inv_lots lt ON lt.id = r.lot_id
      WHERE r.company_id = $1 AND ($2::text IS NULL OR r.status = $2) AND ($3::uuid IS NULL OR r.product_id = $3) AND ($4::text IS NULL OR r.source_type = $4) AND ($5::uuid IS NULL OR r.source_id = $5)
      ORDER BY r.created_at DESC LIMIT 500`, [companyId, f.status ?? null, f.productId ?? null, f.sourceType ?? null, f.sourceId ?? null]);
  }

  async release(companyId: string, id: string, qty?: string) {
    await this.tx(async (c) => {
      const r = (await c.query(`SELECT qty, fulfilled_qty, status FROM inv_reservations WHERE id = $1 AND company_id = $2 FOR UPDATE`, [id, companyId])).rows[0];
      if (!r) throw new NotFoundException('Reservation not found');
      if (r.status !== 'active') throw new ConflictException(`The reservation is ${r.status}`);
      const remaining = new Decimal(r.qty).minus(r.fulfilled_qty);
      if (qty === undefined || new Decimal(qty).gte(remaining)) {
        await c.query(`UPDATE inv_reservations SET status = 'released', updated_at = now() WHERE id = $1`, [id]);
      } else {
        if (new Decimal(qty).lte(0)) throw new BadRequestException('Quantity must be positive');
        await c.query('UPDATE inv_reservations SET qty = qty - $2, updated_at = now() WHERE id = $1', [id, qty]);
      }
      await this.audit.record({ entity: 'inv_reservation', entityId: id, action: 'release', after: { qty: qty ?? remaining.toFixed() }, companyId }, c);
    });
    return this.getReservation(companyId, id);
  }

  /** Marks active reservations past their expiry date as expired. */
  async expire(companyId: string) {
    const r = await this.pool.query(`UPDATE inv_reservations SET status = 'expired', updated_at = now() WHERE company_id = $1 AND status = 'active' AND expires_on < CURRENT_DATE`, [companyId]);
    return { expired: r.rowCount ?? 0 };
  }

  /** Issues reserved stock: the reservation is consumed first, then the issue is posted, so the unreserved-stock guard sees the reduced promise. */
  async fulfill(companyId: string, user: AuthUser, id: string, i: { locationId: string; qty?: string; date: string; lotId?: string | null; lotNo?: string | null; serials?: string[] | null }) {
    const res = await this.tx(async (c) => {
      const r = (await c.query(`SELECT product_id, warehouse_id, lot_id, qty, fulfilled_qty, status, expires_on FROM inv_reservations WHERE id = $1 AND company_id = $2 FOR UPDATE`, [id, companyId])).rows[0];
      if (!r) throw new NotFoundException('Reservation not found');
      if (r.status !== 'active') throw new ConflictException(`The reservation is ${r.status}`);
      const remaining = new Decimal(r.qty).minus(r.fulfilled_qty);
      const q = new Decimal(i.qty ?? remaining.toFixed());
      if (q.lte(0) || !fitsScale(q.toFixed())) throw new BadRequestException('Quantity must be positive with at most 6 decimals');
      if (q.gt(remaining)) throw new BadRequestException(`Only ${remaining.toFixed()} remains reserved`);
      const loc = (await c.query('SELECT warehouse_id FROM inv_locations WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.locationId, companyId])).rows[0];
      if (!loc || loc.warehouse_id !== r.warehouse_id) throw new BadRequestException('The location must belong to the reservation\'s warehouse');
      if (r.lot_id && ((i.lotId && i.lotId !== r.lot_id) || (!i.lotId && !i.lotNo))) { i = { ...i, lotId: r.lot_id, lotNo: null }; }
      const done = new Decimal(r.fulfilled_qty).plus(q);
      await c.query(`UPDATE inv_reservations SET fulfilled_qty = $2, status = CASE WHEN $2 >= qty THEN 'fulfilled' ELSE status END, updated_at = now() WHERE id = $1`, [id, done.toFixed()]);
      const moveIds = await this.inv.applyMoves(c, companyId, user, 'ISSUE', i.date, `Reservation ${id.slice(0, 8)} fulfilled`, { type: 'inv_reservation', id }, [{ productId: r.product_id, variantId: null, locationId: i.locationId, qty: q.neg().toFixed(), lot: { lotId: i.lotId, lotNo: i.lotNo }, serialNos: i.serials?.length ? i.serials : null }], false);
      await this.audit.record({ entity: 'inv_reservation', entityId: id, action: 'fulfill', after: { qty: q.toFixed(), moveIds }, companyId }, c);
      return { moveIds };
    });
    return { ...res, reservation: await this.getReservation(companyId, id) };
  }
}
