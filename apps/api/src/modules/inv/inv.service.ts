import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { CatalogService } from '../masterdata/catalog.service';
import { NumberingService } from '../platform/numbering.service';
import { applyReceipt, fitsScale, SYSTEM_MOVEMENT_TYPES, signedQty, type Direction } from './inv-rules';

const dup = (e: unknown, msg: string): never => { if ((e as { code?: string }).code === '23505') throw new ConflictException(msg); throw e; };

export interface MoveLineIn { productId: string; variantId?: string | null; locationId: string; qty: string; uomId?: string | null }
export interface MoveIn { movementType: string; date: string; memo?: string | null; sourceType?: string | null; sourceId?: string | null; lines: MoveLineIn[] }
interface Posted { productId: string; variantId: string | null; locationId: string; qty: string }

@Injectable()
export class InvService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly catalog: CatalogService, private readonly numbering: NumberingService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }

  // ---- movement types ---------------------------------------------------------------
  async listTypes(companyId: string) {
    await this.ensureTypes(companyId, this.pool);
    return this.q('SELECT id, code, name, direction, is_system, status FROM inv_movement_types WHERE company_id = $1 ORDER BY is_system DESC, code', [companyId]);
  }
  private async ensureTypes(companyId: string, c: Pool | PoolClient) {
    for (const t of SYSTEM_MOVEMENT_TYPES) await c.query('INSERT INTO inv_movement_types (id, company_id, code, name, direction, is_system) VALUES ($1,$2,$3,$4,$5,true) ON CONFLICT (company_id, code) DO NOTHING', [uuidv7(), companyId, t.code, t.name, t.direction]);
  }
  async createType(companyId: string, i: { code: string; name: string; direction: 'in' | 'out' | 'adjust' }) {
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO inv_movement_types (id, company_id, code, name, direction) VALUES ($1,$2,$3,$4,$5)', [id, companyId, i.code.toUpperCase(), i.name, i.direction]); }
    catch (e) { dup(e, 'A movement type with that code already exists'); }
    await this.audit.record({ entity: 'inv_movement_type', entityId: id, action: 'create', after: i, companyId });
    return (await this.q('SELECT id, code, name, direction, is_system, status FROM inv_movement_types WHERE id = $1', [id]))[0];
  }
  async setTypeStatus(companyId: string, id: string, status: 'active' | 'inactive') {
    const r = await this.pool.query('UPDATE inv_movement_types SET status = $3 WHERE id = $1 AND company_id = $2 AND NOT is_system', [id, companyId, status]);
    if (!r.rowCount) throw new BadRequestException('Movement type not found or is a system type');
    return { id, status };
  }

  // ---- warehouses ---------------------------------------------------------------------
  listWarehouses(companyId: string) {
    return this.q(`SELECT w.id, w.code, w.name, w.address, w.allow_negative, w.is_transit, w.status, w.version,
        (SELECT count(*)::int FROM inv_locations l WHERE l.warehouse_id = w.id AND l.deleted_at IS NULL) AS location_count
      FROM inv_warehouses w WHERE w.company_id = $1 AND w.deleted_at IS NULL ORDER BY w.is_transit, w.code`, [companyId]);
  }
  async createWarehouse(companyId: string, i: { code: string; name: string; address?: Record<string, string>; allowNegative?: boolean }) {
    const id = uuidv7();
    await this.tx(async (c) => {
      try { await c.query('INSERT INTO inv_warehouses (id, company_id, code, name, address, allow_negative) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, i.code.toUpperCase(), i.name, i.address ?? {}, i.allowNegative ?? false]); }
      catch (e) { dup(e, 'A warehouse with that code already exists'); }
      // every warehouse starts with a default storage location
      await c.query(`INSERT INTO inv_locations (id, company_id, warehouse_id, code, name, kind) VALUES ($1,$2,$3,'MAIN','Main storage','zone')`, [uuidv7(), companyId, id]);
      await this.audit.record({ entity: 'inv_warehouse', entityId: id, action: 'create', after: i, companyId }, c);
    });
    return this.getWarehouse(companyId, id);
  }
  async getWarehouse(companyId: string, id: string) {
    const w = (await this.listWarehouses(companyId)).find((x) => x.id === id);
    if (!w) throw new NotFoundException('Warehouse not found');
    return w;
  }
  async updateWarehouse(companyId: string, id: string, i: { name?: string; address?: Record<string, string>; allowNegative?: boolean; status?: 'active' | 'inactive'; version: number }) {
    const w = await this.getWarehouse(companyId, id);
    if (w.is_transit) throw new BadRequestException('The in-transit warehouse is managed by the system');
    if (i.status === 'inactive') {
      const s = await this.q('SELECT 1 FROM inv_stock_levels sl JOIN inv_locations l ON l.id = sl.location_id WHERE l.warehouse_id = $1 AND sl.qty <> 0 LIMIT 1', [id]);
      if (s.length) throw new ConflictException('Cannot deactivate a warehouse that still holds stock');
    }
    const r = await this.pool.query(`UPDATE inv_warehouses SET name = COALESCE($3, name), address = COALESCE($4, address), allow_negative = COALESCE($5, allow_negative), status = COALESCE($6, status), version = version + 1, updated_at = now()
      WHERE id = $1 AND company_id = $2 AND version = $7`, [id, companyId, i.name ?? null, i.address ?? null, i.allowNegative ?? null, i.status ?? null, i.version]);
    if (!r.rowCount) throw new ConflictException('The warehouse was changed by someone else');
    await this.audit.record({ entity: 'inv_warehouse', entityId: id, action: 'update', before: w, after: i, companyId });
    return this.getWarehouse(companyId, id);
  }

  // ---- locations ----------------------------------------------------------------------
  listLocations(companyId: string, warehouseId?: string) {
    return this.q(`SELECT l.id, l.warehouse_id, w.code AS warehouse_code, l.parent_id, l.code, l.name, l.kind, l.is_storable, l.status, l.version
      FROM inv_locations l JOIN inv_warehouses w ON w.id = l.warehouse_id
      WHERE l.company_id = $1 AND l.deleted_at IS NULL AND ($2::uuid IS NULL OR l.warehouse_id = $2) ORDER BY w.code, l.code`, [companyId, warehouseId ?? null]);
  }
  async createLocation(companyId: string, i: { warehouseId: string; parentId?: string | null; code: string; name: string; kind?: string; isStorable?: boolean }) {
    const w = (await this.q('SELECT is_transit FROM inv_warehouses WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.warehouseId, companyId]))[0];
    if (!w) throw new NotFoundException('Warehouse not found');
    if (w.is_transit) throw new BadRequestException('Locations cannot be added to the in-transit warehouse');
    if (i.parentId) {
      const p = (await this.q('SELECT warehouse_id FROM inv_locations WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.parentId, companyId]))[0];
      if (!p || p.warehouse_id !== i.warehouseId) throw new BadRequestException('The parent location must belong to the same warehouse');
    }
    if (i.kind === 'transit') throw new BadRequestException('Transit locations are managed by the system');
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO inv_locations (id, company_id, warehouse_id, parent_id, code, name, kind, is_storable) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, i.warehouseId, i.parentId ?? null, i.code.toUpperCase(), i.name, i.kind ?? 'bin', i.isStorable ?? true]); }
    catch (e) { dup(e, 'A location with that code already exists in the warehouse'); }
    await this.audit.record({ entity: 'inv_location', entityId: id, action: 'create', after: i, companyId });
    return (await this.listLocations(companyId, i.warehouseId)).find((l) => l.id === id);
  }
  async updateLocation(companyId: string, id: string, i: { name?: string; isStorable?: boolean; status?: 'active' | 'inactive'; version: number }) {
    if (i.status === 'inactive') {
      const s = await this.q('SELECT 1 FROM inv_stock_levels WHERE location_id = $1 AND qty <> 0 LIMIT 1', [id]);
      if (s.length) throw new ConflictException('Cannot deactivate a location that still holds stock');
    }
    const r = await this.pool.query(`UPDATE inv_locations SET name = COALESCE($3, name), is_storable = COALESCE($4, is_storable), status = COALESCE($5, status), version = version + 1, updated_at = now()
      WHERE id = $1 AND company_id = $2 AND version = $6 AND deleted_at IS NULL AND kind <> 'transit'`, [id, companyId, i.name ?? null, i.isStorable ?? null, i.status ?? null, i.version]);
    if (!r.rowCount) throw new ConflictException('Location not found, system-managed, or changed by someone else');
    await this.audit.record({ entity: 'inv_location', entityId: id, action: 'update', after: i, companyId });
    return (await this.listLocations(companyId)).find((l) => l.id === id);
  }

  private async transitLocation(companyId: string, c: PoolClient): Promise<string> {
    const f = (await c.query(`SELECT l.id FROM inv_locations l JOIN inv_warehouses w ON w.id = l.warehouse_id WHERE l.company_id = $1 AND w.is_transit AND l.kind = 'transit' AND l.deleted_at IS NULL`, [companyId])).rows[0];
    if (f) return f.id as string;
    const wid = uuidv7(), lid = uuidv7();
    await c.query(`INSERT INTO inv_warehouses (id, company_id, code, name, is_transit, allow_negative) VALUES ($1,$2,'TRANSIT','In transit',true,false)`, [wid, companyId]);
    await c.query(`INSERT INTO inv_locations (id, company_id, warehouse_id, code, name, kind) VALUES ($1,$2,$3,'TRANSIT','In transit','transit')`, [lid, companyId, wid]);
    return lid;
  }

  // ---- stock ledger ---------------------------------------------------------------------
  /** Posts ledger rows and updates levels atomically inside the caller's transaction. */
  private async applyMoves(c: PoolClient, companyId: string, user: AuthUser | null, typeCode: string, date: string, memo: string | null, src: { type?: string | null; id?: string | null }, rows: Posted[], allowTransit: boolean) {
    const type = (await c.query('SELECT id FROM inv_movement_types WHERE company_id = $1 AND code = $2', [companyId, typeCode])).rows[0];
    if (!type) throw new NotFoundException('Movement type not found');
    const ids: string[] = [];
    for (const r of rows) {
      const loc = (await c.query(`SELECT l.status, l.is_storable, l.kind, w.status AS wh_status, w.allow_negative, w.is_transit FROM inv_locations l JOIN inv_warehouses w ON w.id = l.warehouse_id
        WHERE l.id = $1 AND l.company_id = $2 AND l.deleted_at IS NULL AND w.deleted_at IS NULL`, [r.locationId, companyId])).rows[0];
      if (!loc) throw new NotFoundException('Location not found');
      if (loc.is_transit && !allowTransit) throw new BadRequestException('Stock in transit can only be moved by transfers');
      if (!loc.is_transit && (loc.status !== 'active' || loc.wh_status !== 'active')) throw new BadRequestException('The location or its warehouse is inactive');
      if (!loc.is_transit && !loc.is_storable) throw new BadRequestException('The location does not store stock');
      const lvl = (await c.query(`INSERT INTO inv_stock_levels (company_id, product_id, variant_id, location_id, qty) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (company_id, product_id, (COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)), location_id) DO UPDATE SET qty = inv_stock_levels.qty + EXCLUDED.qty, updated_at = now() RETURNING qty`,
        [companyId, r.productId, r.variantId, r.locationId, r.qty])).rows[0];
      if (new Decimal(lvl.qty).lt(0) && !loc.allow_negative) throw new ConflictException(`Insufficient stock: this movement would leave ${new Decimal(lvl.qty).toFixed()} on hand`);
      const id = uuidv7();
      await c.query(`INSERT INTO inv_stock_moves (id, company_id, movement_type_id, product_id, variant_id, location_id, qty, move_date, source_type, source_id, memo, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [id, companyId, type.id, r.productId, r.variantId, r.locationId, r.qty, date, src.type ?? null, src.id ?? null, memo, user?.id ?? null]);
      ids.push(id);
    }
    return ids;
  }

  /** Validates product/variant and converts the input quantity to the product's base unit. */
  private async baseLine(companyId: string, l: MoveLineIn, cache: Map<string, { base: string; type: string }>): Promise<{ productId: string; variantId: string | null; locationId: string; qty: string }> {
    let p = cache.get(l.productId);
    if (!p) {
      const r = (await this.q('SELECT base_uom_id, type FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [l.productId, companyId]))[0];
      if (!r) throw new NotFoundException('Product not found');
      p = { base: r.base_uom_id as string, type: r.type as string }; cache.set(l.productId, p);
    }
    if (p.type !== 'goods') throw new BadRequestException('Only products of type "goods" are stocked');
    if (l.variantId) {
      const v = await this.q('SELECT 1 FROM md_product_variants WHERE id = $1 AND product_id = $2', [l.variantId, l.productId]);
      if (!v.length) throw new BadRequestException('The variant does not belong to the product');
    }
    let qty = l.qty;
    if (l.uomId && l.uomId !== p.base) qty = (await this.catalog.convert(companyId, { qty, from: l.uomId, to: p.base, productId: l.productId })).qty;
    if (!fitsScale(qty)) throw new BadRequestException('Quantity has more than 6 decimals after unit conversion');
    return { productId: l.productId, variantId: l.variantId ?? null, locationId: l.locationId, qty };
  }

  async postMove(companyId: string, user: AuthUser, i: MoveIn) {
    await this.ensureTypes(companyId, this.pool);
    const t = (await this.q('SELECT direction, status FROM inv_movement_types WHERE company_id = $1 AND code = $2', [companyId, i.movementType.toUpperCase()]))[0];
    if (!t) throw new NotFoundException('Movement type not found');
    if (t.status !== 'active') throw new BadRequestException('The movement type is inactive');
    const cache = new Map<string, { base: string; type: string }>();
    const rows: Posted[] = [];
    for (const l of i.lines) {
      const b = await this.baseLine(companyId, l, cache);
      const s = signedQty(t.direction as Direction, b.qty);
      if ('error' in s) throw new BadRequestException(s.error);
      rows.push({ ...b, qty: s.qty });
    }
    return this.tx(async (c) => {
      const ids = await this.applyMoves(c, companyId, user, i.movementType.toUpperCase(), i.date, i.memo ?? null, { type: i.sourceType, id: i.sourceId }, rows, false);
      await this.audit.record({ entity: 'inv_move', entityId: ids[0]!, action: 'post', after: { type: i.movementType, date: i.date, lines: rows.length }, companyId }, c);
      return { moveIds: ids, lines: rows };
    });
  }

  listMoves(companyId: string, f: { productId?: string; locationId?: string; warehouseId?: string; from?: string; to?: string; limit?: number }) {
    return this.q(`SELECT m.id, m.move_no, m.move_date, t.code AS movement_type, p.sku, p.name AS product_name, m.product_id, m.variant_id, m.location_id, l.code AS location_code, w.code AS warehouse_code, m.qty, m.source_type, m.source_id, m.memo, m.created_at
      FROM inv_stock_moves m JOIN inv_movement_types t ON t.id = m.movement_type_id JOIN md_products p ON p.id = m.product_id JOIN inv_locations l ON l.id = m.location_id JOIN inv_warehouses w ON w.id = l.warehouse_id
      WHERE m.company_id = $1 AND ($2::uuid IS NULL OR m.product_id = $2) AND ($3::uuid IS NULL OR m.location_id = $3) AND ($4::uuid IS NULL OR l.warehouse_id = $4)
        AND ($5::date IS NULL OR m.move_date >= $5) AND ($6::date IS NULL OR m.move_date <= $6)
      ORDER BY m.move_no DESC LIMIT $7`, [companyId, f.productId ?? null, f.locationId ?? null, f.warehouseId ?? null, f.from ?? null, f.to ?? null, Math.min(f.limit ?? 200, 1000)]);
  }

  stockLevels(companyId: string, f: { productId?: string; warehouseId?: string; locationId?: string; includeZero?: boolean }) {
    return this.q(`SELECT sl.product_id, p.sku, p.name AS product_name, sl.variant_id, sl.location_id, l.code AS location_code, w.id AS warehouse_id, w.code AS warehouse_code, w.is_transit, sl.qty, u.code AS uom
      FROM inv_stock_levels sl JOIN md_products p ON p.id = sl.product_id JOIN md_uoms u ON u.id = p.base_uom_id JOIN inv_locations l ON l.id = sl.location_id JOIN inv_warehouses w ON w.id = l.warehouse_id
      WHERE sl.company_id = $1 AND ($2::uuid IS NULL OR sl.product_id = $2) AND ($3::uuid IS NULL OR w.id = $3) AND ($4::uuid IS NULL OR sl.location_id = $4) AND ($5 OR sl.qty <> 0)
      ORDER BY p.sku, w.code, l.code`, [companyId, f.productId ?? null, f.warehouseId ?? null, f.locationId ?? null, f.includeZero ?? false]);
  }

  /** Per-product totals and quantity per warehouse (the in-transit warehouse shows as its own column). */
  async stockSummary(companyId: string) {
    const rows = await this.stockLevels(companyId, {});
    const by = new Map<string, { productId: string; sku: string; name: string; uom: string; total: Decimal; byWarehouse: Record<string, string> }>();
    type Row = { product_id: string; sku: string; product_name: string; uom: string; warehouse_code: string; qty: string };
    for (const r of rows as Row[]) {
      const e = by.get(r.product_id) ?? { productId: r.product_id, sku: r.sku, name: r.product_name, uom: r.uom, total: new Decimal(0), byWarehouse: {} };
      e.total = e.total.plus(r.qty);
      e.byWarehouse[r.warehouse_code] = new Decimal(e.byWarehouse[r.warehouse_code] ?? 0).plus(r.qty).toFixed();
      by.set(r.product_id, e);
    }
    return [...by.values()].map((e) => ({ ...e, total: e.total.toFixed() }));
  }

  // ---- transfers ------------------------------------------------------------------------
  private async nextNumber(companyId: string, date: string) {
    try { return await this.numbering.allocate(companyId, 'INV_TRF', date); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'INV_TRF', format: 'TRF-{YYYY}-{N:6}', reset: 'yearly', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'INV_TRF', date);
    }
  }
  async createTransfer(companyId: string, user: AuthUser, i: { fromWarehouseId: string; toWarehouseId: string; memo?: string | null; lines: { productId: string; variantId?: string | null; qty: string; uomId?: string | null; fromLocationId?: string; toLocationId?: string }[] }) {
    if (i.fromWarehouseId === i.toWarehouseId) throw new BadRequestException('The source and destination warehouses must differ');
    const whs = await this.q('SELECT id, is_transit, status FROM inv_warehouses WHERE company_id = $1 AND id = ANY($2) AND deleted_at IS NULL', [companyId, [i.fromWarehouseId, i.toWarehouseId]]);
    if (whs.length !== 2) throw new NotFoundException('Warehouse not found');
    if (whs.some((w) => w.is_transit || w.status !== 'active')) throw new BadRequestException('Both warehouses must be active, non-transit warehouses');
    const defLoc = async (wid: string) => (await this.q(`SELECT id FROM inv_locations WHERE warehouse_id = $1 AND deleted_at IS NULL AND status = 'active' AND is_storable ORDER BY (code = 'MAIN') DESC, code LIMIT 1`, [wid]))[0]?.id as string | undefined;
    const fromDef = await defLoc(i.fromWarehouseId), toDef = await defLoc(i.toWarehouseId);
    const cache = new Map<string, { base: string; type: string }>();
    const lines: { productId: string; variantId: string | null; qty: string; from: string; to: string }[] = [];
    for (const l of i.lines) {
      const from = l.fromLocationId ?? fromDef, to = l.toLocationId ?? toDef;
      if (!from || !to) throw new BadRequestException('The warehouse has no storable location');
      const b = await this.baseLine(companyId, { productId: l.productId, variantId: l.variantId, locationId: from, qty: l.qty, uomId: l.uomId }, cache);
      if (new Decimal(b.qty).lte(0)) throw new BadRequestException('Transfer quantities must be positive');
      const lc = await this.q('SELECT warehouse_id, location_id FROM (SELECT warehouse_id, id AS location_id FROM inv_locations WHERE company_id = $1 AND id = ANY($2) AND deleted_at IS NULL) x', [companyId, [from, to]]);
      if (!lc.some((x) => x.location_id === from && x.warehouse_id === i.fromWarehouseId) || !lc.some((x) => x.location_id === to && x.warehouse_id === i.toWarehouseId)) throw new BadRequestException('A line location does not belong to its warehouse');
      lines.push({ productId: b.productId, variantId: b.variantId, qty: b.qty, from, to });
    }
    const id = uuidv7();
    const number = await this.nextNumber(companyId, new Date().toISOString().slice(0, 10));
    await this.tx(async (c) => {
      await c.query('INSERT INTO inv_transfers (id, company_id, number, from_warehouse_id, to_warehouse_id, memo, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, number, i.fromWarehouseId, i.toWarehouseId, i.memo ?? null, user.id]);
      let n = 1;
      for (const l of lines) await c.query('INSERT INTO inv_transfer_lines (id, transfer_id, company_id, line_no, product_id, variant_id, qty, from_location_id, to_location_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [uuidv7(), id, companyId, n++, l.productId, l.variantId, l.qty, l.from, l.to]);
      await this.audit.record({ entity: 'inv_transfer', entityId: id, action: 'create', after: { number, lines: lines.length }, companyId }, c);
    });
    return this.getTransfer(companyId, id);
  }
  listTransfers(companyId: string, status?: string) {
    return this.q(`SELECT t.id, t.number, t.status, fw.code AS from_warehouse, tw.code AS to_warehouse, t.memo, t.shipped_at, t.received_at, t.created_at, (SELECT count(*)::int FROM inv_transfer_lines l WHERE l.transfer_id = t.id) AS line_count
      FROM inv_transfers t JOIN inv_warehouses fw ON fw.id = t.from_warehouse_id JOIN inv_warehouses tw ON tw.id = t.to_warehouse_id
      WHERE t.company_id = $1 AND ($2::text IS NULL OR t.status = $2) ORDER BY t.created_at DESC LIMIT 500`, [companyId, status ?? null]);
  }
  async getTransfer(companyId: string, id: string) {
    const t = (await this.q(`SELECT t.id, t.number, t.status, t.from_warehouse_id, t.to_warehouse_id, fw.code AS from_warehouse, tw.code AS to_warehouse, t.memo, t.shipped_at, t.received_at, t.version
      FROM inv_transfers t JOIN inv_warehouses fw ON fw.id = t.from_warehouse_id JOIN inv_warehouses tw ON tw.id = t.to_warehouse_id WHERE t.id = $1 AND t.company_id = $2`, [id, companyId]))[0];
    if (!t) throw new NotFoundException('Transfer not found');
    t.lines = await this.q(`SELECT l.id, l.line_no, l.product_id, p.sku, p.name AS product_name, l.variant_id, l.qty, l.received_qty, l.from_location_id, fl.code AS from_location, l.to_location_id, tl.code AS to_location
      FROM inv_transfer_lines l JOIN md_products p ON p.id = l.product_id JOIN inv_locations fl ON fl.id = l.from_location_id JOIN inv_locations tl ON tl.id = l.to_location_id WHERE l.transfer_id = $1 ORDER BY l.line_no`, [id]);
    return t;
  }
  private async lockTransfer(c: PoolClient, companyId: string, id: string, expect: string) {
    const t = (await c.query('SELECT id, number, status FROM inv_transfers WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId])).rows[0];
    if (!t) throw new NotFoundException('Transfer not found');
    if (t.status !== expect) throw new ConflictException(`The transfer is ${t.status}; expected ${expect}`);
    return t as { id: string; number: string; status: string };
  }

  async shipTransfer(companyId: string, user: AuthUser, id: string, date?: string) {
    const d = date ?? new Date().toISOString().slice(0, 10);
    await this.tx(async (c) => {
      const t = await this.lockTransfer(c, companyId, id, 'draft');
      await this.ensureTypes(companyId, c);
      const transit = await this.transitLocation(companyId, c);
      const lines = (await c.query('SELECT product_id, variant_id, qty, from_location_id FROM inv_transfer_lines WHERE transfer_id = $1 ORDER BY line_no', [id])).rows;
      const src = { type: 'inv_transfer', id };
      await this.applyMoves(c, companyId, user, 'TRANSFER_OUT', d, `Transfer ${t.number} shipped`, src, lines.map((l) => ({ productId: l.product_id, variantId: l.variant_id, locationId: l.from_location_id, qty: new Decimal(l.qty).neg().toFixed() })), false);
      await this.applyMoves(c, companyId, user, 'TRANSFER_IN', d, `Transfer ${t.number} in transit`, src, lines.map((l) => ({ productId: l.product_id, variantId: l.variant_id, locationId: transit, qty: new Decimal(l.qty).toFixed() })), true);
      await c.query(`UPDATE inv_transfers SET status = 'in_transit', shipped_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: 'inv_transfer', entityId: id, action: 'ship', companyId }, c);
    });
    return this.getTransfer(companyId, id);
  }

  async receiveTransfer(companyId: string, user: AuthUser, id: string, i: { date?: string; lines?: { lineId: string; qty: string }[] }) {
    const d = i.date ?? new Date().toISOString().slice(0, 10);
    await this.tx(async (c) => {
      const t = await this.lockTransfer(c, companyId, id, 'in_transit');
      const transit = await this.transitLocation(companyId, c);
      const lines = (await c.query('SELECT id, product_id, variant_id, qty, received_qty, to_location_id FROM inv_transfer_lines WHERE transfer_id = $1 ORDER BY line_no', [id])).rows;
      const receipts = new Map<string, string>();
      if (i.lines) { for (const r of i.lines) { if (!lines.some((l) => l.id === r.lineId)) throw new BadRequestException('Unknown transfer line'); if (!fitsScale(r.qty)) throw new BadRequestException('Quantity has more than 6 decimals'); receipts.set(r.lineId, r.qty); } }
      else for (const l of lines) receipts.set(l.id, new Decimal(l.qty).minus(l.received_qty).toFixed());
      const res = applyReceipt(lines.map((l) => ({ id: l.id, qty: new Decimal(l.qty).toFixed(), receivedQty: new Decimal(l.received_qty).toFixed() })), receipts);
      if (res.error) throw new BadRequestException(res.error);
      const src = { type: 'inv_transfer', id };
      const todo = lines.filter((l) => new Decimal(receipts.get(l.id) ?? 0).gt(0));
      if (!todo.length) throw new BadRequestException('Nothing to receive');
      await this.applyMoves(c, companyId, user, 'TRANSFER_OUT', d, `Transfer ${t.number} leaves transit`, src, todo.map((l) => ({ productId: l.product_id, variantId: l.variant_id, locationId: transit, qty: new Decimal(receipts.get(l.id)!).neg().toFixed() })), true);
      await this.applyMoves(c, companyId, user, 'TRANSFER_IN', d, `Transfer ${t.number} received`, src, todo.map((l) => ({ productId: l.product_id, variantId: l.variant_id, locationId: l.to_location_id, qty: new Decimal(receipts.get(l.id)!).toFixed() })), false);
      for (const l of res.lines) await c.query('UPDATE inv_transfer_lines SET received_qty = $2 WHERE id = $1', [l.id, l.receivedQty]);
      if (res.complete) await c.query(`UPDATE inv_transfers SET status = 'received', received_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: 'inv_transfer', entityId: id, action: res.complete ? 'receive' : 'receive_partial', after: { lines: todo.length }, companyId }, c);
    });
    return this.getTransfer(companyId, id);
  }

  /** Cancels a draft, or an in-transit transfer by returning the not-yet-received stock to its source locations. */
  async cancelTransfer(companyId: string, user: AuthUser, id: string) {
    await this.tx(async (c) => {
      const t = (await c.query('SELECT id, number, status FROM inv_transfers WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId])).rows[0];
      if (!t) throw new NotFoundException('Transfer not found');
      if (t.status === 'in_transit') {
        const transit = await this.transitLocation(companyId, c);
        const rem = (await c.query('SELECT product_id, variant_id, from_location_id, (qty - received_qty) AS q FROM inv_transfer_lines WHERE transfer_id = $1 AND qty > received_qty', [id])).rows;
        const d = new Date().toISOString().slice(0, 10), src = { type: 'inv_transfer', id };
        if (rem.length) {
          await this.applyMoves(c, companyId, user, 'TRANSFER_OUT', d, `Transfer ${t.number} cancelled`, src, rem.map((l) => ({ productId: l.product_id, variantId: l.variant_id, locationId: transit, qty: new Decimal(l.q).neg().toFixed() })), true);
          await this.applyMoves(c, companyId, user, 'TRANSFER_IN', d, `Transfer ${t.number} returned`, src, rem.map((l) => ({ productId: l.product_id, variantId: l.variant_id, locationId: l.from_location_id, qty: new Decimal(l.q).toFixed() })), false);
        }
      } else if (t.status !== 'draft') throw new ConflictException(`A ${t.status} transfer cannot be cancelled`);
      await c.query(`UPDATE inv_transfers SET status = 'cancelled', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: 'inv_transfer', entityId: id, action: 'cancel', companyId }, c);
    });
    return this.getTransfer(companyId, id);
  }
}
