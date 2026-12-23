import Decimal from 'decimal.js';
import { orderMaterials } from './order-rules';
import type { BomDef } from './bom-rules';

const D = (v: Decimal.Value) => new Decimal(v);
const q6 = (d: Decimal) => d.toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN).toFixed();

export const addDays = (iso: string, n: number): string => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const isWorkday = (iso: string): boolean => { const w = new Date(`${iso}T00:00:00Z`).getUTCDay(); return w !== 0 && w !== 6; };
export const nextWorkday = (iso: string): string => { let d = iso; while (!isWorkday(d)) d = addDays(d, 1); return d; };

export interface PlanParams { procurement: 'make' | 'buy'; leadTimeDays: number; safetyStock: string; lotMin: string; lotMultiple: string }
export interface Dated { date: string; qty: string }
export interface MrpProduct { productId: string; params: PlanParams; onHand: string; receipts: Dated[]; demand: Dated[] }
export interface Planned { productId: string; kind: 'make' | 'buy'; quantity: string; dueDate: string; releaseDate: string; level: number }
export interface Message { productId: string | null; code: 'past_due' | 'no_bom' | 'excess_receipt' | 'below_safety'; message: string; date?: string }
export interface MrpInput { startDate: string; horizonDays: number; products: Map<string, MrpProduct>; boms: Map<string, BomDef> }

/** Rounds a shortage up to the lot rules: minimum lot first, then a multiple. */
export function lotSize(shortage: string, lotMin: string, lotMultiple: string): string {
  let q = Decimal.max(D(shortage), D(lotMin));
  if (D(lotMultiple).gt(0)) q = q.div(lotMultiple).ceil().times(lotMultiple);
  return q6(q);
}

/** Low-level code: the deepest position a product takes in any BOM, so a component is planned after every parent. */
export function lowLevels(roots: string[], boms: Map<string, BomDef>): Map<string, number> {
  const level = new Map<string, number>(roots.map((r) => [r, 0]));
  const visit = (id: string, lv: number, depth: number) => {
    if (depth > 40) throw new Error('The BOM structure is nested too deeply (possible cycle)');
    for (const l of boms.get(id)?.lines ?? []) {
      if ((level.get(l.componentId) ?? -1) < lv + 1) { level.set(l.componentId, lv + 1); visit(l.componentId, lv + 1, depth + 1); }
    }
  };
  for (const r of roots) visit(r, 0, 0);
  return level;
}

export interface MrpResult { planned: Planned[]; messages: Message[]; projected: Map<string, { date: string; projected: string }[]> }

/**
 * Time-phased netting by low level. Per product and day: projected = on hand + scheduled receipts − gross demand;
 * whenever it falls below the safety stock a planned order (rounded to the lot rules) covers it on that day.
 * Planned "make" orders explode into dependent demand for the components on their release date.
 */
export function runMrp(inp: MrpInput): MrpResult {
  const { startDate, horizonDays } = inp; const end = addDays(startDate, horizonDays);
  const roots = [...inp.products.keys()].filter((id) => inp.products.get(id)!.demand.length > 0);
  const levels = lowLevels(roots, inp.boms);
  for (const id of inp.products.keys()) if (!levels.has(id)) levels.set(id, 0);
  const order = [...levels].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
  const dependent = new Map<string, Dated[]>();
  const planned: Planned[] = []; const messages: Message[] = []; const projectedOut = new Map<string, { date: string; projected: string }[]>();
  const bucket = (d: string) => (d < startDate ? startDate : d);

  for (const [pid, level] of order) {
    const p = inp.products.get(pid); if (!p) continue;
    const gross = new Map<string, Decimal>(); const rec = new Map<string, Decimal>();
    for (const x of [...p.demand, ...(dependent.get(pid) ?? [])]) { const d = bucket(x.date); if (d <= end) gross.set(d, (gross.get(d) ?? D(0)).plus(x.qty)); }
    for (const x of p.receipts) { const d = bucket(x.date); if (d <= end) rec.set(d, (rec.get(d) ?? D(0)).plus(x.qty)); }
    const safety = D(p.params.safetyStock);
    const hasBom = inp.boms.has(pid);
    let proj = D(p.onHand); const timeline: { date: string; projected: string }[] = [];
    const plannedHere: Planned[] = []; const planByDate = new Map<string, Decimal>();
    for (let d = startDate; d <= end; d = addDays(d, 1)) {
      if (!gross.has(d) && !rec.has(d) && !(d === startDate && proj.lt(safety))) { continue; }
      proj = proj.plus(rec.get(d) ?? 0).minus(gross.get(d) ?? 0);
      if (proj.lt(safety)) {
        const qty = lotSize(safety.minus(proj).toFixed(), p.params.lotMin, p.params.lotMultiple);
        proj = proj.plus(qty); planByDate.set(d, D(qty));
        const release = addDays(d, -p.params.leadTimeDays);
        const kind = p.params.procurement;
        const po: Planned = { productId: pid, kind, quantity: qty, dueDate: d, releaseDate: release, level };
        plannedHere.push(po); planned.push(po);
        if (release < startDate) messages.push({ productId: pid, code: 'past_due', message: `Needed on ${d} but the lead time of ${p.params.leadTimeDays} days means it should have started ${release}`, date: release });
        if (kind === 'make') {
          if (!hasBom) messages.push({ productId: pid, code: 'no_bom', message: 'Planned to make but the product has no active BOM; components are not planned', date: d });
          else for (const m of orderMaterials(pid, qty, inp.boms)) { const list = dependent.get(m.componentId) ?? []; list.push({ date: release < startDate ? startDate : release, qty: m.quantity }); dependent.set(m.componentId, list); }
        }
      }
      timeline.push({ date: d, projected: q6(proj) });
    }
    projectedOut.set(pid, timeline);
    // Receipts that are not needed: later projections stay above safety stock even without them.
    for (const [d, q] of rec) {
      const after = timeline.filter((t) => t.date >= d);
      const planNeeded = [...planByDate.keys()].some((x) => x >= d);
      if (!planNeeded && after.length && Decimal.min(...after.map((t) => D(t.projected))).minus(safety).gte(q)) messages.push({ productId: pid, code: 'excess_receipt', message: `The supply of ${q.toFixed()} due ${d} is not needed in the horizon`, date: d });
    }
  }
  return { planned: planned.sort((a, b) => a.level - b.level || a.dueDate.localeCompare(b.dueDate) || a.productId.localeCompare(b.productId)), messages, projected: projectedOut };
}
