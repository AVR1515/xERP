import Decimal from 'decimal.js';
import type { BomDef } from './bom-rules';

const D = (v: Decimal.Value) => new Decimal(v);
const r6 = (d: Decimal) => d.toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN);
const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

export interface Conv { labor: string; overhead: string }
export interface RollLine { componentId: string; quantity: string; unitCost: string; cost: string; rolled: boolean }
export interface Rollup { material: string; labor: string; overhead: string; total: string; lines: RollLine[]; missing: string[] }

/**
 * Standard cost per unit, rolled up through the BOMs: purchased components at their stock cost, made components at their own rolled cost,
 * plus the conversion (labor/overhead) of each level. `buyCost` returns null when a purchased item has no cost yet (counted as zero and reported).
 */
export function rollup(productId: string, boms: Map<string, BomDef>, buyCost: (id: string) => string | null, conv: (id: string) => Conv): Rollup {
  const memo = new Map<string, Rollup>();
  const go = (id: string, depth: number): Rollup => {
    if (depth > 30) throw new Error('The BOM is nested too deeply (possible cycle)');
    const m = memo.get(id); if (m) return m;
    const bom = boms.get(id); const missing: string[] = [];
    let material = D(0); const lines: RollLine[] = [];
    for (const l of bom?.lines ?? []) {
      const qty = D(l.quantity).times(D(1).plus(D(l.scrapPct).div(100))).div(bom!.baseQuantity);
      const sub = boms.has(l.componentId) ? go(l.componentId, depth + 1) : null;
      const unit = sub ? D(sub.total) : D(buyCost(l.componentId) ?? 0);
      if (sub) missing.push(...sub.missing); else if (buyCost(l.componentId) === null) missing.push(l.componentId);
      const cost = qty.times(unit); material = material.plus(cost);
      lines.push({ componentId: l.componentId, quantity: r6(qty).toFixed(), unitCost: r6(unit).toFixed(), cost: r6(cost).toFixed(), rolled: !!sub });
    }
    const c = conv(id);
    const res: Rollup = { material: r6(material).toFixed(), labor: r6(D(c.labor)).toFixed(), overhead: r6(D(c.overhead)).toFixed(), total: r6(material.plus(c.labor).plus(c.overhead)).toFixed(), lines, missing: [...new Set(missing)] };
    memo.set(id, res); return res;
  };
  return go(productId, 0);
}

export interface OpCost { setupMinutes: string; runMinutes: string; efficiencyPct: string; laborRate: string; overheadRate: string; actualMinutes: string; qtyGood: string }
/** Minutes charged to an operation: the recorded actual time, or the standard time for what was produced when nothing was recorded. */
export function opMinutes(o: OpCost): Decimal {
  if (D(o.actualMinutes).gt(0)) return D(o.actualMinutes);
  if (D(o.qtyGood).lte(0)) return D(0);
  return D(o.setupMinutes).plus(D(o.runMinutes).times(o.qtyGood)).div(D(o.efficiencyPct).div(100));
}
export function conversionCost(ops: OpCost[]): { minutes: string; labor: string; overhead: string } {
  let m = D(0), l = D(0), o = D(0);
  for (const op of ops) { const x = opMinutes(op); m = m.plus(x); l = l.plus(x.div(60).times(op.laborRate)); o = o.plus(x.div(60).times(op.overheadRate)); }
  return { minutes: m.toFixed(2), labor: r2(l).toFixed(2), overhead: r2(o).toFixed(2) };
}
/** Standard conversion per unit of a routing run in a lot of `lot` units. */
export function standardConversion(ops: Omit<OpCost, 'actualMinutes' | 'qtyGood'>[], lot: string): { labor: string; overhead: string; minutes: string } {
  let m = D(0), l = D(0), o = D(0);
  for (const op of ops) { const x = D(op.setupMinutes).plus(D(op.runMinutes).times(lot)).div(D(op.efficiencyPct).div(100)); m = m.plus(x); l = l.plus(x.div(60).times(op.laborRate)); o = o.plus(x.div(60).times(op.overheadRate)); }
  const per = (v: Decimal) => r6(v.div(lot)).toFixed();
  return { labor: per(l), overhead: per(o), minutes: r6(m.div(lot)).toFixed() };
}

export interface CostReport {
  goodQuantity: string;
  standard: { material: string; labor: string; overhead: string; total: string };
  actual: { material: string; labor: string; overhead: string; total: string; unit: string | null };
  variance: { material: string; usage: string; priceMix: string; labor: string; overhead: string; total: string };
}
/** Actual vs standard for what was produced. A positive variance means the order cost more than standard (unfavorable). */
export function costReport(i: { good: string; stdMaterial: string; stdLabor: string; stdOverhead: string; material: string; labor: string; overhead: string; mats: { required: string; issued: string; stdUnit: string; orderQty: string }[] }): CostReport {
  const good = D(i.good);
  const sm = r2(D(i.stdMaterial).times(good)), sl = r2(D(i.stdLabor).times(good)), so = r2(D(i.stdOverhead).times(good));
  const am = r2(D(i.material)), al = r2(D(i.labor)), ao = r2(D(i.overhead));
  // usage: quantity consumed beyond what the good output should have used, at standard prices
  let usage = D(0);
  for (const m of i.mats) { const stdQty = D(m.required).div(m.orderQty).times(good); usage = usage.plus(D(m.issued).minus(stdQty).times(m.stdUnit)); }
  const matVar = am.minus(sm); const us = r2(usage);
  const total = am.plus(al).plus(ao);
  return {
    goodQuantity: good.toFixed(),
    standard: { material: sm.toFixed(2), labor: sl.toFixed(2), overhead: so.toFixed(2), total: sm.plus(sl).plus(so).toFixed(2) },
    actual: { material: am.toFixed(2), labor: al.toFixed(2), overhead: ao.toFixed(2), total: total.toFixed(2), unit: good.gt(0) ? r6(total.div(good)).toFixed() : null },
    variance: { material: matVar.toFixed(2), usage: us.toFixed(2), priceMix: matVar.minus(us).toFixed(2), labor: al.minus(sl).toFixed(2), overhead: ao.minus(so).toFixed(2), total: total.minus(sm).minus(sl).minus(so).toFixed(2) },
  };
}
