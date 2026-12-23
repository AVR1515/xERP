import Decimal from 'decimal.js';

export type Direction = 'in' | 'out' | 'transfer' | 'adjust';

/** System movement types seeded for every company. Transfer types are posted only by the transfer workflow. */
export const SYSTEM_MOVEMENT_TYPES: { code: string; name: string; direction: Direction }[] = [
  { code: 'RECEIPT', name: 'Goods receipt', direction: 'in' },
  { code: 'ISSUE', name: 'Goods issue', direction: 'out' },
  { code: 'ADJUSTMENT', name: 'Stock adjustment', direction: 'adjust' },
  { code: 'VENDOR_RETURN', name: 'Return to vendor', direction: 'out' },
  { code: 'CUSTOMER_RETURN', name: 'Return from customer', direction: 'in' },
  { code: 'PRODUCTION_ISSUE', name: 'Issue to production', direction: 'out' },
  { code: 'MAINTENANCE_ISSUE', name: 'Issue to maintenance', direction: 'out' },
  { code: 'PRODUCTION_RECEIPT', name: 'Receipt from production', direction: 'in' },
  { code: 'TRANSFER_OUT', name: 'Transfer out', direction: 'transfer' },
  { code: 'TRANSFER_IN', name: 'Transfer in', direction: 'transfer' },
];

/** Returns the signed quantity for a movement, or an error message. `in` must be positive, `out` is stored negative, `adjust` keeps the sign given. */
export function signedQty(direction: Direction, qty: string): { qty: string } | { error: string } {
  const q = new Decimal(qty);
  if (q.isZero()) return { error: 'Quantity must not be zero' };
  if (direction === 'in') return q.gt(0) ? { qty: q.toFixed() } : { error: 'A receipt quantity must be positive' };
  if (direction === 'out') return q.gt(0) ? { qty: q.neg().toFixed() } : { error: 'An issue quantity must be positive' };
  if (direction === 'adjust') return { qty: q.toFixed() };
  return { error: 'Transfer movements are posted by transfers only' };
}

/** Quantities are stored with 6 decimals; reject values that would lose precision. */
export function fitsScale(qty: string): boolean {
  return new Decimal(qty).decimalPlaces() <= 6;
}

export interface TransferLineState { id: string; qty: string; receivedQty: string }

/** Remaining quantity to receive per line and the resulting status after applying `receipts` (line id → qty). */
export function applyReceipt(lines: TransferLineState[], receipts: Map<string, string>): { error?: string; lines: TransferLineState[]; complete: boolean } {
  const out: TransferLineState[] = [];
  for (const l of lines) {
    const add = new Decimal(receipts.get(l.id) ?? 0);
    if (add.lt(0)) return { error: 'Received quantity cannot be negative', lines, complete: false };
    const total = new Decimal(l.receivedQty).plus(add);
    if (total.gt(l.qty)) return { error: 'Cannot receive more than was shipped', lines, complete: false };
    out.push({ ...l, receivedQty: total.toFixed() });
  }
  return { lines: out, complete: out.every((l) => new Decimal(l.receivedQty).eq(l.qty)) };
}

export type Tracking = 'none' | 'lot' | 'serial';

/** Expiry for a new lot: the given date, or manufacturing date + shelf life. */
export function expiryFor(expiry: string | null | undefined, mfg: string | null | undefined, shelfLifeDays: number | null): string | null {
  if (expiry) return expiry;
  if (mfg && shelfLifeDays) { const d = new Date(`${mfg}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + shelfLifeDays); return d.toISOString().slice(0, 10); }
  return null;
}

/** A lot may not be issued while in quarantine or after its expiry date. */
export function lotBlock(status: string, expiry: string | null, onDate: string): string | null {
  if (status === 'quarantine') return 'The lot is in quarantine';
  if (expiry && expiry < onDate) return `The lot expired on ${expiry}`;
  return null;
}

export interface LotStock { lotId: string; locationId: string; qty: string; expiry: string | null }

/** First-expired-first-out allocation across lot/location balances; lots without expiry go last. */
export function fefoAllocate(stock: LotStock[], want: string): { allocations: { lotId: string; locationId: string; qty: string }[]; shortfall: string } {
  const sorted = [...stock].sort((a, b) => (a.expiry ?? '9999-99-99').localeCompare(b.expiry ?? '9999-99-99'));
  let left = new Decimal(want);
  const allocations: { lotId: string; locationId: string; qty: string }[] = [];
  for (const s of sorted) {
    if (left.lte(0)) break;
    const q = Decimal.min(left, s.qty);
    if (q.lte(0)) continue;
    allocations.push({ lotId: s.lotId, locationId: s.locationId, qty: q.toFixed() });
    left = left.minus(q);
  }
  return { allocations, shortfall: left.toFixed() };
}
