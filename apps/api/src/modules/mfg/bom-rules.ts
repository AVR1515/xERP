import Decimal from 'decimal.js';
import { z } from 'zod';

export const uuid = z.string().uuid();
export const qty = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a quantity with at most six decimals');
export const bomLineIn = z.object({ componentId: uuid, quantity: qty, scrapPct: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/).optional(), phantom: z.boolean().optional(), note: z.string().trim().max(200).nullable().optional() });
export const routingOpIn = z.object({ seq: z.number().int().positive(), name: z.string().trim().min(1).max(100), workCenterId: uuid, setupMinutes: z.string().regex(/^\d{1,8}(\.\d{1,2})?$/).optional(), runMinutes: z.string().regex(/^\d{1,8}(\.\d{1,4})?$/).optional() });

export interface BomDef { productId: string; baseQuantity: string; lines: { componentId: string; quantity: string; scrapPct: string; phantom: boolean }[] }
export interface BomNode { productId: string; quantity: string; level: number; phantom: boolean; hasBom: boolean; children: BomNode[] }
export interface Requirement { productId: string; quantity: string }

const D = (v: Decimal.Value) => new Decimal(v);
const MAX_LEVELS = 30;

/** True when adding `componentId` under `productId` would make a product contain itself, directly or through other BOMs. */
export function wouldCycle(productId: string, componentIds: string[], boms: Map<string, BomDef>): boolean {
  const seen = new Set<string>();
  const walk = (id: string): boolean => {
    if (id === productId) return true;
    if (seen.has(id)) return false; seen.add(id);
    return (boms.get(id)?.lines ?? []).some((l) => walk(l.componentId));
  };
  return componentIds.some(walk);
}

/**
 * Explodes a product into its multi-level tree and the flat list of purchased/stocked requirements.
 * Quantity per component = line qty × (1 + scrap%) × parent qty / parent base quantity.
 * Phantom components are exploded through (never become requirements themselves) when they have a BOM.
 */
export function explode(productId: string, quantity: string, boms: Map<string, BomDef>): { tree: BomNode; requirements: Requirement[] } {
  const flat = new Map<string, Decimal>();
  const build = (id: string, q: Decimal, level: number, phantom: boolean): BomNode => {
    if (level > MAX_LEVELS) throw new Error('The BOM is nested too deeply (possible cycle)');
    const bom = boms.get(id);
    const node: BomNode = { productId: id, quantity: q.toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN).toString(), level, phantom, hasBom: !!bom, children: [] };
    if (!bom) { if (level > 0) flat.set(id, (flat.get(id) ?? D(0)).plus(q)); return node; }
    const ratio = q.div(bom.baseQuantity);
    for (const l of bom.lines) {
      const need = ratio.times(l.quantity).times(D(1).plus(D(l.scrapPct).div(100)));
      const child = build(l.componentId, need, level + 1, l.phantom);
      node.children.push(child);
    }
    return node;
  };
  const tree = build(productId, D(quantity), 0, false);
  const requirements = [...flat].map(([id, v]) => ({ productId: id, quantity: v.toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN).toString() })).sort((a, b) => a.productId.localeCompare(b.productId));
  return { tree, requirements };
}

export interface OpDef { seq: number; setupMinutes: string; runMinutes: string; efficiencyPct: string; laborRate: string; overheadRate: string; capacityHoursDay: string }
/** Time and conversion cost of running `quantity` units through a routing (efficiency lengthens the time). */
export function routingLoad(ops: OpDef[], quantity: string) {
  let minutes = D(0); let cost = D(0);
  const perOp = ops.map((o) => {
    const m = D(o.setupMinutes).plus(D(o.runMinutes).times(quantity)).div(D(o.efficiencyPct).div(100));
    const c = m.div(60).times(D(o.laborRate).plus(o.overheadRate));
    minutes = minutes.plus(m); cost = cost.plus(c);
    return { seq: o.seq, minutes: m.toFixed(2, Decimal.ROUND_HALF_EVEN), cost: c.toFixed(2, Decimal.ROUND_HALF_EVEN), days: m.div(60).div(o.capacityHoursDay).toFixed(2, Decimal.ROUND_HALF_EVEN) };
  });
  return { totalMinutes: minutes.toFixed(2, Decimal.ROUND_HALF_EVEN), conversionCost: cost.toFixed(2, Decimal.ROUND_HALF_EVEN), operations: perOp };
}
