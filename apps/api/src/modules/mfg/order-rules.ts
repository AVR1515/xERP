import Decimal from 'decimal.js';
import { z } from 'zod';
import type { BomDef } from './bom-rules';

export const OVERPRODUCTION_PCT = 10;
export const uuid = z.string().uuid();
export const qty = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a quantity with at most six decimals');
const D = (v: Decimal.Value) => new Decimal(v);
const q6 = (d: Decimal) => d.toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN).toFixed();

/**
 * Materials an order needs: the first level of the BOM scaled to the order quantity, including scrap.
 * Phantom components that have their own BOM are replaced by their components (recursively).
 */
export function orderMaterials(productId: string, quantity: string, boms: Map<string, BomDef>): { componentId: string; quantity: string }[] {
  const out = new Map<string, Decimal>();
  const walk = (id: string, q: Decimal, depth: number) => {
    if (depth > 30) throw new Error('The BOM is nested too deeply (possible cycle)');
    const bom = boms.get(id); if (!bom) return;
    const ratio = q.div(bom.baseQuantity);
    for (const l of bom.lines) {
      const need = ratio.times(l.quantity).times(D(1).plus(D(l.scrapPct).div(100)));
      if (l.phantom && boms.has(l.componentId)) walk(l.componentId, need, depth + 1); else out.set(l.componentId, (out.get(l.componentId) ?? D(0)).plus(need));
    }
  };
  walk(productId, D(quantity), 0);
  return [...out].map(([componentId, v]) => ({ componentId, quantity: q6(v.toDecimalPlaces(6, Decimal.ROUND_UP)) }));
}

/** Quantity of a by-product for a reported good quantity (per base quantity of the BOM). */
export const byproductQty = (perBase: string, baseQty: string, good: string) => q6(D(perBase).times(good).div(baseQty));

/** Share of the required materials already issued (the scarcest material decides, capped at 100%). */
export function materialCoverage(mats: { required: string; issued: string }[]): string {
  if (!mats.length) return '1';
  return q6(Decimal.min(...mats.map((m) => Decimal.min(D(m.issued).div(m.required), 1))));
}

/** Unit cost of the next finished-goods receipt: material value still in WIP spread over the units those materials cover and that are not yet reported. */
export function outputUnitCost(wipValue: string, planned: string, goodSoFar: string, reporting: string, coverage = '1'): string {
  const wip = Decimal.max(D(wipValue), 0);
  const units = Decimal.max(D(planned).times(coverage).minus(goodSoFar), D(reporting));
  return q6(wip.div(units));
}

/** Issue needed so that material consumption keeps pace with the good quantity reported (backflush). */
export function backflushIssue(required: string, issued: string, planned: string, goodAfter: string): string {
  const target = D(required).times(Decimal.min(D(goodAfter).div(planned), 1));
  const need = target.minus(issued);
  return need.gt(0) ? q6(need.toDecimalPlaces(6, Decimal.ROUND_UP)) : '0';
}

export const maxGood = (planned: string) => D(planned).times(100 + OVERPRODUCTION_PCT).div(100);

export const orderIn = z.object({ productId: uuid, quantity: qty, plannedStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), plannedEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), sourceLocationId: uuid, outputLocationId: uuid, notes: z.string().trim().max(500).nullable().optional() });
export const issueIn = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), lines: z.array(z.object({ materialId: uuid, quantity: qty, scrap: z.boolean().optional(), lotId: uuid.nullable().optional() })).min(1).max(200) });
export const reportIn = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), goodQuantity: qty, scrapQuantity: qty.optional(), backflush: z.boolean().optional(), lotNo: z.string().trim().max(60).nullable().optional(), expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() });
export const progressIn = z.object({ goodQuantity: qty, scrapQuantity: qty.optional(), minutes: z.string().regex(/^\d{1,8}(\.\d{1,2})?$/).optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
