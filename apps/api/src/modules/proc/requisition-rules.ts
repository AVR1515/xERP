import Decimal from 'decimal.js';

export const r2 = (d: Decimal.Value) => new Decimal(d).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
export interface ReqLineIn { productId?: string | null; description?: string; qty: string; uomId?: string | null; estUnitPrice?: string; suggestedVendorId?: string | null; warehouseId?: string | null; accountId?: string | null; neededBy?: string | null }

export const lineAmount = (qty: string, price: string) => r2(new Decimal(qty).mul(price)).toFixed(2);
export const total = (amounts: string[]) => amounts.reduce((a, x) => a.plus(x), new Decimal(0)).toFixed(2);

/** Statuses in which the content may still be edited. */
export const EDITABLE = ['draft', 'rejected'];
/** Statuses from which a requisition may be cancelled (an ordered one has already been turned into purchase orders). */
export const CANCELLABLE = ['draft', 'rejected', 'pending_approval', 'approved'];

export function submitErrors(lines: { description: string | null; qty: string }[], requiredDate: string | null, today: string): string[] {
  const e: string[] = [];
  if (!lines.length) e.push('Add at least one line');
  if (requiredDate && requiredDate < today) e.push('The required date is in the past');
  return e;
}
