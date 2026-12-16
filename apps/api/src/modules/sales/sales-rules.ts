import Decimal from 'decimal.js';

export interface DiscountRule { id: string; percent: string; productId: string | null; customerId: string | null; minQty: string; validFrom: string | null; validTo: string | null; active: boolean }

/** The best (largest) applicable percentage rule for a line; rules never stack so discounts stay predictable and auditable. */
export function pickDiscount(rules: DiscountRule[], c: { productId: string | null; customerId: string; qty: string; date: string }): { ruleId: string; percent: string } | null {
  let best: DiscountRule | null = null;
  for (const r of rules) {
    if (!r.active) continue;
    if (r.productId && r.productId !== c.productId) continue;
    if (r.customerId && r.customerId !== c.customerId) continue;
    if (new Decimal(r.minQty).gt(c.qty)) continue;
    if (r.validFrom && r.validFrom > c.date) continue;
    if (r.validTo && r.validTo < c.date) continue;
    if (!best || new Decimal(r.percent).gt(best.percent)) best = r;
  }
  return best ? { ruleId: best.id, percent: new Decimal(best.percent).toFixed() } : null;
}

/** Net unit price after a percentage discount (6 decimals, half-even). */
export const netPrice = (list: string, pct: string) => new Decimal(list).mul(new Decimal(100).minus(pct)).div(100).toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN).toFixed();
/** Line amount at 2 decimals, half-even. */
export const lineAmount = (qty: string, unit: string) => new Decimal(qty).mul(unit).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2);
export const gross = (qty: string, list: string) => lineAmount(qty, list);

export interface Incoming { date: string; qty: string }
/**
 * Promised date: today when the stock on hand covers the quantity, otherwise the first arrival date at which on-hand plus the
 * cumulative inbound quantity covers it; null when even all open supply is not enough.
 */
export function promiseDate(available: string, incoming: Incoming[], qty: string, today: string): { date: string | null; fromStock: boolean; shortfall: string } {
  const need = new Decimal(qty);
  const avail = Decimal.max(new Decimal(available), 0);
  if (avail.gte(need)) return { date: today, fromStock: true, shortfall: '0' };
  let have = avail;
  for (const i of [...incoming].sort((a, b) => a.date.localeCompare(b.date))) {
    have = have.plus(i.qty);
    if (have.gte(need)) return { date: i.date < today ? today : i.date, fromStock: false, shortfall: need.minus(avail).toFixed() };
  }
  return { date: null, fromStock: false, shortfall: need.minus(have).toFixed() };
}

export interface Tier { upTo: string | null; rate: string }
export interface Plan { kind: 'flat' | 'tiered'; rate: string; tiers: Tier[] }
/** Commission on a sales base. Tiered plans are marginal: each band of the cumulative base earns its own rate (upTo null = no ceiling). */
export function commission(plan: Plan, base: string): string {
  const b = Decimal.max(new Decimal(base), 0);
  if (plan.kind === 'flat') return b.mul(plan.rate).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2);
  let prev = new Decimal(0); let total = new Decimal(0);
  for (const t of plan.tiers) {
    if (b.lte(prev)) break;
    const top = t.upTo === null ? b : Decimal.min(b, t.upTo);
    if (top.gt(prev)) total = total.plus(top.minus(prev).mul(t.rate));
    prev = top;
  }
  return total.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2);
}
/** Tiers must ascend strictly and only the last one may be open-ended. */
export function tierErrors(tiers: Tier[]): string[] {
  const e: string[] = []; let prev = new Decimal(-1);
  tiers.forEach((t, i) => {
    if (t.upTo === null) { if (i !== tiers.length - 1) e.push('Only the last tier can be open-ended'); return; }
    if (new Decimal(t.upTo).lte(prev)) e.push('Tier ceilings must increase');
    prev = new Decimal(t.upTo);
  });
  if (!tiers.length) e.push('Add at least one tier');
  return e;
}

/** Order status from what has been delivered: nothing → approved, everything → delivered, otherwise partially_delivered. */
export function deliveryStatus(lines: { qty: string; deliveredQty: string }[]): 'approved' | 'partially_delivered' | 'delivered' {
  if (!lines.length) return 'approved';
  if (lines.every((l) => new Decimal(l.deliveredQty).gte(l.qty))) return 'delivered';
  return lines.some((l) => new Decimal(l.deliveredQty).gt(0)) ? 'partially_delivered' : 'approved';
}
/** Billing progress of an order against what was ordered. */
export function invoicingStatus(lines: { qty: string; invoicedQty: string }[]): 'none' | 'partial' | 'full' {
  if (lines.every((l) => new Decimal(l.invoicedQty).lte(0))) return 'none';
  return lines.every((l) => new Decimal(l.invoicedQty).gte(l.qty)) ? 'full' : 'partial';
}
