/** Terminal-side money math and the offline queue. The totals use exactly the server's rules (line amounts rounded half-even to cents, tax over the subtotal), so a sale rung up offline syncs with the same total. */
const E6 = 1_000_000n;
const scale = (v: string, dp: number): bigint => {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(v.trim());
  if (!m) throw new Error(`Invalid number: ${v}`);
  const frac = (m[2] ?? '').padEnd(dp, '0').slice(0, dp);
  return BigInt(m[1]! + frac);
};
/** n / d rounded half-even (both positive). */
function divHalfEven(n: bigint, d: bigint): bigint {
  const q = n / d; const r = n % d; const twice = r * 2n;
  if (twice > d) return q + 1n;
  if (twice < d) return q;
  return q % 2n === 0n ? q : q + 1n;
}
export const cents = (c: bigint): string => `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;
export interface CartLine { productId: string; qty: string; unitPrice: string; discountPct?: string }
export function lineCents(l: CartLine): bigint {
  const q = scale(l.qty, 6), p = scale(l.unitPrice, 6), d = scale(l.discountPct ?? '0', 4);
  return divHalfEven(q * p * (E6 - d) * 100n, 10n ** 18n);
}
export function totals(lines: CartLine[], taxRate: string) {
  const subtotal = lines.reduce((s, l) => s + lineCents(l), 0n);
  const tax = divHalfEven(subtotal * scale(taxRate, 6), E6);
  return { subtotal: cents(subtotal), tax: cents(tax), total: cents(subtotal + tax), totalCents: subtotal + tax };
}
/** Change for a cash tender; null when the cash does not cover the total. */
export function changeFor(total: string, tendered: string): string | null {
  const t = scale(total, 2), c = scale(tendered, 2);
  return c < t ? null : cents(c - t);
}

export interface QueuedSale { clientId: string; registerId: string; soldAt: string; customerId?: string | null; expectedTotal: string; lines: CartLine[]; payments: { method: 'cash' | 'card' | 'other'; amount: string }[]; error?: string }
export interface Store { getItem(k: string): string | null; setItem(k: string, v: string): void }
export const queueKey = (companyId: string) => `xerp.pos.queue.${companyId}`;
export function readQueue(s: Store, companyId: string): QueuedSale[] { try { return JSON.parse(s.getItem(queueKey(companyId)) ?? '[]') as QueuedSale[]; } catch { return []; } }
export function writeQueue(s: Store, companyId: string, q: QueuedSale[]) { s.setItem(queueKey(companyId), JSON.stringify(q)); }
export function enqueue(s: Store, companyId: string, sale: QueuedSale): QueuedSale[] {
  const q = readQueue(s, companyId);
  if (!q.some((x) => x.clientId === sale.clientId)) q.push(sale);
  writeQueue(s, companyId, q); return q;
}
export interface SyncResult { clientId: string; status: 'synced' | 'duplicate' | 'rejected'; error?: string }
/** Keeps what the server did not accept (marked with its error) and drops what synced or was already known. */
export function applySync(s: Store, companyId: string, results: SyncResult[]): QueuedSale[] {
  const byId = new Map(results.map((r) => [r.clientId, r]));
  const q = readQueue(s, companyId).flatMap((x) => { const r = byId.get(x.clientId); return !r ? [x] : r.status === 'rejected' ? [{ ...x, error: r.error }] : []; });
  writeQueue(s, companyId, q); return q;
}
export const isNetworkError = (e: unknown) => e instanceof TypeError;
