import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { InvGlService } from '../inv/inv-gl.service';
import { InvService } from '../inv/inv.service';
import { CostingService } from './costing.service';
import { NumberingService } from '../platform/numbering.service';
import { backflushIssue, byproductQty, materialCoverage, maxGood, orderMaterials, outputUnitCost } from './order-rules';
import type { BomDef } from './bom-rules';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);
export interface OrderIn { productId: string; quantity: string; plannedStart?: string | null; plannedEnd?: string | null; sourceLocationId: string; outputLocationId: string; notes?: string | null }

@Injectable()
export class OrderService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly inv: InvService, private readonly invGl: InvGlService, private readonly costing: CostingService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }

  // ---- settings ----------------------------------------------------------------------------------------
  settings(companyId: string) { return this.costing.settings(companyId); }
  setSettings(companyId: string, user: AuthUser, i: Parameters<CostingService['setSettings']>[2]) { return this.costing.setSettings(companyId, user, i); }

  // ---- queries -----------------------------------------------------------------------------------------
  list(companyId: string, status?: string) {
    const params: unknown[] = [companyId]; let w = 'o.company_id = $1'; if (status) { params.push(status); w += ' AND o.status = $2'; }
    return this.q(`SELECT o.id, o.number, o.product_id, p.sku, p.name AS product_name, o.quantity::text AS quantity, o.qty_good::text AS qty_good, o.qty_scrap::text AS qty_scrap, o.status, o.planned_start::text AS planned_start, o.planned_end::text AS planned_end, o.version FROM mfg_orders o JOIN md_products p ON p.id = o.product_id WHERE ${w} ORDER BY o.created_at DESC LIMIT 300`, params);
  }
  async get(companyId: string, id: string): Promise<Row & { materials: Row[]; ops: Row[]; outputs: Row[]; events: Row[] }> {
    const o = (await this.q(`SELECT o.id, o.number, o.product_id, p.sku, p.name AS product_name, o.bom_id, o.routing_id, o.quantity::text AS quantity, o.qty_good::text AS qty_good, o.qty_scrap::text AS qty_scrap, o.status, o.planned_start::text AS planned_start, o.planned_end::text AS planned_end, o.source_location_id, o.output_location_id, o.material_value::text AS material_value, o.received_value::text AS received_value, o.labor_value::text AS labor_value, o.overhead_value::text AS overhead_value, o.variance_value::text AS variance_value, o.notes, o.version FROM mfg_orders o JOIN md_products p ON p.id = o.product_id WHERE o.id = $1 AND o.company_id = $2`, [id, companyId]))[0];
    if (!o) throw new NotFoundException('Production order not found');
    const materials = await this.q(`SELECT m.id, m.component_id, p.sku, p.name, m.qty_required::text AS qty_required, m.qty_issued::text AS qty_issued, m.qty_scrapped::text AS qty_scrapped FROM mfg_order_materials m JOIN md_products p ON p.id = m.component_id WHERE m.order_id = $1 ORDER BY p.sku`, [id]);
    const ops = await this.q(`SELECT x.id, x.seq, x.name, w.code AS work_center, x.setup_minutes::text AS setup_minutes, x.run_minutes::text AS run_minutes, x.qty_good::text AS qty_good, x.qty_scrap::text AS qty_scrap, x.actual_minutes::text AS actual_minutes, x.status FROM mfg_order_ops x JOIN mfg_work_centers w ON w.id = x.work_center_id WHERE x.order_id = $1 ORDER BY x.seq`, [id]);
    const outputs = await this.q(`SELECT x.id, x.product_id, p.sku, p.name, x.qty_planned::text AS qty_planned, x.qty_received::text AS qty_received FROM mfg_order_outputs x JOIN md_products p ON p.id = x.product_id WHERE x.order_id = $1 ORDER BY p.sku`, [id]);
    const events = await this.q(`SELECT e.id, e.kind, e.event_date::text AS event_date, p.sku, e.qty::text AS qty, e.value::text AS value, e.memo, e.created_at FROM mfg_order_events e LEFT JOIN md_products p ON p.id = e.product_id WHERE e.order_id = $1 ORDER BY e.created_at, e.id`, [id]);
    return { ...o, materials, ops, outputs, events };
  }
  private async event(c: PoolClient, companyId: string, user: AuthUser, orderId: string, e: { kind: string; date: string; productId?: string | null; qty?: string | null; value?: string | null; memo?: string | null }) {
    await this.q('INSERT INTO mfg_order_events (id, order_id, company_id, kind, event_date, product_id, qty, value, memo, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [uuidv7(), orderId, companyId, e.kind, e.date, e.productId ?? null, e.qty ?? null, e.value ?? null, e.memo ?? null, user.id], c);
  }
  private async lockOrder(c: PoolClient, companyId: string, id: string) {
    const o = (await this.q('SELECT id, number, product_id, status, quantity::text AS quantity, qty_good::text AS qty_good, source_location_id, output_location_id, material_value::text AS material_value, received_value::text AS received_value, labor_value::text AS labor_value, overhead_value::text AS overhead_value, variance_value::text AS variance_value, version FROM mfg_orders WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId], c))[0];
    if (!o) throw new NotFoundException('Production order not found');
    return o;
  }
  private async checkLocation(companyId: string, id: string, what: string) {
    const l = (await this.q(`SELECT is_storable, status FROM inv_locations WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [id, companyId]))[0];
    if (!l || !l.is_storable || l.status !== 'active') throw new BadRequestException(`${what}: choose an active storable location`);
  }

  // ---- lifecycle ------------------------------------------------------------------------------------------
  private async number(companyId: string, c: PoolClient) {
    const date = today();
    try { return await this.numbering.allocate(companyId, 'MFG_ORDER', date, c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'MFG_ORDER', format: 'MO-{N:5}', reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'MFG_ORDER', date, c);
    }
  }
  async create(companyId: string, user: AuthUser, i: OrderIn) {
    const p = (await this.q(`SELECT type, status FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [i.productId, companyId]))[0];
    if (!p || p.type !== 'goods' || p.status !== 'active') throw new BadRequestException('Choose an active stocked product');
    if (!(await this.q(`SELECT 1 FROM mfg_boms WHERE company_id = $1 AND product_id = $2 AND status = 'active'`, [companyId, i.productId]))[0]) throw new BadRequestException('The product has no active BOM');
    if (D(i.quantity).lte(0)) throw new BadRequestException('Quantity must be greater than zero');
    if (i.plannedStart && i.plannedEnd && i.plannedEnd < i.plannedStart) throw new BadRequestException('The planned end is before the start');
    await this.checkLocation(companyId, i.sourceLocationId, 'Source location'); await this.checkLocation(companyId, i.outputLocationId, 'Output location');
    const id = await this.tx(async (c) => {
      const oid = uuidv7(); const number = await this.number(companyId, c);
      await this.q('INSERT INTO mfg_orders (id, company_id, number, product_id, quantity, planned_start, planned_end, source_location_id, output_location_id, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [oid, companyId, number, i.productId, i.quantity, i.plannedStart ?? null, i.plannedEnd ?? null, i.sourceLocationId, i.outputLocationId, i.notes ?? null, user.id], c);
      await this.audit.record({ entity: 'mfg_order', entityId: oid, action: 'create', after: { number, productId: i.productId, quantity: i.quantity }, companyId, actor: who(user) }, c);
      return oid;
    });
    return this.get(companyId, id);
  }
  async update(companyId: string, user: AuthUser, id: string, i: { quantity?: string; plannedStart?: string | null; plannedEnd?: string | null; notes?: string | null; version: number }) {
    const o = await this.get(companyId, id);
    if (o.status !== 'draft') throw new ConflictException('Only draft orders can be edited');
    const r = await this.q(`UPDATE mfg_orders SET quantity = COALESCE($3, quantity), planned_start = CASE WHEN $4::boolean THEN $5::date ELSE planned_start END, planned_end = CASE WHEN $6::boolean THEN $7::date ELSE planned_end END, notes = CASE WHEN $8::boolean THEN $9 ELSE notes END, version = version + 1 WHERE id = $1 AND company_id = $2 AND version = $10 RETURNING id`,
      [id, companyId, i.quantity ?? null, i.plannedStart !== undefined, i.plannedStart ?? null, i.plannedEnd !== undefined, i.plannedEnd ?? null, i.notes !== undefined, i.notes ?? null, i.version]);
    if (!r.length) throw new ConflictException('The order changed; reload and retry');
    await this.audit.record({ entity: 'mfg_order', entityId: id, action: 'update', after: { ...i }, companyId, actor: who(user) });
    return this.get(companyId, id);
  }
  /** Freezes the active BOM and routing into the order: required materials, operations and expected by-products. */
  async release(companyId: string, user: AuthUser, id: string) {
    await this.tx(async (c) => {
      const o = await this.lockOrder(c, companyId, id);
      if (o.status !== 'draft') throw new ConflictException('Only draft orders can be released');
      const bom = (await this.q(`SELECT id, routing_id, base_quantity::text AS base FROM mfg_boms WHERE company_id = $1 AND product_id = $2 AND status = 'active'`, [companyId, o.product_id], c))[0];
      if (!bom) throw new BadRequestException('The product has no active BOM');
      const rows = await this.q(`SELECT b.id, b.product_id, b.base_quantity::text AS base FROM mfg_boms b WHERE b.company_id = $1 AND b.status = 'active'`, [companyId], c);
      const lines = await this.q(`SELECT l.bom_id, l.component_id, l.quantity::text AS quantity, l.scrap_pct::text AS scrap, l.phantom FROM mfg_bom_lines l JOIN mfg_boms b ON b.id = l.bom_id WHERE b.company_id = $1 AND b.status = 'active' ORDER BY l.line_no`, [companyId], c);
      const defs = new Map<string, BomDef>(); const byBom = new Map(rows.map((r) => [r.id as string, r.product_id as string]));
      for (const r of rows) defs.set(r.product_id as string, { productId: r.product_id as string, baseQuantity: r.base as string, lines: [] });
      for (const l of lines) defs.get(byBom.get(l.bom_id as string)!)!.lines.push({ componentId: l.component_id as string, quantity: l.quantity as string, scrapPct: l.scrap as string, phantom: l.phantom as boolean });
      let mats; try { mats = orderMaterials(o.product_id as string, o.quantity as string, defs); } catch (e) { throw new BadRequestException((e as Error).message); }
      for (const m of mats) await this.q('INSERT INTO mfg_order_materials (id, order_id, company_id, component_id, qty_required) VALUES ($1,$2,$3,$4,$5)', [uuidv7(), id, companyId, m.componentId, m.quantity], c);
      for (const out of await this.q('SELECT product_id, quantity::text AS quantity FROM mfg_bom_outputs WHERE bom_id = $1', [bom.id], c)) await this.q('INSERT INTO mfg_order_outputs (id, order_id, company_id, product_id, qty_planned) VALUES ($1,$2,$3,$4,$5)', [uuidv7(), id, companyId, out.product_id, byproductQty(out.quantity as string, bom.base as string, o.quantity as string)], c);
      if (bom.routing_id) for (const op of await this.q('SELECT seq, name, work_center_id, setup_minutes, run_minutes FROM mfg_routing_ops WHERE routing_id = $1 ORDER BY seq', [bom.routing_id], c)) await this.q('INSERT INTO mfg_order_ops (id, order_id, company_id, seq, name, work_center_id, setup_minutes, run_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [uuidv7(), id, companyId, op.seq, op.name, op.work_center_id, op.setup_minutes, op.run_minutes], c);
      await this.costing.snapshot(c, companyId, id, o.product_id as string);
      await this.q(`UPDATE mfg_orders SET status = 'released', bom_id = $2, routing_id = $3, released_at = now(), version = version + 1 WHERE id = $1`, [id, bom.id, bom.routing_id ?? null], c);
      await this.event(c, companyId, user, id, { kind: 'release', date: today(), memo: `${mats.length} materials` });
      await this.audit.record({ entity: 'mfg_order', entityId: id, action: 'release', after: { materials: mats.length }, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }

  // ---- shop floor -----------------------------------------------------------------------------------------
  /** Value of the cost entries created by the given stock movements (absolute, 2 decimals). */
  private async moveValue(c: PoolClient, moveIds: string[]) {
    if (!moveIds.length) return D(0);
    const r = (await this.q('SELECT COALESCE(sum(abs(value)), 0)::text AS v FROM inv_cost_entries WHERE move_id = ANY($1)', [moveIds], c))[0]!;
    return D(r.v as string);
  }
  private async issueMaterials(c: PoolClient, companyId: string, user: AuthUser, o: Row, date: string, lines: { materialId: string; quantity: string; scrap?: boolean; lotId?: string | null }[]) {
    if (!['released', 'in_progress'].includes(o.status as string)) throw new ConflictException('Materials can only be issued to released or in-progress orders');
    const mats = new Map((await this.q('SELECT id, component_id, qty_required::text AS req, qty_issued::text AS iss FROM mfg_order_materials WHERE order_id = $1 FOR UPDATE', [o.id], c)).map((m) => [m.id as string, m]));
    const merged = new Map<string, { qty: Decimal; scrap: Decimal; lotId?: string | null }>();
    for (const l of lines) {
      const m = mats.get(l.materialId); if (!m) throw new BadRequestException('Unknown material for this order');
      if (D(l.quantity).lte(0)) throw new BadRequestException('Quantities must be greater than zero');
      const cur = merged.get(l.materialId) ?? { qty: D(0), scrap: D(0), lotId: l.lotId };
      cur.qty = cur.qty.plus(l.quantity); if (l.scrap) cur.scrap = cur.scrap.plus(l.quantity); merged.set(l.materialId, cur);
    }
    const moves = await this.inv.postMoveIn(c, companyId, user, { movementType: 'PRODUCTION_ISSUE', date, memo: `Production ${o.number as string}`, sourceType: 'mfg_order', sourceId: o.id as string, lines: [...merged].map(([mid, v]) => ({ productId: mats.get(mid)!.component_id as string, locationId: o.source_location_id as string, qty: v.qty.toFixed(), lotId: v.lotId ?? null })) });
    const value = await this.moveValue(c, moves.moveIds);
    for (const [mid, v] of merged) {
      await this.q('UPDATE mfg_order_materials SET qty_issued = qty_issued + $2, qty_scrapped = qty_scrapped + $3 WHERE id = $1', [mid, v.qty.toFixed(), v.scrap.toFixed()], c);
      await this.event(c, companyId, user, o.id as string, { kind: v.scrap.gt(0) ? 'scrap' : 'issue', date, productId: mats.get(mid)!.component_id as string, qty: v.qty.toFixed(), memo: v.scrap.gt(0) ? `incl. ${v.scrap.toFixed()} scrapped` : null });
    }
    await this.q(`UPDATE mfg_orders SET material_value = material_value + $2, status = 'in_progress', version = version + 1 WHERE id = $1`, [o.id, value.toFixed(2)], c);
    o.material_value = D(o.material_value as string).plus(value).toFixed(2);
    return value;
  }
  async issue(companyId: string, user: AuthUser, id: string, i: { date?: string; lines: { materialId: string; quantity: string; scrap?: boolean; lotId?: string | null }[] }) {
    await this.tx(async (c) => { const o = await this.lockOrder(c, companyId, id); await this.issueMaterials(c, companyId, user, o, i.date ?? today(), i.lines); });
    void this.invGl.autoPost(companyId); return this.get(companyId, id);
  }
  /** Reports finished goods (and scrap): receives the product and the by-products, optionally backflushing materials first. */
  async report(companyId: string, user: AuthUser, id: string, i: { date?: string; goodQuantity: string; scrapQuantity?: string; backflush?: boolean; lotNo?: string | null; expiryDate?: string | null }) {
    const date = i.date ?? today();
    await this.tx(async (c) => {
      const o = await this.lockOrder(c, companyId, id);
      if (!['released', 'in_progress'].includes(o.status as string)) throw new ConflictException('Output can only be reported on released or in-progress orders');
      const good = D(i.goodQuantity); const scrap = D(i.scrapQuantity ?? '0');
      if (good.lte(0)) throw new BadRequestException('The good quantity must be greater than zero');
      const goodAfter = D(o.qty_good as string).plus(good);
      if (goodAfter.gt(maxGood(o.quantity as string))) throw new BadRequestException('The reported quantity exceeds the order quantity by more than the 10% overproduction allowance');
      if (i.backflush) {
        const need = (await this.q('SELECT id, qty_required::text AS req, qty_issued::text AS iss FROM mfg_order_materials WHERE order_id = $1', [id], c)).map((m) => ({ materialId: m.id as string, quantity: backflushIssue(m.req as string, m.iss as string, o.quantity as string, goodAfter.toFixed()) })).filter((l) => D(l.quantity).gt(0));
        if (need.length) await this.issueMaterials(c, companyId, user, o, date, need);
      }
      const wip = D(o.material_value as string).plus(o.labor_value as string).plus(o.overhead_value as string).minus(o.received_value as string);
      const cov = materialCoverage((await this.q('SELECT qty_required::text AS required, qty_issued::text AS issued FROM mfg_order_materials WHERE order_id = $1', [id], c)) as { required: string; issued: string }[]);
      const unit = outputUnitCost(wip.toFixed(2), o.quantity as string, o.qty_good as string, good.toFixed(), cov);
      const outs = await this.q('SELECT id, product_id, qty_planned::text AS planned FROM mfg_order_outputs WHERE order_id = $1', [id], c);
      const lines = [{ productId: o.product_id as string, locationId: o.output_location_id as string, qty: good.toFixed(), unitCost: unit, lotNo: i.lotNo ?? null, expiryDate: i.expiryDate ?? null }];
      const bp: { id: string; productId: string; qty: string }[] = [];
      for (const out of outs) {
        const planned = D(out.planned as string); if (planned.isZero()) continue;
        const q = D(out.planned as string).times(good).div(o.quantity as string).toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN);
        if (q.gt(0)) { lines.push({ productId: out.product_id as string, locationId: o.output_location_id as string, qty: q.toFixed(), unitCost: '0', lotNo: null, expiryDate: null }); bp.push({ id: out.id as string, productId: out.product_id as string, qty: q.toFixed() }); }
      }
      const moves = await this.inv.postMoveIn(c, companyId, user, { movementType: 'PRODUCTION_RECEIPT', date, memo: `Production ${o.number as string}`, sourceType: 'mfg_order', sourceId: id, lines });
      const received = await this.moveValue(c, moves.moveIds);
      await this.q(`UPDATE mfg_orders SET qty_good = qty_good + $2, qty_scrap = qty_scrap + $3, received_value = received_value + $4, status = 'in_progress', version = version + 1 WHERE id = $1`, [id, good.toFixed(), scrap.toFixed(), received.toFixed(2)], c);
      await this.event(c, companyId, user, id, { kind: 'output', date, productId: o.product_id as string, qty: good.toFixed(), value: received.toFixed(2), memo: scrap.gt(0) ? `scrap ${scrap.toFixed()}` : null });
      for (const b of bp) { await this.q('UPDATE mfg_order_outputs SET qty_received = qty_received + $2 WHERE id = $1', [b.id, b.qty], c); await this.event(c, companyId, user, id, { kind: 'byproduct', date, productId: b.productId, qty: b.qty }); }
      await this.audit.record({ entity: 'mfg_order', entityId: id, action: 'report', after: { good: good.toFixed(), scrap: scrap.toFixed(), value: received.toFixed(2) }, companyId, actor: who(user) }, c);
    });
    void this.invGl.autoPost(companyId); return this.get(companyId, id);
  }
  async progress(companyId: string, user: AuthUser, id: string, opId: string, i: { goodQuantity: string; scrapQuantity?: string; minutes?: string; date?: string }) {
    const ref: { v?: { evId: string; number: string; conv: { labor: string; overhead: string } } } = {};
    await this.tx(async (c) => {
      const o = await this.lockOrder(c, companyId, id);
      if (!['released', 'in_progress'].includes(o.status as string)) throw new ConflictException('Progress can only be reported on released or in-progress orders');
      const op = (await this.q('SELECT id, seq, qty_good::text AS good FROM mfg_order_ops WHERE id = $1 AND order_id = $2 FOR UPDATE', [opId, id], c))[0];
      if (!op) throw new NotFoundException('Operation not found');
      const prev = (await this.q('SELECT qty_good::text AS good, status FROM mfg_order_ops WHERE order_id = $1 AND seq < $2 ORDER BY seq DESC LIMIT 1', [id, op.seq], c))[0];
      const newGood = D(op.good as string).plus(i.goodQuantity);
      if (prev && newGood.gt(prev.good as string)) throw new BadRequestException('An operation cannot complete more than the previous operation passed on');
      if (newGood.gt(maxGood(o.quantity as string))) throw new BadRequestException('The quantity exceeds the order quantity');
      await this.q(`UPDATE mfg_order_ops SET qty_good = qty_good + $2, qty_scrap = qty_scrap + $3, actual_minutes = actual_minutes + $4, status = CASE WHEN qty_good + $2 >= $5 THEN 'done' ELSE status END WHERE id = $1`, [opId, i.goodQuantity, i.scrapQuantity ?? '0', i.minutes ?? '0', o.quantity], c);
      await this.q(`UPDATE mfg_orders SET status = 'in_progress', version = version + 1 WHERE id = $1`, [id], c);
      const conv = D(i.minutes ?? '0').gt(0) ? await this.costing.applyConversion(c, companyId, id, opId, i.minutes!) : { labor: '0', overhead: '0' };
      await this.event(c, companyId, user, id, { kind: 'progress', date: i.date ?? today(), qty: i.goodQuantity, value: D(conv.labor).plus(conv.overhead).toFixed(2), memo: `op ${op.seq as number}${i.minutes ? ` · ${i.minutes} min` : ''}` });
      ref.v = { evId: (await this.q('SELECT id FROM mfg_order_events WHERE order_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1', [id], c))[0]!.id as string, number: o.number as string, conv };
    });
    if (ref.v && (D(ref.v.conv.labor).gt(0) || D(ref.v.conv.overhead).gt(0))) await this.costing.postConversion(companyId, ref.v.evId, i.date ?? today(), ref.v.number, ref.v.conv);
    return this.get(companyId, id);
  }
  async complete(companyId: string, user: AuthUser, id: string) {
    let left = D(0); let number = '';
    await this.tx(async (c) => {
      const o = await this.lockOrder(c, companyId, id);
      if (o.status !== 'in_progress') throw new ConflictException('Only in-progress orders can be completed');
      if (D(o.qty_good as string).lte(0)) throw new BadRequestException('Report at least one good unit before completing the order');
      if ((await this.q(`SELECT 1 FROM qa_plans p WHERE p.company_id = $1 AND p.product_id = $2 AND p.blocking AND p.status = 'active' AND NOT EXISTS (SELECT 1 FROM qa_inspections i WHERE i.plan_id = p.id AND i.order_id = $3 AND i.status = 'passed') LIMIT 1`, [companyId, o.product_id, id], c))[0]) throw new ConflictException('A passed quality inspection is required before this order can be completed');
      left = D(o.material_value as string).plus(o.labor_value as string).plus(o.overhead_value as string).minus(o.received_value as string).minus(o.variance_value as string);
      await this.q(`UPDATE mfg_orders SET status = 'completed', completed_at = now(), variance_value = variance_value + $2, settled_at = now(), version = version + 1 WHERE id = $1`, [id, left.toFixed(2)], c);
      await this.event(c, companyId, user, id, { kind: 'complete', date: today(), qty: o.qty_good as string, value: left.toFixed(2), memo: 'value = cost left in WIP, closed to variance' });
      number = o.number as string;
      await this.audit.record({ entity: 'mfg_order', entityId: id, action: 'complete', after: { good: o.qty_good, variance: left.toFixed(2) }, companyId, actor: who(user) }, c);
    });
    await this.costing.postVariance(companyId, id, number, left.toFixed(2), today());
    return this.get(companyId, id);
  }
  async cancel(companyId: string, user: AuthUser, id: string) {
    await this.tx(async (c) => {
      const o = await this.lockOrder(c, companyId, id);
      if (!['draft', 'released'].includes(o.status as string)) throw new ConflictException('Only draft or released orders can be cancelled');
      if (D(o.material_value as string).gt(0) || (await this.q('SELECT 1 FROM mfg_order_materials WHERE order_id = $1 AND qty_issued > 0', [id], c))[0]) throw new ConflictException('Materials were already issued; complete the order instead');
      await this.q(`UPDATE mfg_orders SET status = 'cancelled', version = version + 1 WHERE id = $1`, [id], c);
      await this.event(c, companyId, user, id, { kind: 'cancel', date: today() });
      await this.audit.record({ entity: 'mfg_order', entityId: id, action: 'cancel', after: {}, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }
}
