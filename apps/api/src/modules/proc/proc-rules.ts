import Decimal from 'decimal.js';
import { r2 } from './requisition-rules';

export interface CmpLine { id: string; qty: string }
export interface CmpQuote { id: string; vendorId: string; lines: { rfqLineId: string; unitPrice: string; leadTimeDays: number | null }[] }

/** Bid-by-bid comparison: for each RFQ line the quoted amounts, which bid is lowest, and each vendor's total over the lines it quoted. */
export function compare(lines: CmpLine[], quotes: CmpQuote[]) {
  const rows = lines.map((l) => {
    const bids = quotes.flatMap((q) => {
      const b = q.lines.find((x) => x.rfqLineId === l.id);
      return b ? [{ quoteId: q.id, vendorId: q.vendorId, unitPrice: b.unitPrice, amount: r2(new Decimal(l.qty).mul(b.unitPrice)).toFixed(2), leadTimeDays: b.leadTimeDays }] : [];
    });
    const low = bids.length ? bids.reduce((m, b) => (new Decimal(b.unitPrice).lt(m) ? new Decimal(b.unitPrice) : m), new Decimal(bids[0]!.unitPrice)) : null;
    return { rfqLineId: l.id, bids: bids.map((b) => ({ ...b, lowest: low !== null && new Decimal(b.unitPrice).eq(low) })), lowestUnitPrice: low ? low.toFixed(6) : null };
  });
  const vendors = quotes.map((q) => {
    const quoted = rows.filter((r) => r.bids.some((b) => b.quoteId === q.id));
    const amount = quoted.reduce((a, r) => a.plus(r.bids.find((b) => b.quoteId === q.id)!.amount), new Decimal(0));
    return { quoteId: q.id, vendorId: q.vendorId, linesQuoted: quoted.length, coversAll: quoted.length === lines.length, total: amount.toFixed(2), lowestLines: quoted.filter((r) => r.bids.find((b) => b.quoteId === q.id)!.lowest).length };
  });
  // Cheapest complete bid, when any vendor quoted every line.
  const complete = vendors.filter((v) => v.coversAll).sort((a, b) => new Decimal(a.total).cmp(b.total));
  return { lines: rows, vendors, cheapestComplete: complete[0]?.quoteId ?? null };
}

export interface AgrLine { productId: string; unitPrice: string; maxQty: string | null; releasedQty: string }
/** Validates one release line against a blanket agreement line; returns the problems found. */
export function releaseErrors(a: { status: string; startDate: string; endDate: string; totalLimit: string | null; releasedAmount: string }, l: AgrLine | undefined, qty: string, price: string, amount: string, orderDate: string): string[] {
  const e: string[] = [];
  if (a.status !== 'active') e.push('The agreement is not active');
  if (orderDate < a.startDate || orderDate > a.endDate) e.push('The order date is outside the agreement period');
  if (!l) { e.push('The product is not covered by the agreement'); return e; }
  if (!new Decimal(price).eq(l.unitPrice)) e.push(`The agreed price is ${new Decimal(l.unitPrice).toFixed(2)}`);
  if (l.maxQty !== null && new Decimal(l.releasedQty).plus(qty).gt(l.maxQty)) e.push('The release exceeds the agreed quantity');
  if (a.totalLimit !== null && new Decimal(a.releasedAmount).plus(amount).gt(a.totalLimit)) e.push('The release exceeds the agreement limit');
  return e;
}

/** Order status after receipts: nothing received → approved; some → partially_received; all → received. */
export function receiptStatus(lines: { qty: string; receivedQty: string }[]): 'approved' | 'partially_received' | 'received' {
  const got = lines.filter((l) => new Decimal(l.receivedQty).gt(0));
  if (!got.length) return 'approved';
  return lines.every((l) => new Decimal(l.receivedQty).gte(l.qty)) ? 'received' : 'partially_received';
}
