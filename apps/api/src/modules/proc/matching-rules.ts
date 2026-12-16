import Decimal from 'decimal.js';
import { r2 } from './requisition-rules';

export interface Tolerances { qtyPct: string; pricePct: string; amount: string }
export interface MatchInput {
  qty: string; unitPrice: string; lineTotal: string;
  po: { status: string; qty: string; price: string };
  receivedNet: string;      // received minus returned, in the order line's unit
  invoicedBefore: string;   // quantity already billed on other live invoices
}
export interface MatchException { code: 'order_not_approved' | 'qty_exceeds_received' | 'qty_exceeds_ordered' | 'price_variance'; message: string }
export interface MatchResult { exceptions: MatchException[]; varianceAmount: string; poValue: string }

const f = (d: Decimal.Value) => new Decimal(d).toFixed();

/** Evaluates one invoice line against its order line and the goods actually received. Cheaper-than-ordered prices are favourable and never an exception. */
export function evaluateMatch(i: MatchInput, tol: Tolerances): MatchResult {
  const ex: MatchException[] = [];
  const qty = new Decimal(i.qty);
  const poValue = r2(qty.mul(i.po.price));
  const varianceAmount = new Decimal(i.lineTotal).minus(poValue);
  if (!['approved', 'partially_received', 'received', 'closed'].includes(i.po.status)) ex.push({ code: 'order_not_approved', message: `The purchase order is ${i.po.status.replace('_', ' ')}` });
  const q = new Decimal(1).plus(new Decimal(tol.qtyPct).div(100));
  const billable = new Decimal(i.receivedNet).minus(i.invoicedBefore);
  if (qty.gt(billable.mul(q))) ex.push({ code: 'qty_exceeds_received', message: `Invoiced ${f(qty)} but only ${f(Decimal.max(billable, 0))} received and not yet invoiced` });
  if (new Decimal(i.invoicedBefore).plus(qty).gt(new Decimal(i.po.qty).mul(q))) ex.push({ code: 'qty_exceeds_ordered', message: `Invoiced quantity would exceed the ${f(i.po.qty)} ordered` });
  const diff = new Decimal(i.unitPrice).minus(i.po.price);
  if (diff.gt(0)) {
    const pct = diff.div(i.po.price || 1).mul(100);
    const overPct = new Decimal(i.po.price).gt(0) ? pct.gt(tol.pricePct) : true;
    if (overPct && diff.mul(qty).gt(tol.amount)) ex.push({ code: 'price_variance', message: `Invoice price ${f(i.unitPrice)} is above the order price ${f(i.po.price)}` });
  }
  return { exceptions: ex, varianceAmount: varianceAmount.toFixed(2), poValue: poValue.toFixed(2) };
}

/** Journal lines that move the price variance out of the clearing account: positive → expense, negative → credit. */
export function varianceLines(rows: { varianceAmount: string }[], grni: string, ppv: string, memo: string) {
  const net = rows.reduce((a, r) => a.plus(r.varianceAmount), new Decimal(0));
  if (net.isZero()) return null;
  const v = net.abs().toFixed(2);
  return net.gt(0)
    ? [{ accountId: ppv, debit: v, description: memo }, { accountId: grni, credit: v, description: memo }]
    : [{ accountId: grni, debit: v, description: memo }, { accountId: ppv, credit: v, description: memo }];
}
