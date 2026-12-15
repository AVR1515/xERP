import Decimal from 'decimal.js';

export interface Terms { dueDays: number; endOfMonth: boolean; discountPercent: string; discountDays: number }

const parse = (d: string) => new Date(`${d}T00:00:00Z`);
const fmt = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; };
const endOfMonth = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));

/** Due date and early-payment discount window for a document dated `docDate` (YYYY-MM-DD). "Net 30 EOM" = end of the month, then +30 days. */
export function termDates(docDate: string, t: Terms): { dueDate: string; discountDate: string | null; discountPercent: string } {
  const base = t.endOfMonth ? endOfMonth(parse(docDate)) : parse(docDate);
  const hasDiscount = new Decimal(t.discountPercent).gt(0);
  return {
    dueDate: fmt(addDays(base, t.dueDays)),
    discountDate: hasDiscount ? fmt(addDays(base, t.discountDays)) : null,
    discountPercent: new Decimal(t.discountPercent).toString(),
  };
}

export interface Tier { id: string; variantId: string | null; uomId: string; minQty: string; price: string }

/**
 * Picks the applicable price among a list's items for a product: variant-specific rows beat product-level rows, then the largest
 * `minQty` not above the quantity wins. `unitFactor(uomId)` converts a row's unit into the requested unit's factor so a price per
 * dozen can serve a per-each request (price scales by exact ratio).
 */
export function pickPrice(items: Tier[], q: { qty: string; variantId?: string | null; uomId: string; ratio: (fromUom: string, toUom: string) => string | null }): { price: string; itemId: string } | null {
  const qty = new Decimal(q.qty);
  const usable = items.flatMap((i) => {
    if (i.variantId && i.variantId !== q.variantId) return [];
    const r = i.uomId === q.uomId ? '1' : q.ratio(i.uomId, q.uomId); // quantity of requested unit per 1 row unit
    if (r === null) return [];
    const minInRequested = new Decimal(i.minQty).mul(r);
    if (minInRequested.gt(qty)) return [];
    return [{ i, price: new Decimal(i.price).div(r), specific: i.variantId ? 1 : 0, exact: i.uomId === q.uomId ? 1 : 0, min: minInRequested }];
  });
  usable.sort((a, b) => b.specific - a.specific || b.exact - a.exact || b.min.comparedTo(a.min));
  const best = usable[0];
  return best ? { price: best.price.toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN).toString(), itemId: best.i.id } : null;
}
