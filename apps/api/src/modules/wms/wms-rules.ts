import Decimal from 'decimal.js';
import { z } from 'zod';

export const uuid = z.string().uuid();
const pos = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).refine((v) => Number(v) > 0, 'must be greater than zero');
const nonneg = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);

export const settingsIn = z.object({ warehouseId: uuid, stagingLocationId: uuid });
export const ruleIn = z.object({ warehouseId: uuid, productId: uuid.nullable().optional(), locationId: uuid, priority: z.number().int().min(1).max(9999).optional(), maxQty: pos.nullable().optional() });
export const waveIn = z.object({ warehouseId: uuid, orderIds: z.array(uuid).min(1).max(100) });
export const pickIn = z.object({ qty: nonneg, scanLocation: z.string().trim().max(60).optional(), scanProduct: z.string().trim().max(60).optional() });
export const packIn = z.object({ orderId: uuid, lines: z.array(z.object({ taskId: uuid, qty: pos })).min(1), weightKg: pos.optional() });
export const putawayIn = z.object({ productId: uuid, fromLocationId: uuid, toLocationId: uuid, qty: pos, scanLocation: z.string().trim().max(60).optional() });

export interface Need { lineId: string; orderId: string; productId: string; qty: string }
export interface Bin { locationId: string; code: string; qty: string }
export interface Pick { lineId: string; orderId: string; productId: string; locationId: string; qty: string }
/**
 * Allocates demand to bins: a line goes whole to the first bin (in walking order) that can cover it; otherwise it takes the
 * largest bins first. Stock is consumed across lines of the same product so a wave never promises the same unit twice.
 * Returns the picks in walking order (bin code) and the shortages.
 */
export function allocatePicks(needs: Need[], binsByProduct: Map<string, Bin[]>): { picks: Pick[]; short: { lineId: string; productId: string; qty: string }[] } {
  const left = new Map<string, Map<string, Decimal>>();
  for (const [p, bins] of binsByProduct) left.set(p, new Map(bins.map((b) => [b.locationId, new Decimal(b.qty)])));
  const picks: Pick[] = []; const short: { lineId: string; productId: string; qty: string }[] = [];
  for (const n of needs) {
    const bins = [...(binsByProduct.get(n.productId) ?? [])].sort((a, b) => a.code.localeCompare(b.code));
    const stock = left.get(n.productId) ?? new Map<string, Decimal>();
    let need = new Decimal(n.qty);
    const whole = bins.find((b) => (stock.get(b.locationId) ?? new Decimal(0)).gte(need));
    const order = whole ? [whole] : [...bins].sort((a, b) => (stock.get(b.locationId) ?? new Decimal(0)).comparedTo(stock.get(a.locationId) ?? new Decimal(0)) || a.code.localeCompare(b.code));
    for (const b of order) {
      if (need.lte(0)) break;
      const have = stock.get(b.locationId) ?? new Decimal(0); if (have.lte(0)) continue;
      const take = Decimal.min(have, need);
      picks.push({ lineId: n.lineId, orderId: n.orderId, productId: n.productId, locationId: b.locationId, qty: take.toFixed() });
      stock.set(b.locationId, have.minus(take)); need = need.minus(take);
    }
    if (need.gt(0)) short.push({ lineId: n.lineId, productId: n.productId, qty: need.toFixed() });
  }
  const code = new Map([...binsByProduct.values()].flat().map((b) => [b.locationId, b.code]));
  picks.sort((a, b) => (code.get(a.locationId) ?? '').localeCompare(code.get(b.locationId) ?? '') || a.productId.localeCompare(b.productId));
  return { picks, short };
}

export interface Rule { locationId: string; productId: string | null; priority: number; maxQty: string | null }
/** Suggested putaway bins: the product's own rules first, then generic rules, then where it already lives; each respecting its capacity. */
export function suggestPutaway(rules: Rule[], productId: string, qty: string, onHand: Map<string, string>, existing: string[]): { locationId: string; reason: 'rule' | 'generic_rule' | 'existing'; room: string | null }[] {
  const out: { locationId: string; reason: 'rule' | 'generic_rule' | 'existing'; room: string | null }[] = []; const seen = new Set<string>();
  const add = (locationId: string, reason: 'rule' | 'generic_rule' | 'existing', max: string | null) => {
    if (seen.has(locationId)) return;
    const room = max === null ? null : new Decimal(max).minus(onHand.get(locationId) ?? 0);
    if (room !== null && room.lt(qty)) return; // does not fit
    seen.add(locationId); out.push({ locationId, reason, room: room === null ? null : room.toFixed() });
  };
  for (const r of [...rules].filter((r) => r.productId === productId).sort((a, b) => a.priority - b.priority)) add(r.locationId, 'rule', r.maxQty);
  for (const r of [...rules].filter((r) => r.productId === null).sort((a, b) => a.priority - b.priority)) add(r.locationId, 'generic_rule', r.maxQty);
  for (const l of existing) add(l, 'existing', null);
  return out;
}

/** A scan must match the expected thing exactly (case-insensitive, trimmed); an absent scan is allowed (manual entry). */
export function scanOk(scanned: string | undefined, accepted: (string | null | undefined)[]): boolean {
  if (scanned === undefined || scanned === '') return true;
  const s = scanned.trim().toLowerCase();
  return accepted.some((a) => !!a && a.trim().toLowerCase() === s);
}
