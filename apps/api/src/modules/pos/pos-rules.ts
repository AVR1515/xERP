import Decimal from 'decimal.js';

const D = (v: unknown) => new Decimal(String(v ?? 0));
const r2 = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
export type PayMethod = 'cash' | 'card' | 'other';
export interface SaleLine { qty: string; unitPrice: string; discountPct?: string }
export interface Payment { method: PayMethod; amount: string }

/** Line amount = qty × unit price less the discount, rounded to cents half-even; tax is the rate over the rounded subtotal. */
export function lineAmount(l: SaleLine): string { return r2(D(l.qty).times(l.unitPrice).times(new Decimal(1).minus(D(l.discountPct).div(100)))).toFixed(2); }
export function saleTotals(lines: SaleLine[], taxRate: string) {
  const amounts = lines.map(lineAmount);
  const subtotal = amounts.reduce((s, a) => s.plus(a), new Decimal(0));
  const tax = r2(subtotal.times(taxRate));
  return { amounts, subtotal: subtotal.toFixed(2), tax: tax.toFixed(2), total: subtotal.plus(tax).toFixed(2) };
}

/** Tendered payments must cover the total. Only cash can exceed it (that excess is the change); non-cash payments never exceed what is still due. */
export function settle(total: string, payments: Payment[]): { ok: true; change: string; cash: string } | { ok: false; error: string } {
  if (!payments.length) return { ok: false, error: 'Add at least one payment' };
  if (payments.some((p) => D(p.amount).lte(0))) return { ok: false, error: 'Payments must be positive' };
  const noncash = payments.filter((p) => p.method !== 'cash').reduce((s, p) => s.plus(p.amount), new Decimal(0));
  const cash = payments.filter((p) => p.method === 'cash').reduce((s, p) => s.plus(p.amount), new Decimal(0));
  if (noncash.gt(total)) return { ok: false, error: 'Card and other payments cannot exceed the total' };
  const paid = noncash.plus(cash);
  if (paid.lt(total)) return { ok: false, error: `Payment is short by ${D(total).minus(paid).toFixed(2)}` };
  const change = paid.minus(total);
  if (change.gt(0) && change.gte(cash)) return { ok: false, error: 'The cash received is not needed to cover the total' };
  return { ok: true, change: change.toFixed(2), cash: cash.minus(change).toFixed(2) };
}

/** Cash that should be in the drawer: opening float + net cash from completed sales + pay-ins − pay-outs. */
export function expectedCash(o: { opening: string; netCashSales: string; payIn: string; payOut: string }) {
  return D(o.opening).plus(o.netCashSales).plus(o.payIn).minus(o.payOut).toFixed(2);
}
export const cashVariance = (counted: string, expected: string) => D(counted).minus(expected).toFixed(2);

export interface JournalLine { accountId: string; debit?: string; credit?: string; description?: string }
export interface SaleAccounts { cash: string; card: string; revenue: string; tax: string | null }
/** Revenue sale: debit what was received (cash net of change, card/other to the clearing account), credit revenue and sales tax. */
export function saleJournal(s: { subtotal: string; tax: string; payments: Payment[]; change: string }, a: SaleAccounts, memo: string, reverse = false): JournalLine[] {
  const dr: JournalLine[] = []; const cr: JournalLine[] = [];
  const cash = s.payments.filter((p) => p.method === 'cash').reduce((t, p) => t.plus(p.amount), new Decimal(0)).minus(s.change);
  const card = s.payments.filter((p) => p.method !== 'cash').reduce((t, p) => t.plus(p.amount), new Decimal(0));
  if (cash.gt(0)) dr.push({ accountId: a.cash, debit: cash.toFixed(2), description: memo });
  if (card.gt(0)) dr.push({ accountId: a.card, debit: card.toFixed(2), description: memo });
  if (D(s.subtotal).gt(0)) cr.push({ accountId: a.revenue, credit: D(s.subtotal).toFixed(2), description: memo });
  if (D(s.tax).gt(0) && a.tax) cr.push({ accountId: a.tax, credit: D(s.tax).toFixed(2), description: memo });
  if (!reverse) return [...dr, ...cr];
  return [...cr.map((l) => ({ accountId: l.accountId, debit: l.credit, description: l.description })), ...dr.map((l) => ({ accountId: l.accountId, credit: l.debit, description: l.description }))];
}
export const journalBalanced = (lines: JournalLine[]) => lines.reduce((s, l) => s.plus(l.debit ?? 0).minus(l.credit ?? 0), new Decimal(0)).isZero();
