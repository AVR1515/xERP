import Decimal from 'decimal.js';
import type { LineIn } from '../gl/journal-rules';

export type ArKind = 'invoice' | 'debit_note' | 'credit_note';
export interface ArLineIn { description?: string | null; productId?: string | null; accountId?: string | null; quantity?: string; unitPrice?: string; amount?: string; taxCode?: string; costCenterId?: string | null; fundId?: string | null; dimensions?: Record<string, string> }
export interface ArLine { description: string | null; productId: string | null; accountId: string | null; quantity: string; unitPrice: string | null; amount: string; taxCode: string | null; costCenterId: string | null; fundId: string | null; dimensions: Record<string, string> }
const D = (v?: string | null) => new Decimal(v && v !== '' ? v : '0');
const round = (d: Decimal, n: number) => d.toDecimalPlaces(n, Decimal.ROUND_HALF_EVEN);

export function computeLines(lines: ArLineIn[], decimals: number) {
  const out: ArLine[] = []; const errors: string[] = [];
  lines.forEach((l, i) => {
    const qty = D(l.quantity ?? '1');
    const amount = l.amount !== undefined && l.amount !== '' ? D(l.amount) : l.unitPrice !== undefined ? qty.times(D(l.unitPrice)) : null;
    if (amount === null) { errors.push(`Line ${i + 1}: give an amount or a unit price`); return; }
    const a = round(amount, decimals);
    if (!a.gt(0)) errors.push(`Line ${i + 1}: the amount must be greater than zero`);
    if (!qty.gt(0)) errors.push(`Line ${i + 1}: the quantity must be greater than zero`);
    if (!l.accountId) errors.push(`Line ${i + 1}: choose a revenue account`);
    out.push({ description: l.description ?? null, productId: l.productId ?? null, accountId: l.accountId ?? null, quantity: qty.toFixed(), unitPrice: l.unitPrice ? D(l.unitPrice).toFixed() : null, amount: a.toFixed(decimals), taxCode: l.taxCode ?? null, costCenterId: l.costCenterId ?? null, fundId: l.fundId ?? null, dimensions: l.dimensions ?? {} });
  });
  return { lines: out, errors, subtotal: out.reduce((t, l) => t.plus(l.amount), new Decimal(0)).toFixed(decimals) };
}

export interface TaxPosting { lineNo: number; accountId: string; amount: string }
/** Invoice: Dr AR / Cr revenue per line / Cr sales tax per rate. Credit notes mirror it. */
export function journalLines(kind: ArKind, d: { lines: (ArLine & { lineNo: number })[]; total: string; taxes: TaxPosting[] }, control: string, memo: string): LineIn[] {
  const normal = kind !== 'credit_note';
  const dr = (accountId: string, amount: string, x: Partial<LineIn> = {}): LineIn => (normal ? { accountId, debit: amount, ...x } : { accountId, credit: amount, ...x });
  const cr = (accountId: string, amount: string, x: Partial<LineIn> = {}): LineIn => (normal ? { accountId, credit: amount, ...x } : { accountId, debit: amount, ...x });
  const out: LineIn[] = [dr(control, d.total, { description: memo })];
  for (const l of d.lines) out.push(cr(l.accountId!, l.amount, { description: l.description ?? memo, costCenterId: l.costCenterId, fundId: l.fundId, dimensions: l.dimensions }));
  for (const t of d.taxes) if (D(t.amount).gt(0)) out.push(cr(t.accountId, t.amount, { description: 'Sales tax' }));
  return out;
}

export const openAmount = (total: string, applied: string) => D(total).minus(applied);

export type Bucket = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus';
export const BUCKETS: Bucket[] = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'];
const dayNum = (iso: string) => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86_400_000);
/** Days past due as of a date (negative = not yet due) and its aging bucket. */
export function aging(dueDate: string, asOf: string): { daysPastDue: number; bucket: Bucket } {
  const days = dayNum(asOf) - dayNum(dueDate);
  return { daysPastDue: days, bucket: days <= 0 ? 'current' : days <= 30 ? 'd1_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'd90_plus' };
}

export interface StmtTx { date: string; type: 'invoice' | 'debit_note' | 'credit_note' | 'receipt'; reference: string; description: string; amount: string /* signed: + increases the balance */ }
/** Chronological statement with running balance; `opening` is the balance before the first transaction. */
export function runStatement(opening: string, txs: StmtTx[]) {
  const sorted = [...txs].sort((a, b) => (a.date === b.date ? a.reference.localeCompare(b.reference) : a.date < b.date ? -1 : 1));
  let bal = D(opening);
  return { lines: sorted.map((t) => { bal = bal.plus(t.amount); return { ...t, balance: bal.toFixed() }; }), closing: bal.toFixed() };
}
