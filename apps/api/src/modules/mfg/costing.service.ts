import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { PostingService } from '../gl/posting.service';
import type { AuthUser } from '../iam/iam.service';
import type { BomDef } from './bom-rules';
import { conversionCost, costReport, rollup, standardConversion, type CostReport, type OpCost, type Rollup } from './costing-rules';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
const FIELDS = { wipAccountId: ['wip_account_id', ['asset']], laborAppliedAccountId: ['labor_applied_account_id', ['expense', 'liability', 'asset']], overheadAppliedAccountId: ['overhead_applied_account_id', ['expense', 'liability', 'asset']], varianceAccountId: ['variance_account_id', ['expense']] } as const;
export type CostSettingsIn = { [K in keyof typeof FIELDS]?: string | null };

@Injectable()
export class CostingService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly posting: PostingService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }

  async settings(companyId: string) {
    const r = (await this.q('SELECT wip_account_id, labor_applied_account_id, overhead_applied_account_id, variance_account_id FROM mfg_settings WHERE company_id = $1', [companyId]))[0];
    return { wipAccountId: (r?.wip_account_id as string) ?? null, laborAppliedAccountId: (r?.labor_applied_account_id as string) ?? null, overheadAppliedAccountId: (r?.overhead_applied_account_id as string) ?? null, varianceAccountId: (r?.variance_account_id as string) ?? null };
  }
  async setSettings(companyId: string, user: AuthUser, i: CostSettingsIn) {
    const cur = await this.settings(companyId); const next = { ...cur, ...i } as Record<string, string | null>;
    for (const [k, [, types]] of Object.entries(FIELDS)) {
      const id = next[k]; if (!id) continue;
      const a = (await this.q('SELECT type, is_postable FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]))[0];
      if (!a || !(types as readonly string[]).includes(a.type as string) || !a.is_postable) throw new BadRequestException(`${k}: pick a postable ${types.join('/')} account of this company`);
    }
    await this.q(`INSERT INTO mfg_settings (company_id, wip_account_id, labor_applied_account_id, overhead_applied_account_id, variance_account_id) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (company_id) DO UPDATE SET wip_account_id = $2, labor_applied_account_id = $3, overhead_applied_account_id = $4, variance_account_id = $5, updated_at = now()`, [companyId, next.wipAccountId, next.laborAppliedAccountId, next.overheadAppliedAccountId, next.varianceAccountId]);
    await this.audit.record({ entity: 'mfg_settings', entityId: companyId, action: 'update', after: next, companyId, actor: { id: user.id, email: user.email } });
    return this.settings(companyId);
  }

  /** Current cost per unit of a purchased item: standard cost if the item is valued that way, else the average book value. */
  private async stockCost(companyId: string, productId: string, c?: PoolClient): Promise<string | null> {
    const r = (await this.q(`SELECT v.method, v.standard_cost::text AS std, pos.qty, pos.value FROM md_products p LEFT JOIN inv_product_valuation v ON v.product_id = p.id LEFT JOIN inv_valuation_positions pos ON pos.product_id = p.id WHERE p.id = $1 AND p.company_id = $2`, [productId, companyId], c))[0];
    if (!r) return null;
    if (r.method === 'standard' && r.std !== null) return r.std as string;
    if (r.qty !== null && D(r.qty as string).gt(0)) return D(r.value as string).div(r.qty as string).toDecimalPlaces(6).toFixed();
    const last = (await this.q(`SELECT unit_cost::text AS u FROM inv_cost_entries WHERE company_id = $1 AND product_id = $2 AND kind = 'receipt' AND unit_cost IS NOT NULL ORDER BY entry_no DESC LIMIT 1`, [companyId, productId], c))[0];
    return (last?.u as string) ?? (r.std as string | null) ?? null;
  }
  private async activeBoms(companyId: string, c?: PoolClient) {
    const rows = await this.q(`SELECT b.id, b.product_id, b.routing_id, b.base_quantity::text AS base FROM mfg_boms b WHERE b.company_id = $1 AND b.status = 'active'`, [companyId], c);
    const lines = await this.q(`SELECT l.bom_id, l.component_id, l.quantity::text AS quantity, l.scrap_pct::text AS scrap, l.phantom FROM mfg_bom_lines l JOIN mfg_boms b ON b.id = l.bom_id WHERE b.company_id = $1 AND b.status = 'active' ORDER BY l.line_no`, [companyId], c);
    const defs = new Map<string, BomDef>(); const byId = new Map(rows.map((r) => [r.id as string, r]));
    for (const r of rows) defs.set(r.product_id as string, { productId: r.product_id as string, baseQuantity: r.base as string, lines: [] });
    for (const l of lines) defs.get(byId.get(l.bom_id as string)!.product_id as string)!.lines.push({ componentId: l.component_id as string, quantity: l.quantity as string, scrapPct: l.scrap as string, phantom: l.phantom as boolean });
    return { defs, routing: new Map(rows.map((r) => [r.product_id as string, r.routing_id as string | null])) };
  }
  /** Standard cost of a product rolled up through its active BOMs and routings (labor/overhead per unit at the routing's standard times and rates). */
  async rollupFor(companyId: string, productId: string, c?: PoolClient): Promise<Rollup & { productId: string }> {
    const { defs, routing } = await this.activeBoms(companyId, c);
    if (!defs.has(productId)) throw new BadRequestException('The product has no active BOM');
    const costs = new Map<string, string | null>(); const conv = new Map<string, { labor: string; overhead: string }>();
    const ids = new Set<string>([productId]); for (const d of defs.values()) for (const l of d.lines) ids.add(l.componentId);
    for (const id of ids) {
      if (!defs.has(id)) costs.set(id, await this.stockCost(companyId, id, c));
      const rid = routing.get(id);
      if (rid) {
        const ops = await this.q(`SELECT o.setup_minutes::text AS setup, o.run_minutes::text AS run, w.efficiency_pct::text AS eff, w.labor_rate_hour::text AS lr, w.overhead_rate_hour::text AS orate FROM mfg_routing_ops o JOIN mfg_work_centers w ON w.id = o.work_center_id WHERE o.routing_id = $1`, [rid], c);
        const base = defs.get(id)!.baseQuantity;
        const s = standardConversion(ops.map((o) => ({ setupMinutes: o.setup as string, runMinutes: o.run as string, efficiencyPct: o.eff as string, laborRate: o.lr as string, overheadRate: o.orate as string })), base);
        conv.set(id, { labor: s.labor, overhead: s.overhead });
      }
    }
    try { return { productId, ...rollup(productId, defs, (id) => costs.get(id) ?? null, (id) => conv.get(id) ?? { labor: '0', overhead: '0' }) }; } catch (e) { throw new BadRequestException((e as Error).message); }
  }

  /** Stores the standard cost on a released order so that variances can be measured against it later. */
  async snapshot(c: PoolClient, companyId: string, orderId: string, productId: string) {
    const r = await this.rollupFor(companyId, productId, c);
    await this.q('UPDATE mfg_orders SET std_material = $2, std_labor = $3, std_overhead = $4 WHERE id = $1', [orderId, r.material, r.labor, r.overhead], c);
    for (const l of r.lines) await this.q('UPDATE mfg_order_materials SET std_unit_cost = $3 WHERE order_id = $1 AND component_id = $2', [orderId, l.componentId, l.unitCost], c);
    // components that appear only after explosion (phantoms) have no rolled line at this level: price them from stock
    for (const m of await this.q('SELECT component_id FROM mfg_order_materials WHERE order_id = $1 AND std_unit_cost = 0', [orderId], c)) await this.q('UPDATE mfg_order_materials SET std_unit_cost = $3 WHERE order_id = $1 AND component_id = $2', [orderId, m.component_id, (await this.stockCost(companyId, m.component_id as string, c)) ?? '0'], c);
  }

  /** Labor and overhead earned by the minutes just reported on an operation; adds them to the order's WIP. */
  async applyConversion(c: PoolClient, companyId: string, orderId: string, opId: string, minutes: string): Promise<{ labor: string; overhead: string }> {
    const w = (await this.q('SELECT w.labor_rate_hour::text AS lr, w.overhead_rate_hour::text AS orate FROM mfg_order_ops o JOIN mfg_work_centers w ON w.id = o.work_center_id WHERE o.id = $1', [opId], c))[0]!;
    const labor = D(minutes).div(60).times(w.lr as string).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN); const overhead = D(minutes).div(60).times(w.orate as string).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
    await this.q('UPDATE mfg_orders SET labor_value = labor_value + $2, overhead_value = overhead_value + $3 WHERE id = $1', [orderId, labor.toFixed(2), overhead.toFixed(2)], c);
    return { labor: labor.toFixed(2), overhead: overhead.toFixed(2) };
  }

  private async cur(companyId: string) { return (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0]!.base_currency as string; }
  /** Posts WIP absorption (Dr WIP / Cr labor applied, overhead applied). Never fails the shop-floor transaction; a failed event can be retried from the posting inbox. */
  async postConversion(companyId: string, ref: string, date: string, number: string, v: { labor: string; overhead: string }) {
    if (D(v.labor).isZero() && D(v.overhead).isZero()) return null;
    const s = await this.settings(companyId);
    if (!s.wipAccountId || !s.laborAppliedAccountId || !s.overheadAppliedAccountId) return null;
    const lines = [{ accountId: s.wipAccountId, debit: D(v.labor).plus(v.overhead).toFixed(2), credit: '0', description: `Conversion ${number}` }];
    if (D(v.labor).gt(0)) lines.push({ accountId: s.laborAppliedAccountId, debit: '0', credit: D(v.labor).toFixed(2), description: `Labor applied ${number}` });
    if (D(v.overhead).gt(0)) lines.push({ accountId: s.overheadAppliedAccountId, debit: '0', credit: D(v.overhead).toFixed(2), description: `Overhead applied ${number}` });
    try { return await this.posting.emit(companyId, { eventType: 'mfg.conversion', sourceModule: 'mfg', sourceRef: ref, date, currency: await this.cur(companyId), payload: { order: number, ...v, _journal: { description: `Production conversion · ${number}`, lines } } }); } catch { return null; }
  }
  /** Moves whatever is left in WIP when the order closes to the variance account (positive = cost more than the finished goods absorbed). */
  async postVariance(companyId: string, orderId: string, number: string, amount: string, date: string) {
    if (D(amount).isZero()) return null;
    const s = await this.settings(companyId); if (!s.wipAccountId || !s.varianceAccountId) return null;
    const a = D(amount).abs().toFixed(2); const unfav = D(amount).gt(0);
    const lines = unfav
      ? [{ accountId: s.varianceAccountId, debit: a, credit: '0', description: `Production variance ${number}` }, { accountId: s.wipAccountId, debit: '0', credit: a, description: `Close WIP ${number}` }]
      : [{ accountId: s.wipAccountId, debit: a, credit: '0', description: `Close WIP ${number}` }, { accountId: s.varianceAccountId, debit: '0', credit: a, description: `Production variance ${number}` }];
    try { return await this.posting.emit(companyId, { eventType: 'mfg.variance', sourceModule: 'mfg', sourceRef: orderId, date, currency: await this.cur(companyId), payload: { order: number, amount, _journal: { description: `Production variance · ${number}`, lines } } }); } catch { return null; }
  }

  /** Actual vs standard cost of an order, with variance analysis. */
  async orderCosts(companyId: string, orderId: string): Promise<CostReport & { orderId: string; number: string; minutes: { actual: string; standard: string }; wipBalance: string }> {
    const o = (await this.q(`SELECT id, number, qty_good::text AS good, quantity::text AS qty, std_material::text AS sm, std_labor::text AS sl, std_overhead::text AS so, material_value::text AS mv, labor_value::text AS lv, overhead_value::text AS ov, received_value::text AS rv, variance_value::text AS vv, status FROM mfg_orders WHERE id = $1 AND company_id = $2`, [orderId, companyId]))[0];
    if (!o) throw new NotFoundException('Production order not found');
    const mats = (await this.q('SELECT qty_required::text AS required, (qty_issued + qty_scrapped)::text AS issued, std_unit_cost::text AS std FROM mfg_order_materials WHERE order_id = $1', [orderId])).map((m) => ({ required: m.required as string, issued: m.issued as string, stdUnit: m.std as string, orderQty: o.qty as string }));
    const ops = await this.q('SELECT o.setup_minutes::text AS setup, o.run_minutes::text AS run, o.actual_minutes::text AS actual, o.qty_good::text AS good FROM mfg_order_ops o WHERE o.order_id = $1', [orderId]);
    const rep = costReport({ good: o.good as string, stdMaterial: o.sm as string, stdLabor: o.sl as string, stdOverhead: o.so as string, material: o.mv as string, labor: o.lv as string, overhead: o.ov as string, mats });
    const std = ops.reduce((s, x) => s.plus(D(x.setup as string).plus(D(x.run as string).times(o.good as string))), D(0));
    const act = ops.reduce((s, x) => s.plus(x.actual as string), D(0));
    return { orderId, number: o.number as string, ...rep, minutes: { actual: act.toFixed(2), standard: std.toFixed(2) }, wipBalance: D(o.mv as string).plus(o.lv as string).plus(o.ov as string).minus(o.rv as string).minus(o.vv as string).toFixed(2) };
  }
  /** Variance report across closed orders. */
  async variances(companyId: string, from?: string, to?: string) {
    const rows = await this.q(`SELECT o.id FROM mfg_orders o WHERE o.company_id = $1 AND o.status = 'completed' AND (o.std_material + o.std_labor + o.std_overhead) > 0 AND ($2::date IS NULL OR o.completed_at::date >= $2) AND ($3::date IS NULL OR o.completed_at::date <= $3) ORDER BY o.completed_at DESC LIMIT 200`, [companyId, from ?? null, to ?? null]);
    const out = [];
    for (const r of rows) { const x = await this.orderCosts(companyId, r.id as string); const o = (await this.q('SELECT p.sku FROM mfg_orders o JOIN md_products p ON p.id = o.product_id WHERE o.id = $1', [r.id])).at(0); out.push({ ...x, sku: o?.sku as string }); }
    return out;
  }
  /** Used by the shop-floor code to value conversion for progress without recorded minutes. */
  conversionFor(ops: OpCost[]) { return conversionCost(ops); }
}
