import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { RequisitionsService } from '../proc/requisitions.service';
import type { BomDef } from './bom-rules';
import { capacityPlan, type CapJob } from './capacity-rules';
import { runMrp, type Dated, type MrpProduct, type PlanParams } from './mrp-rules';
import { OrderService } from './order.service';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);
const day = (v: unknown, fallback: string) => (v ? String(v).slice(0, 10) : fallback);
export interface ParamsIn { procurement?: 'make' | 'buy'; leadTimeDays?: number; safetyStock?: string; lotMin?: string; lotMultiple?: string }
export interface RunIn { startDate?: string; horizonDays?: number; warehouseId?: string | null; includeSales?: boolean; includeMps?: boolean }

@Injectable()
export class MrpService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly reqs: RequisitionsService, private readonly orders: OrderService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }

  // ---- planning parameters -----------------------------------------------------------------------------------
  params(companyId: string) {
    return this.q(`SELECT p.id AS product_id, p.sku, p.name, COALESCE(x.procurement, CASE WHEN EXISTS (SELECT 1 FROM mfg_boms b WHERE b.product_id = p.id AND b.status = 'active') THEN 'make' ELSE 'buy' END) AS procurement,
      COALESCE(x.lead_time_days, 0) AS lead_time_days, COALESCE(x.safety_stock, 0)::text AS safety_stock, COALESCE(x.lot_min, 0)::text AS lot_min, COALESCE(x.lot_multiple, 0)::text AS lot_multiple, (x.product_id IS NOT NULL) AS configured
      FROM md_products p LEFT JOIN mfg_planning_params x ON x.product_id = p.id WHERE p.company_id = $1 AND p.deleted_at IS NULL AND p.type = 'goods' AND p.status = 'active' ORDER BY p.sku LIMIT 1000`, [companyId]);
  }
  async setParams(companyId: string, user: AuthUser, productId: string, i: ParamsIn) {
    const p = (await this.q(`SELECT 1 FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND type = 'goods'`, [productId, companyId]))[0];
    if (!p) throw new NotFoundException('Stocked product not found');
    await this.q(`INSERT INTO mfg_planning_params (product_id, company_id, procurement, lead_time_days, safety_stock, lot_min, lot_multiple) VALUES ($1,$2,COALESCE($3, CASE WHEN EXISTS (SELECT 1 FROM mfg_boms b WHERE b.product_id = $1 AND b.status = 'active') THEN 'make' ELSE 'buy' END),COALESCE($4,0),COALESCE($5,0),COALESCE($6,0),COALESCE($7,0))
      ON CONFLICT (product_id) DO UPDATE SET procurement = COALESCE($3, mfg_planning_params.procurement), lead_time_days = COALESCE($4, mfg_planning_params.lead_time_days), safety_stock = COALESCE($5, mfg_planning_params.safety_stock), lot_min = COALESCE($6, mfg_planning_params.lot_min), lot_multiple = COALESCE($7, mfg_planning_params.lot_multiple), updated_at = now()`,
      [productId, companyId, i.procurement ?? null, i.leadTimeDays ?? null, i.safetyStock ?? null, i.lotMin ?? null, i.lotMultiple ?? null]);
    await this.audit.record({ entity: 'mfg_planning_params', entityId: productId, action: 'update', after: { ...i }, companyId, actor: who(user) });
    return (await this.params(companyId)).find((x) => x.product_id === productId);
  }

  // ---- master production schedule ----------------------------------------------------------------------------
  mps(companyId: string) { return this.q(`SELECT m.id, m.product_id, p.sku, p.name, m.due_date::text AS due_date, m.quantity::text AS quantity, m.note FROM mfg_mps m JOIN md_products p ON p.id = m.product_id WHERE m.company_id = $1 ORDER BY m.due_date, p.sku LIMIT 1000`, [companyId]); }
  async addMps(companyId: string, user: AuthUser, i: { productId: string; dueDate: string; quantity: string; note?: string | null }) {
    const p = (await this.q(`SELECT 1 FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND type = 'goods' AND status = 'active'`, [i.productId, companyId]))[0];
    if (!p) throw new BadRequestException('Choose an active stocked product');
    if (D(i.quantity).lte(0)) throw new BadRequestException('Quantity must be greater than zero');
    const id = uuidv7();
    await this.q('INSERT INTO mfg_mps (id, company_id, product_id, due_date, quantity, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, i.productId, i.dueDate, i.quantity, i.note ?? null, user.id]);
    await this.audit.record({ entity: 'mfg_mps', entityId: id, action: 'create', after: { ...i }, companyId, actor: who(user) });
    return (await this.mps(companyId)).find((m) => m.id === id);
  }
  async removeMps(companyId: string, user: AuthUser, id: string) {
    const r = await this.q('DELETE FROM mfg_mps WHERE id = $1 AND company_id = $2 RETURNING id', [id, companyId]);
    if (!r.length) throw new NotFoundException('MPS entry not found');
    await this.audit.record({ entity: 'mfg_mps', entityId: id, action: 'delete', after: {}, companyId, actor: who(user) });
    return { id };
  }

  // ---- MRP run -------------------------------------------------------------------------------------------------
  private async number(companyId: string, c: PoolClient) {
    const date = today();
    try { return await this.numbering.allocate(companyId, 'MFG_MRP', date, c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'MFG_MRP', format: 'MRP-{N:4}', reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'MFG_MRP', date, c);
    }
  }
  async activeBoms(companyId: string): Promise<Map<string, BomDef>> {
    const rows = await this.q(`SELECT b.id, b.product_id, b.base_quantity::text AS base FROM mfg_boms b WHERE b.company_id = $1 AND b.status = 'active'`, [companyId]);
    const lines = await this.q(`SELECT l.bom_id, l.component_id, l.quantity::text AS quantity, l.scrap_pct::text AS scrap, l.phantom FROM mfg_bom_lines l JOIN mfg_boms b ON b.id = l.bom_id WHERE b.company_id = $1 AND b.status = 'active' ORDER BY l.line_no`, [companyId]);
    const m = new Map<string, BomDef>(); const byBom = new Map(rows.map((r) => [r.id as string, r.product_id as string]));
    for (const r of rows) m.set(r.product_id as string, { productId: r.product_id as string, baseQuantity: r.base as string, lines: [] });
    for (const l of lines) m.get(byBom.get(l.bom_id as string)!)!.lines.push({ componentId: l.component_id as string, quantity: l.quantity as string, scrapPct: l.scrap as string, phantom: l.phantom as boolean });
    return m;
  }
  async run(companyId: string, user: AuthUser, i: RunIn) {
    const start = i.startDate ?? today(); const horizon = i.horizonDays ?? 60;
    if (i.warehouseId && !(await this.q('SELECT 1 FROM inv_warehouses WHERE id = $1 AND company_id = $2', [i.warehouseId, companyId]))[0]) throw new BadRequestException('Unknown warehouse');
    const boms = await this.activeBoms(companyId); const wh = i.warehouseId ?? null;
    const demand = new Map<string, Dated[]>(); const receipts = new Map<string, Dated[]>(); const add = (m: Map<string, Dated[]>, id: string, date: string, qty: string) => { if (D(qty).gt(0)) { const l = m.get(id) ?? []; l.push({ date, qty }); m.set(id, l); } };
    if (i.includeSales ?? true) for (const r of await this.q(`SELECT l.product_id, (l.qty - l.delivered_qty)::text AS qty, COALESCE(l.promised_date, o.promised_date, o.order_date)::text AS d FROM sales_order_lines l JOIN sales_orders o ON o.id = l.order_id WHERE o.company_id = $1 AND o.status IN ('approved', 'partially_delivered') AND l.product_id IS NOT NULL AND l.qty > l.delivered_qty AND ($2::uuid IS NULL OR COALESCE(l.warehouse_id, o.warehouse_id) = $2)`, [companyId, wh])) add(demand, r.product_id as string, day(r.d, start), r.qty as string);
    if (i.includeMps ?? true) for (const r of await this.q('SELECT product_id, quantity::text AS qty, due_date::text AS d FROM mfg_mps WHERE company_id = $1', [companyId])) add(demand, r.product_id as string, day(r.d, start), r.qty as string);
    for (const r of await this.q(`SELECT l.product_id, (l.qty - l.received_qty)::text AS qty, COALESCE(l.needed_by, o.expected_date, o.order_date)::text AS d FROM proc_po_lines l JOIN proc_purchase_orders o ON o.id = l.po_id WHERE o.company_id = $1 AND o.status IN ('approved', 'partially_received') AND l.product_id IS NOT NULL AND l.qty > l.received_qty AND ($2::uuid IS NULL OR COALESCE(l.warehouse_id, o.warehouse_id) = $2)`, [companyId, wh])) add(receipts, r.product_id as string, day(r.d, start), r.qty as string);
    for (const r of await this.q(`SELECT o.product_id, (o.quantity - o.qty_good)::text AS qty, COALESCE(o.planned_end, current_date)::text AS d FROM mfg_orders o WHERE o.company_id = $1 AND o.status IN ('released', 'in_progress') AND o.quantity > o.qty_good`, [companyId])) add(receipts, r.product_id as string, day(r.d, start), r.qty as string);
    for (const r of await this.q(`SELECT m.component_id AS product_id, (m.qty_required - m.qty_issued)::text AS qty, COALESCE(o.planned_start, current_date)::text AS d FROM mfg_order_materials m JOIN mfg_orders o ON o.id = m.order_id WHERE o.company_id = $1 AND o.status IN ('released', 'in_progress') AND m.qty_required > m.qty_issued`, [companyId])) add(demand, r.product_id as string, day(r.d, start), r.qty as string);
    const onHand = new Map((await this.q(`SELECT sl.product_id, sum(sl.qty)::text AS qty FROM inv_stock_levels sl JOIN inv_locations l ON l.id = sl.location_id JOIN inv_warehouses w ON w.id = l.warehouse_id WHERE sl.company_id = $1 AND NOT w.is_transit AND ($2::uuid IS NULL OR l.warehouse_id = $2) GROUP BY sl.product_id`, [companyId, wh])).map((r) => [r.product_id as string, r.qty as string]));
    const pr = new Map((await this.q('SELECT product_id, procurement, lead_time_days, safety_stock::text AS ss, lot_min::text AS lmin, lot_multiple::text AS lmul FROM mfg_planning_params WHERE company_id = $1', [companyId])).map((r) => [r.product_id as string, r]));
    // products in play: anything with demand, plus every component reachable through the BOMs, plus products with supply or safety stock
    const ids = new Set<string>([...demand.keys(), ...receipts.keys(), ...pr.keys()]);
    const walk = (id: string, depth: number) => { if (depth > 40) return; for (const l of boms.get(id)?.lines ?? []) if (!ids.has(l.componentId) || boms.has(l.componentId)) { ids.add(l.componentId); walk(l.componentId, depth + 1); } };
    for (const id of [...ids]) walk(id, 0);
    const products = new Map<string, MrpProduct>();
    for (const id of ids) {
      const x = pr.get(id);
      const params: PlanParams = { procurement: ((x?.procurement as string | undefined) ?? (boms.has(id) ? 'make' : 'buy')) as 'make' | 'buy', leadTimeDays: Number(x?.lead_time_days ?? 0), safetyStock: (x?.ss as string | undefined) ?? '0', lotMin: (x?.lmin as string | undefined) ?? '0', lotMultiple: (x?.lmul as string | undefined) ?? '0' };
      products.set(id, { productId: id, params, onHand: onHand.get(id) ?? '0', receipts: receipts.get(id) ?? [], demand: demand.get(id) ?? [] });
    }
    let result; try { result = runMrp({ startDate: start, horizonDays: horizon, products, boms }); } catch (e) { throw new BadRequestException((e as Error).message); }
    const id = uuidv7(); const c = await this.pool.connect();
    try {
      await c.query('BEGIN'); const number = await this.number(companyId, c);
      const summary = { products: products.size, make: result.planned.filter((p) => p.kind === 'make').length, buy: result.planned.filter((p) => p.kind === 'buy').length, messages: result.messages.length };
      await this.q('INSERT INTO mfg_mrp_runs (id, company_id, number, start_date, horizon_days, warehouse_id, include_sales, include_mps, summary, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, companyId, number, start, horizon, wh, i.includeSales ?? true, i.includeMps ?? true, JSON.stringify(summary), user.id], c);
      for (const p of result.planned) await this.q('INSERT INTO mfg_mrp_items (id, run_id, company_id, product_id, kind, quantity, due_date, release_date, low_level) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [uuidv7(), id, companyId, p.productId, p.kind, p.quantity, p.dueDate, p.releaseDate, p.level], c);
      for (const m of result.messages) await this.q('INSERT INTO mfg_mrp_messages (id, run_id, company_id, product_id, code, message, ref_date) VALUES ($1,$2,$3,$4,$5,$6,$7)', [uuidv7(), id, companyId, m.productId, m.code, m.message, m.date ?? null], c);
      await this.audit.record({ entity: 'mfg_mrp_run', entityId: id, action: 'run', after: { number, ...summary }, companyId, actor: who(user) }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
    return this.getRun(companyId, id);
  }
  runs(companyId: string) { return this.q(`SELECT id, number, start_date::text AS start_date, horizon_days, summary, created_at FROM mfg_mrp_runs WHERE company_id = $1 ORDER BY created_at DESC LIMIT 100`, [companyId]); }
  async getRun(companyId: string, id: string) {
    const r = (await this.q(`SELECT id, number, start_date::text AS start_date, horizon_days, warehouse_id, include_sales, include_mps, summary, created_at FROM mfg_mrp_runs WHERE id = $1 AND company_id = $2`, [id, companyId]))[0];
    if (!r) throw new NotFoundException('MRP run not found');
    const items = await this.q(`SELECT i.id, i.product_id, p.sku, p.name, i.kind, i.quantity::text AS quantity, i.due_date::text AS due_date, i.release_date::text AS release_date, i.low_level, i.status, i.converted_ref FROM mfg_mrp_items i JOIN md_products p ON p.id = i.product_id WHERE i.run_id = $1 ORDER BY i.low_level, i.due_date, p.sku`, [id]);
    const messages = await this.q(`SELECT m.id, p.sku, m.code, m.message, m.ref_date::text AS ref_date FROM mfg_mrp_messages m LEFT JOIN md_products p ON p.id = m.product_id WHERE m.run_id = $1 ORDER BY m.code, p.sku`, [id]);
    return { ...r, items, messages };
  }
  /** Turns a suggestion into a draft production order (make) or a purchase requisition (buy). */
  async convert(companyId: string, user: AuthUser, itemId: string, i: { sourceLocationId?: string; outputLocationId?: string }) {
    const it = (await this.q(`SELECT i.id, i.product_id, i.kind, i.quantity::text AS quantity, i.due_date::text AS due_date, i.release_date::text AS release_date, i.status FROM mfg_mrp_items i WHERE i.id = $1 AND i.company_id = $2 FOR UPDATE`, [itemId, companyId]))[0];
    if (!it) throw new NotFoundException('Suggestion not found');
    if (it.status !== 'proposed') throw new ConflictException('The suggestion was already handled');
    let ref: string;
    if (it.kind === 'make') {
      if (!i.sourceLocationId || !i.outputLocationId) throw new BadRequestException('Choose the source and output locations for the production order');
      const o = await this.orders.create(companyId, user, { productId: it.product_id as string, quantity: it.quantity as string, plannedStart: it.release_date as string, plannedEnd: it.due_date as string, sourceLocationId: i.sourceLocationId, outputLocationId: i.outputLocationId, notes: 'From MRP' });
      ref = `mfg_order:${o.number as string}`;
    } else {
      const r = await this.reqs.create(companyId, user, { requiredDate: it.due_date as string, justification: 'Planned by MRP', lines: [{ productId: it.product_id as string, qty: it.quantity as string, neededBy: it.due_date as string }] });
      ref = `requisition:${(r as unknown as { number: string }).number}`;
    }
    await this.q(`UPDATE mfg_mrp_items SET status = 'converted', converted_ref = $2, decided_by = $3, decided_at = now() WHERE id = $1`, [itemId, ref, user.id]);
    await this.audit.record({ entity: 'mfg_mrp_item', entityId: itemId, action: 'convert', after: { ref }, companyId, actor: who(user) });
    return { id: itemId, status: 'converted', ref };
  }
  async dismiss(companyId: string, user: AuthUser, itemId: string) {
    const r = await this.q(`UPDATE mfg_mrp_items SET status = 'dismissed', decided_by = $3, decided_at = now() WHERE id = $1 AND company_id = $2 AND status = 'proposed' RETURNING id`, [itemId, companyId, user.id]);
    if (!r.length) throw new ConflictException('The suggestion does not exist or was already handled');
    await this.audit.record({ entity: 'mfg_mrp_item', entityId: itemId, action: 'dismiss', after: {}, companyId, actor: who(user) });
    return { id: itemId, status: 'dismissed' };
  }

  // ---- capacity ------------------------------------------------------------------------------------------------------
  /** Loads open production orders (and, optionally, the "make" suggestions of a run) onto the work centers. */
  async capacity(companyId: string, f: { mode: 'finite' | 'infinite'; from?: string; days?: number; runId?: string }) {
    const from = f.from ?? today(); const days = f.days ?? 30;
    const wcs = await this.q(`SELECT code, capacity_hours_day::text AS cap FROM mfg_work_centers WHERE company_id = $1 AND status = 'active'`, [companyId]);
    const capacity = new Map(wcs.map((w) => [w.code as string, D(w.cap as string).times(60).toNumber()]));
    const jobs: CapJob[] = [];
    const opRows = await this.q(`SELECT o.id, o.number, p.sku, COALESCE(o.planned_start, current_date)::text AS s, COALESCE(o.planned_end, current_date + 14)::text AS e, x.seq, w.code AS wc,
        ((x.setup_minutes * CASE WHEN x.qty_good > 0 THEN 0 ELSE 1 END) + x.run_minutes * GREATEST(o.quantity - x.qty_good, 0)) / (w.efficiency_pct / 100) AS minutes
      FROM mfg_order_ops x JOIN mfg_orders o ON o.id = x.order_id JOIN md_products p ON p.id = o.product_id JOIN mfg_work_centers w ON w.id = x.work_center_id
      WHERE o.company_id = $1 AND o.status IN ('released', 'in_progress') AND x.status = 'pending' ORDER BY o.number, x.seq`, [companyId]);
    const byJob = new Map<string, CapJob>();
    for (const r of opRows) { const j = byJob.get(r.id as string) ?? { id: r.id as string, label: `${r.number as string} · ${r.sku as string}`, startDate: r.s as string, dueDate: r.e as string, ops: [] }; j.ops.push({ seq: r.seq as number, workCenter: r.wc as string, minutes: Number(r.minutes) }); byJob.set(r.id as string, j); }
    jobs.push(...byJob.values());
    if (f.runId) {
      const items = await this.q(`SELECT i.id, p.sku, i.quantity::text AS qty, i.release_date::text AS s, i.due_date::text AS e, r.id AS routing_id FROM mfg_mrp_items i JOIN md_products p ON p.id = i.product_id JOIN mfg_boms b ON b.product_id = i.product_id AND b.status = 'active' JOIN mfg_routings r ON r.id = b.routing_id WHERE i.run_id = $1 AND i.company_id = $2 AND i.kind = 'make' AND i.status = 'proposed'`, [f.runId, companyId]);
      for (const it of items) {
        const ops = await this.q(`SELECT x.seq, w.code AS wc, (x.setup_minutes + x.run_minutes * $2::numeric) / (w.efficiency_pct / 100) AS minutes FROM mfg_routing_ops x JOIN mfg_work_centers w ON w.id = x.work_center_id WHERE x.routing_id = $1 ORDER BY x.seq`, [it.routing_id, it.qty]);
        jobs.push({ id: it.id as string, label: `MRP · ${it.sku as string} × ${Number(it.qty)}`, startDate: it.s as string, dueDate: it.e as string, ops: ops.map((o) => ({ seq: o.seq as number, workCenter: o.wc as string, minutes: Number(o.minutes) })) });
      }
    }
    return { mode: f.mode, from, days, ...capacityPlan(jobs, capacity, f.mode, from, days) };
  }
}
