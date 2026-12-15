import Decimal from 'decimal.js';
import type { LineIn } from '../gl/journal-rules';

export type ApKind = 'invoice' | 'debit_note' | 'credit_note' | 'prepayment';
export const KINDS: ApKind[] = ['invoice', 'debit_note', 'credit_note', 'prepayment'];
export const isPayable = (k: ApKind) => k === 'invoice' || k === 'debit_note';
export const isCredit = (k: ApKind) => k === 'credit_note' || k === 'prepayment';

export interface DocLineIn { description?: string | null; accountId?: string | null; quantity?: string; unitPrice?: string; amount?: string; taxAmount?: string; taxCode?: string; costCenterId?: string | null; fundId?: string | null; dimensions?: Record<string, string> }
export interface DocLine { description: string | null; accountId: string | null; quantity: string; unitPrice: string | null; amount: string; taxAmount: string; taxCode: string | null; costCenterId: string | null; fundId: string | null; dimensions: Record<string, string> }
const D = (v?: string | null) => new Decimal(v && v !== '' ? v : '0');
const round = (d: Decimal, dec: number) => d.toDecimalPlaces(dec, Decimal.ROUND_HALF_EVEN);

/** Normalises lines (amount = quantity × unit price when not given) and computes the document totals. */
export function computeDocument(lines: DocLineIn[], o: { decimals: number; withholdingRate: string }) {
  const out: DocLine[] = []; const errors: string[] = [];
  lines.forEach((l, i) => {
    const qty = D(l.quantity ?? '1');
    const amount = l.amount !== undefined && l.amount !== '' ? D(l.amount) : l.unitPrice !== undefined ? qty.times(D(l.unitPrice)) : null;
    if (amount === null) { errors.push(`Line ${i + 1}: give an amount or a unit price`); return; }
    const a = round(amount, o.decimals), t = round(D(l.taxAmount), o.decimals);
    if (!a.gt(0)) errors.push(`Line ${i + 1}: the amount must be greater than zero`);
    if (!qty.gt(0)) errors.push(`Line ${i + 1}: the quantity must be greater than zero`);
    out.push({ description: l.description ?? null, accountId: l.accountId ?? null, quantity: qty.toFixed(), unitPrice: l.unitPrice ? D(l.unitPrice).toFixed() : null, amount: a.toFixed(o.decimals), taxAmount: t.toFixed(o.decimals), taxCode: l.taxCode ?? null, costCenterId: l.costCenterId ?? null, fundId: l.fundId ?? null, dimensions: l.dimensions ?? {} });
  });
  const subtotal = out.reduce((t, l) => t.plus(l.amount), new Decimal(0));
  const tax = out.reduce((t, l) => t.plus(l.taxAmount), new Decimal(0));
  const withholding = round(subtotal.times(o.withholdingRate), o.decimals);
  return { lines: out, errors, subtotal: subtotal.toFixed(o.decimals), taxTotal: tax.toFixed(o.decimals), withholdingTotal: withholding.toFixed(o.decimals), total: subtotal.plus(tax).toFixed(o.decimals) };
}

export interface UseTaxPosting { lineNo: number; accountId: string; amount: string }
export interface Accounts { control: string; advances: string | null; withholding: string | null }

/** Journal lines of a posted document. Credit notes mirror invoices; prepayments debit Advances to suppliers instead of expenses. */
export function journalLines(kind: ApKind, d: { lines: (DocLine & { lineNo: number })[]; total: string; withholdingTotal: string; useTax: UseTaxPosting[] }, a: Accounts, memo: string): LineIn[] {
  const normal = kind !== 'credit_note';
  const dr = (accountId: string, amount: string, extra: Partial<LineIn> = {}): LineIn => (normal ? { accountId, debit: amount, ...extra } : { accountId, credit: amount, ...extra });
  const cr = (accountId: string, amount: string, extra: Partial<LineIn> = {}): LineIn => (normal ? { accountId, credit: amount, ...extra } : { accountId, debit: amount, ...extra });
  const out: LineIn[] = [];
  if (kind === 'prepayment') {
    out.push(dr(a.advances!, d.total, { description: memo }), cr(a.control, d.total, { description: memo }));
    return out;
  }
  for (const l of d.lines) {
    const cost = D(l.amount).plus(l.taxAmount).toFixed();
    out.push(dr(l.accountId!, cost, { description: l.description ?? memo, costCenterId: l.costCenterId, fundId: l.fundId, dimensions: l.dimensions }));
  }
  for (const u of d.useTax) {
    const l = d.lines.find((x) => x.lineNo === u.lineNo)!;
    out.push(dr(l.accountId!, u.amount, { description: 'Use tax', costCenterId: l.costCenterId, fundId: l.fundId, dimensions: l.dimensions }), cr(u.accountId, u.amount, { description: 'Use tax payable' }));
  }
  const wh = D(d.withholdingTotal);
  out.push(cr(a.control, D(d.total).minus(wh).toFixed(), { description: memo }));
  if (wh.gt(0)) out.push(cr(a.withholding!, wh.toFixed(), { description: 'Withholding' }));
  return merge(out);
}
/** Lines with the same account and coordinates but opposite sides stay as they are; only exact duplicates are not merged (traceability). */
const merge = (l: LineIn[]) => l.filter((x) => D(x.debit).gt(0) || D(x.credit).gt(0));

export interface Amounts { kind: ApKind; total: string; withholdingTotal: string; applied: string; paid: string }
/** Amount still payable to the supplier (invoices, debit notes, prepayments). */
export const openPayable = (x: Amounts) => (isCredit(x.kind) && x.kind === 'credit_note' ? new Decimal(0) : D(x.total).minus(x.withholdingTotal).minus(x.kind === 'prepayment' ? 0 : x.applied).minus(x.paid));
/** Credit still available to apply against invoices (credit notes and prepayments). */
export const availableCredit = (x: Amounts) => (x.kind === 'credit_note' ? D(x.total).minus(x.applied).minus(x.paid) : x.kind === 'prepayment' ? D(x.total).minus(x.applied) : new Decimal(0));
