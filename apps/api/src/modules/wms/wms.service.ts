import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { InvService } from '../inv/inv.service';
import { NumberingService } from '../platform/numbering.service';
import { allocatePicks, scanOk, suggestPutaway, type Bin, type Need } from './wms-rules';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);
const FMT: Record<string, string> = { WMS_WAVE: 'WV-{N:4}', WMS_PACKAGE: 'PK-{N:5}' };

@Injectable()
export class WmsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly inv: InvService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }
  private async number(companyId: string, docType: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, docType, today(), c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType, format: FMT[docType]!, reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, docType, today(), c);
    }
  }
  private async location(companyId: string, id: string, c?: PoolClient) {
    const l = (await this.q('SELECT id, code, warehouse_id, is_storable, status FROM inv_locations WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId], c))[0];
    if (!l) throw new BadRequestException('Unknown location'); return l;
  }

  // ---- setup -----------------------------------------------------------------------------------------------
  settings(companyId: string) {
    return this.q(`SELECT s.warehouse_id, w.code AS warehouse_code, s.staging_location_id, l.code AS staging_code FROM wms_settings s JOIN inv_warehouses w ON w.id = s.warehouse_id JOIN inv_locations l ON l.id = s.staging_location_id WHERE s.company_id = $1 ORDER BY w.code`, [companyId]);
  }
  async setStaging(companyId: string, user: AuthUser, i: { warehouseId: string; stagingLocationId: string }) {
    const l = await this.location(companyId, i.stagingLocationId);
    if (l.warehouse_id !== i.warehouseId) throw new BadRequestException('The staging location belongs to a different warehouse');
    if (!l.is_storable || l.status !== 'active') throw new BadRequestException('Choose an active storable location');
    await this.q('INSERT INTO wms_settings (warehouse_id, company_id, staging_location_id) VALUES ($1,$2,$3) ON CONFLICT (warehouse_id) DO UPDATE SET staging_location_id = $3, updated_at = now()', [i.warehouseId, companyId, i.stagingLocationId]);
    await this.audit.record({ entity: 'wms_settings', entityId: i.warehouseId, action: 'update', after: i, companyId, actor: who(user) });
    return this.settings(companyId);
  }
  private async staging(companyId: string, warehouseId: string, c?: PoolClient) {
    const s = (await this.q('SELECT staging_location_id FROM wms_settings WHERE warehouse_id = $1 AND company_id = $2', [warehouseId, companyId], c))[0];
    if (!s) throw new ConflictException('Set the staging location of this warehouse first');
    return s.staging_location_id as string;
  }
  rules(companyId: string) {
    return this.q(`SELECT r.id, r.warehouse_id, w.code AS warehouse_code, r.product_id, p.sku, r.location_id, l.code AS location_code, r.priority, r.max_qty::text AS max_qty FROM wms_putaway_rules r JOIN inv_warehouses w ON w.id = r.warehouse_id LEFT JOIN md_products p ON p.id = r.product_id JOIN inv_locations l ON l.id = r.location_id WHERE r.company_id = $1 ORDER BY w.code, r.priority`, [companyId]);
  }
  async addRule(companyId: string, user: AuthUser, i: { warehouseId: string; productId?: string | null; locationId: string; priority?: number; maxQty?: string | null }) {
    const l = await this.location(companyId, i.locationId);
    if (l.warehouse_id !== i.warehouseId) throw new BadRequestException('The location belongs to a different warehouse');
    if (i.productId && !(await this.q('SELECT 1 FROM md_products WHERE id = $1 AND company_id = $2', [i.productId, companyId]))[0]) throw new BadRequestException('Unknown product');
    const id = uuidv7();
    await this.q('INSERT INTO wms_putaway_rules (id, company_id, warehouse_id, product_id, location_id, priority, max_qty) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, i.warehouseId, i.productId ?? null, i.locationId, i.priority ?? 100, i.maxQty ?? null]);
    await this.audit.record({ entity: 'wms_putaway_rule', entityId: id, action: 'create', after: i, companyId, actor: who(user) });
    return (await this.rules(companyId)).find((r) => r.id === id)!;
  }
  async removeRule(companyId: string, user: AuthUser, id: string) {
    const r = await this.q('DELETE FROM wms_putaway_rules WHERE id = $1 AND company_id = $2 RETURNING id', [id, companyId]);
    if (!r[0]) throw new NotFoundException('Rule not found');
    await this.audit.record({ entity: 'wms_putaway_rule', entityId: id, action: 'delete', after: {}, companyId, actor: who(user) });
    return { deleted: true };
  }

  // ---- barcodes / scanner ------------------------------------------------------------------------------------
  /** Resolves whatever a scanner read: a product barcode or SKU, or a location code. */
  async scan(companyId: string, code: string, warehouseId?: string) {
    const c = code.trim(); if (!c) throw new BadRequestException('Empty scan');
    const p = (await this.q(`SELECT p.id, p.sku, p.name FROM md_barcodes b JOIN md_products p ON p.id = b.product_id WHERE b.company_id = $1 AND b.code = $2 AND p.deleted_at IS NULL
      UNION SELECT id, sku, name FROM md_products WHERE company_id = $1 AND lower(sku) = lower($2) AND deleted_at IS NULL LIMIT 1`, [companyId, c]))[0];
    if (p) return { kind: 'product', ...p };
    const l = (await this.q(`SELECT l.id, l.code, l.name, l.warehouse_id FROM inv_locations l WHERE l.company_id = $1 AND lower(l.code) = lower($2) AND l.deleted_at IS NULL AND ($3::uuid IS NULL OR l.warehouse_id = $3) LIMIT 2`, [companyId, c, warehouseId ?? null]));
    if (l.length === 1) return { kind: 'location', ...l[0] };
    if (l.length > 1) throw new ConflictException('Several warehouses have a location with this code; pass the warehouse');
    throw new NotFoundException('Nothing matches this code');
  }

  // ---- putaway -------------------------------------------------------------------------------------------------
  async suggest(companyId: string, warehouseId: string, productId: string, qty: string) {
    const rules = (await this.q('SELECT location_id, product_id, priority, max_qty::text AS max_qty FROM wms_putaway_rules WHERE company_id = $1 AND warehouse_id = $2 AND (product_id = $3 OR product_id IS NULL)', [companyId, warehouseId, productId])).map((r) => ({ locationId: r.location_id as string, productId: r.product_id as string | null, priority: r.priority as number, maxQty: r.max_qty as string | null }));
    const stock = await this.q(`SELECT s.location_id, sum(s.qty)::text AS qty FROM inv_stock_levels s JOIN inv_locations l ON l.id = s.location_id WHERE s.company_id = $1 AND l.warehouse_id = $2 AND l.is_storable AND s.product_id = $3 GROUP BY s.location_id HAVING sum(s.qty) > 0 ORDER BY sum(s.qty) DESC`, [companyId, warehouseId, productId]);
    const ruleLocs = rules.map((r) => r.locationId);
    const onHandRows = ruleLocs.length ? await this.q('SELECT location_id, sum(qty)::text AS qty FROM inv_stock_levels WHERE company_id = $1 AND product_id = $2 AND location_id = ANY($3) GROUP BY location_id', [companyId, productId, ruleLocs]) : [];
    const sug = suggestPutaway(rules, productId, qty, new Map(onHandRows.map((r) => [r.location_id as string, r.qty as string])), stock.map((s) => s.location_id as string));
    const codes = new Map((await this.q('SELECT id, code FROM inv_locations WHERE company_id = $1 AND warehouse_id = $2', [companyId, warehouseId])).map((l) => [l.id as string, l.code as string]));
    return sug.map((s) => ({ ...s, code: codes.get(s.locationId) ?? null }));
  }
  /** Moves stock between bins of one warehouse. The receiving side is posted first so the warehouse never dips below its reservations. */
  private async moveBins(c: PoolClient, companyId: string, user: AuthUser, productId: string, from: string, to: string, qty: string, memo: string, src: { type: string; id: string }) {
    const row = (loc: string, q: string) => ({ productId, variantId: null, locationId: loc, qty: q });
    await this.inv.applyMoves(c, companyId, user, 'TRANSFER_IN', today(), memo, src, [row(to, D(qty).toFixed())], false);
    await this.inv.applyMoves(c, companyId, user, 'TRANSFER_OUT', today(), memo, src, [row(from, D(qty).neg().toFixed())], false);
  }
  async putaway(companyId: string, user: AuthUser, i: { productId: string; fromLocationId: string; toLocationId: string; qty: string; scanLocation?: string }) {
    const from = await this.location(companyId, i.fromLocationId); const to = await this.location(companyId, i.toLocationId);
    if (from.warehouse_id !== to.warehouse_id) throw new BadRequestException('Putaway stays inside one warehouse; use a transfer between warehouses');
    if (from.id === to.id) throw new BadRequestException('Source and destination are the same');
    if (!scanOk(i.scanLocation, [to.code as string])) throw new BadRequestException(`Scanned bin does not match ${to.code as string}`);
    const id = uuidv7();
    await this.tx(async (c) => {
      await this.moveBins(c, companyId, user, i.productId, i.fromLocationId, i.toLocationId, i.qty, 'Putaway', { type: 'wms_putaway', id });
      await this.q('INSERT INTO wms_moves (id, company_id, kind, product_id, from_location_id, to_location_id, qty, scanned, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, 'putaway', i.productId, i.fromLocationId, i.toLocationId, i.qty, !!i.scanLocation, user.id], c);
      await this.audit.record({ entity: 'wms_move', entityId: id, action: 'putaway', after: i, companyId, actor: who(user) }, c);
    });
    return { id, ...i };
  }

  // ---- waves & picking -------------------------------------------------------------------------------------------
  waves(companyId: string) {
    return this.q(`SELECT w.id, w.number, w.warehouse_id, wh.code AS warehouse_code, w.status, w.created_at,
        (SELECT count(*)::int FROM wms_wave_orders o WHERE o.wave_id = w.id) AS orders,
        (SELECT count(*)::int FROM wms_pick_tasks t WHERE t.wave_id = w.id AND t.status <> 'cancelled') AS tasks,
        (SELECT count(*)::int FROM wms_pick_tasks t WHERE t.wave_id = w.id AND t.status IN ('done', 'short')) AS done
      FROM wms_waves w JOIN inv_warehouses wh ON wh.id = w.warehouse_id WHERE w.company_id = $1 ORDER BY w.created_at DESC LIMIT 200`, [companyId]);
  }
  async wave(companyId: string, id: string) {
    const w = (await this.q(`SELECT w.id, w.number, w.warehouse_id, w.status FROM wms_waves w WHERE w.id = $1 AND w.company_id = $2`, [id, companyId]))[0];
    if (!w) throw new NotFoundException('Wave not found');
    const tasks = await this.q(`SELECT t.id, t.seq, t.order_id, so.number AS order_number, t.product_id, p.sku, p.name, l.code AS from_code, t.from_location_id, t.qty::text AS qty, t.qty_picked::text AS qty_picked, t.qty_packed::text AS qty_packed, t.status
      FROM wms_pick_tasks t JOIN sales_orders so ON so.id = t.order_id JOIN md_products p ON p.id = t.product_id JOIN inv_locations l ON l.id = t.from_location_id WHERE t.wave_id = $1 ORDER BY t.seq`, [id]);
    const packages = await this.q(`SELECT k.id, k.number, k.order_id, so.number AS order_number, k.weight_kg::text AS weight_kg, (SELECT json_agg(json_build_object('sku', p.sku, 'qty', x.qty::text)) FROM wms_package_lines x JOIN md_products p ON p.id = x.product_id WHERE x.package_id = k.id) AS lines FROM wms_packages k JOIN sales_orders so ON so.id = k.order_id WHERE k.wave_id = $1 ORDER BY k.number`, [id]);
    return { ...w, tasks, packages };
  }
  /** Builds a wave from approved sales orders: allocates open quantities to bins and creates the picker's route sorted by bin. */
  async createWave(companyId: string, user: AuthUser, i: { warehouseId: string; orderIds: string[] }) {
    const staging = await this.staging(companyId, i.warehouseId);
    const id = uuidv7();
    await this.tx(async (c) => {
      const orders = await this.q(`SELECT id, status, warehouse_id, number FROM sales_orders WHERE company_id = $1 AND id = ANY($2) FOR UPDATE`, [companyId, i.orderIds], c);
      if (orders.length !== new Set(i.orderIds).size) throw new BadRequestException('Some orders do not exist');
      for (const o of orders) {
        if (!['approved', 'partially_delivered'].includes(o.status as string)) throw new ConflictException(`${o.number as string} is not ready to pick (${o.status as string})`);
        if (o.warehouse_id !== i.warehouseId) throw new BadRequestException(`${o.number as string} ships from a different warehouse`);
      }
      // a line already planned in an active wave is not picked twice
      const lines = await this.q(`SELECT l.id, l.order_id, l.product_id, (l.qty - l.delivered_qty - COALESCE((SELECT sum(t.qty - LEAST(t.qty, t.qty_packed)) FROM wms_pick_tasks t WHERE t.order_line_id = l.id AND t.status <> 'cancelled' AND t.wave_id IN (SELECT id FROM wms_waves WHERE status NOT IN ('packed', 'cancelled'))), 0))::text AS open
        FROM sales_order_lines l WHERE l.order_id = ANY($1) AND l.product_id IS NOT NULL ORDER BY l.order_id, l.line_no`, [i.orderIds], c);
      const needs: Need[] = lines.filter((l) => D(l.open as string).gt(0)).map((l) => ({ lineId: l.id as string, orderId: l.order_id as string, productId: l.product_id as string, qty: l.open as string }));
      if (!needs.length) throw new ConflictException('Nothing left to pick on these orders');
      const prods = [...new Set(needs.map((n) => n.productId))];
      const stock = await this.q(`SELECT s.product_id, s.location_id, l.code, sum(s.qty)::text AS qty FROM inv_stock_levels s JOIN inv_locations l ON l.id = s.location_id WHERE s.company_id = $1 AND l.warehouse_id = $2 AND l.is_storable AND l.id <> $3 AND s.product_id = ANY($4) GROUP BY s.product_id, s.location_id, l.code HAVING sum(s.qty) > 0`, [companyId, i.warehouseId, staging, prods], c);
      const bins = new Map<string, Bin[]>(); for (const s of stock) { const a = bins.get(s.product_id as string) ?? []; a.push({ locationId: s.location_id as string, code: s.code as string, qty: s.qty as string }); bins.set(s.product_id as string, a); }
      const { picks } = allocatePicks(needs, bins);
      if (!picks.length) throw new ConflictException('There is no stock to pick for these orders');
      const no = await this.number(companyId, 'WMS_WAVE', c);
      await this.q('INSERT INTO wms_waves (id, company_id, number, warehouse_id, created_by) VALUES ($1,$2,$3,$4,$5)', [id, companyId, no, i.warehouseId, user.id], c);
      for (const o of orders) await this.q('INSERT INTO wms_wave_orders (wave_id, order_id) VALUES ($1,$2)', [id, o.id], c);
      let seq = 0;
      for (const p of picks) await this.q('INSERT INTO wms_pick_tasks (id, wave_id, company_id, order_id, order_line_id, product_id, from_location_id, to_location_id, qty, seq) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [uuidv7(), id, companyId, p.orderId, p.lineId, p.productId, p.locationId, staging, p.qty, (seq += 10)], c);
      await this.audit.record({ entity: 'wms_wave', entityId: id, action: 'create', after: { number: no, orders: orders.length, tasks: picks.length }, companyId, actor: who(user) }, c);
    });
    return this.wave(companyId, id);
  }
  async confirmPick(companyId: string, user: AuthUser, taskId: string, i: { qty: string; scanLocation?: string; scanProduct?: string }) {
    const wid = await this.tx(async (c) => {
      const t = (await this.q(`SELECT t.*, w.status AS wave_status, w.number AS wave_no, l.code AS from_code, p.sku FROM wms_pick_tasks t JOIN wms_waves w ON w.id = t.wave_id JOIN inv_locations l ON l.id = t.from_location_id JOIN md_products p ON p.id = t.product_id WHERE t.id = $1 AND t.company_id = $2 FOR UPDATE OF t`, [taskId, companyId], c))[0];
      if (!t) throw new NotFoundException('Pick task not found');
      if (t.status !== 'pending') throw new ConflictException('This task is already closed');
      if (!['open', 'picking'].includes(t.wave_status as string)) throw new ConflictException('The wave is closed');
      const qty = D(i.qty); if (qty.gt(t.qty as string)) throw new BadRequestException('Picked quantity exceeds the task quantity');
      if (!scanOk(i.scanLocation, [t.from_code as string])) throw new BadRequestException(`Wrong bin: go to ${t.from_code as string}`);
      const bc = (await this.q('SELECT code FROM md_barcodes WHERE company_id = $1 AND product_id = $2', [companyId, t.product_id], c)).map((b) => b.code as string);
      if (!scanOk(i.scanProduct, [t.sku as string, ...bc])) throw new BadRequestException('Wrong product scanned');
      if (qty.gt(0)) {
        const mid = uuidv7();
        await this.moveBins(c, companyId, user, t.product_id as string, t.from_location_id as string, t.to_location_id as string, qty.toFixed(), `Pick ${t.wave_no as string}`, { type: 'wms_pick', id: mid });
        await this.q('INSERT INTO wms_moves (id, company_id, kind, product_id, from_location_id, to_location_id, qty, ref_id, scanned, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [mid, companyId, 'pick', t.product_id, t.from_location_id, t.to_location_id, qty.toFixed(), taskId, !!(i.scanLocation || i.scanProduct), user.id], c);
      }
      // anything not picked is a short pick: the task closes with what was found
      await this.q(`UPDATE wms_pick_tasks SET qty_picked = $2, status = $3 WHERE id = $1`, [taskId, qty.toFixed(), qty.eq(t.qty as string) ? 'done' : 'short'], c);
      await this.q(`UPDATE wms_waves SET status = 'picking' WHERE id = $1 AND status = 'open'`, [t.wave_id], c);
      if (!(await this.q(`SELECT 1 FROM wms_pick_tasks WHERE wave_id = $1 AND status = 'pending'`, [t.wave_id], c))[0]) await this.q(`UPDATE wms_waves SET status = 'picked' WHERE id = $1`, [t.wave_id], c);
      await this.audit.record({ entity: 'wms_pick_task', entityId: taskId, action: 'pick', after: { qty: qty.toFixed(), short: !qty.eq(t.qty as string) }, companyId, actor: who(user) }, c);
      return t.wave_id as string;
    });
    return this.wave(companyId, wid);
  }
  async cancelWave(companyId: string, user: AuthUser, id: string) {
    await this.tx(async (c) => {
      const w = (await this.q('SELECT status FROM wms_waves WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId], c))[0];
      if (!w) throw new NotFoundException('Wave not found');
      if (!['open', 'picking', 'picked'].includes(w.status as string)) throw new ConflictException('The wave is already closed');
      if ((await this.q('SELECT 1 FROM wms_packages WHERE wave_id = $1 LIMIT 1', [id], c))[0]) throw new ConflictException('Packages were already built; finish the wave instead');
      await this.q(`UPDATE wms_pick_tasks SET status = 'cancelled' WHERE wave_id = $1 AND status = 'pending'`, [id], c);
      await this.q(`UPDATE wms_waves SET status = 'cancelled' WHERE id = $1`, [id], c);
      await this.audit.record({ entity: 'wms_wave', entityId: id, action: 'cancel', after: {}, companyId, actor: who(user) }, c);
    });
    return this.wave(companyId, id);
  }

  // ---- packing -------------------------------------------------------------------------------------------------------
  async pack(companyId: string, user: AuthUser, waveId: string, i: { orderId: string; lines: { taskId: string; qty: string }[]; weightKg?: string }) {
    const id = uuidv7();
    await this.tx(async (c) => {
      const w = (await this.q('SELECT status FROM wms_waves WHERE id = $1 AND company_id = $2 FOR UPDATE', [waveId, companyId], c))[0];
      if (!w) throw new NotFoundException('Wave not found');
      if (['cancelled', 'packed'].includes(w.status as string)) throw new ConflictException('The wave is closed');
      const merged = new Map<string, Decimal>(); for (const l of i.lines) merged.set(l.taskId, (merged.get(l.taskId) ?? D(0)).plus(l.qty));
      const tasks = await this.q('SELECT id, order_id, product_id, qty_picked::text AS picked, qty_packed::text AS packed FROM wms_pick_tasks WHERE wave_id = $1 AND id = ANY($2) FOR UPDATE', [waveId, [...merged.keys()]], c);
      if (tasks.length !== merged.size) throw new BadRequestException('Some tasks do not belong to this wave');
      const no = await this.number(companyId, 'WMS_PACKAGE', c);
      await this.q('INSERT INTO wms_packages (id, company_id, number, wave_id, order_id, weight_kg, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, no, waveId, i.orderId, i.weightKg ?? null, user.id], c);
      for (const t of tasks) {
        if (t.order_id !== i.orderId) throw new BadRequestException('A package holds items of a single order');
        const q = merged.get(t.id as string)!;
        if (q.gt(D(t.picked as string).minus(t.packed as string))) throw new ConflictException('Cannot pack more than was picked');
        await this.q('UPDATE wms_pick_tasks SET qty_packed = qty_packed + $2 WHERE id = $1', [t.id, q.toFixed()], c);
        await this.q('INSERT INTO wms_package_lines (id, package_id, task_id, product_id, qty) VALUES ($1,$2,$3,$4,$5)', [uuidv7(), id, t.id, t.product_id, q.toFixed()], c);
      }
      // the wave is packed once everything that was picked is in a package
      if (!(await this.q(`SELECT 1 FROM wms_pick_tasks WHERE wave_id = $1 AND status <> 'cancelled' AND (status = 'pending' OR qty_packed < qty_picked) LIMIT 1`, [waveId], c))[0]) await this.q(`UPDATE wms_waves SET status = 'packed' WHERE id = $1`, [waveId], c);
      await this.audit.record({ entity: 'wms_package', entityId: id, action: 'pack', after: { number: no, orderId: i.orderId }, companyId, actor: who(user) }, c);
    });
    return this.wave(companyId, waveId);
  }

  /** Throughput figures for a period: picks, units, short picks and scan share. */
  async stats(companyId: string, days = 7) {
    const r = (await this.q(`SELECT count(*) FILTER (WHERE kind = 'pick')::int AS picks, count(*) FILTER (WHERE kind = 'putaway')::int AS putaways, COALESCE(sum(qty) FILTER (WHERE kind = 'pick'), 0)::text AS units, count(*) FILTER (WHERE scanned)::int AS scanned, count(*)::int AS total FROM wms_moves WHERE company_id = $1 AND created_at >= now() - ($2 || ' days')::interval`, [companyId, String(days)]))[0]!;
    const short = (await this.q(`SELECT count(*)::int AS n FROM wms_pick_tasks t JOIN wms_waves w ON w.id = t.wave_id WHERE t.company_id = $1 AND t.status = 'short' AND w.created_at >= now() - ($2 || ' days')::interval`, [companyId, String(days)]))[0]!.n as number;
    const open = (await this.q(`SELECT count(*)::int AS n FROM wms_pick_tasks WHERE company_id = $1 AND status = 'pending'`, [companyId]))[0]!.n as number;
    return { days, picks: r.picks, putaways: r.putaways, unitsPicked: r.units, shortPicks: short, openTasks: open, scanRate: (r.total as number) ? D(r.scanned as number).div(r.total as number).times(100).toFixed(1) : null };
  }
}
