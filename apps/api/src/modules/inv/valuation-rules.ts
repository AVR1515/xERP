import Decimal from 'decimal.js';

export type Method = 'fifo' | 'avg' | 'standard';
export const r2 = (d: Decimal.Value) => new Decimal(d).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

export interface Layer { id: string; remaining: string; value: string }

/** Consumes layers oldest-first. Fully consumed layers release their exact remaining value; partial ones are pro-rated. */
export function fifoConsume(layers: Layer[], qty: string): { used: { id: string; qty: string; value: string }[]; total: string; shortfall: string } {
  let left = new Decimal(qty);
  let total = new Decimal(0);
  const used: { id: string; qty: string; value: string }[] = [];
  for (const l of layers) {
    if (left.lte(0)) break;
    const rem = new Decimal(l.remaining);
    if (rem.lte(0)) continue;
    const take = Decimal.min(left, rem);
    const value = take.eq(rem) ? new Decimal(l.value) : r2(new Decimal(l.value).mul(take).div(rem));
    used.push({ id: l.id, qty: take.toFixed(), value: value.toFixed(2) });
    total = total.plus(value);
    left = left.minus(take);
  }
  return { used, total: total.toFixed(2), shortfall: left.toFixed() };
}

/** Splits `total` across `weights` proportionally to 2 decimals; the rounding remainder goes to the heaviest weight so the parts always sum exactly. */
export function allocateProportional(total: string, weights: string[]): string[] {
  const w = weights.map((x) => new Decimal(x));
  const sum = w.reduce((a, b) => a.plus(b), new Decimal(0));
  if (sum.lte(0)) throw new Error('Weights must add up to more than zero');
  const parts = w.map((x) => r2(new Decimal(total).mul(x).div(sum)));
  const diff = new Decimal(total).minus(parts.reduce((a, b) => a.plus(b), new Decimal(0)));
  if (!diff.isZero()) { let k = 0; w.forEach((x, i) => { if (x.gt(w[k]!)) k = i; }); parts[k] = parts[k]!.plus(diff); }
  return parts.map((p) => p.toFixed(2));
}

/** Splits a landed-cost allocation between the units still on hand (capitalised) and those already consumed (expensed). */
export function splitLanded(allocated: string, qtyIn: string, qtyRemaining: string): { inventory: string; expensed: string } {
  const a = new Decimal(allocated);
  const inv = new Decimal(qtyRemaining).gte(qtyIn) ? a : r2(a.mul(qtyRemaining).div(qtyIn));
  return { inventory: inv.toFixed(2), expensed: a.minus(inv).toFixed(2) };
}

/** Value released by an issue under moving-average or standard costing; depleting the position releases whatever value is left. */
export function issueValue(method: Method, qtyOut: string, pos: { qty: string; value: string }, standard: string | null): string {
  const out = new Decimal(qtyOut);
  if (out.gte(pos.qty)) return new Decimal(pos.value).toFixed(2);
  if (method === 'standard') return r2(out.mul(standard ?? 0)).toFixed(2);
  return r2(out.mul(pos.value).div(pos.qty)).toFixed(2);
}
