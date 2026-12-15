import Decimal from 'decimal.js';

export type Direction = 'in' | 'out' | 'transfer' | 'adjust';

/** System movement types seeded for every company. Transfer types are posted only by the transfer workflow. */
export const SYSTEM_MOVEMENT_TYPES: { code: string; name: string; direction: Direction }[] = [
  { code: 'RECEIPT', name: 'Goods receipt', direction: 'in' },
  { code: 'ISSUE', name: 'Goods issue', direction: 'out' },
  { code: 'ADJUSTMENT', name: 'Stock adjustment', direction: 'adjust' },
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
