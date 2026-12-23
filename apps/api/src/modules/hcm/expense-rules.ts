import Decimal from 'decimal.js';
import { z } from 'zod';
import { isoDate, uuid } from './hcm-rules';

export const expenseLine = z.object({
  expenseDate: isoDate, categoryId: uuid, description: z.string().trim().min(1).max(200),
  amount: z.string().regex(/^\d{1,12}(\.\d{1,2})?$/).optional(), quantity: z.string().regex(/^\d{1,4}(\.\d{1,2})?$/).optional(),
  hasReceipt: z.boolean().optional(), receiptRef: z.string().trim().max(200).nullable().optional(),
});
export interface CategoryRule { code: string; receiptRequiredOver: string; perDiemRate: string | null }
export interface LineInput { expenseDate: string; description: string; amount?: string; quantity?: string; hasReceipt?: boolean }

/** Final amount of a line: per-diem categories are priced by the company rate × days (any typed amount is ignored). */
export function lineAmount(cat: CategoryRule, l: LineInput): { amount: Decimal; quantity: Decimal | null } {
  if (cat.perDiemRate !== null) {
    const q = new Decimal(l.quantity ?? '0');
    if (q.lte(0)) throw new Error(`${cat.code}: enter the number of days`);
    return { amount: q.times(cat.perDiemRate).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN), quantity: q };
  }
  const a = new Decimal(l.amount ?? '0');
  if (a.lte(0)) throw new Error(`${cat.code}: the amount must be greater than zero`);
  return { amount: a.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN), quantity: null };
}

/** Policy problems that block submission: missing receipts over the category limit and future dates. */
export function policyErrors(cat: CategoryRule, l: { expenseDate: string; amount: Decimal; hasReceipt: boolean }, today: string): string[] {
  const out: string[] = [];
  if (l.expenseDate > today) out.push(`${cat.code}: the expense date cannot be in the future`);
  if (cat.perDiemRate === null && !l.hasReceipt && l.amount.gt(cat.receiptRequiredOver)) out.push(`${cat.code}: a receipt is required over ${cat.receiptRequiredOver}`);
  return out;
}

/** Keys of lines that repeat inside the same report (same date, category and amount). */
export function duplicateKeys(lines: { expenseDate: string; categoryId: string; amount: string }[]): string[] {
  const seen = new Set<string>(); const dup = new Set<string>();
  for (const l of lines) { const k = `${l.expenseDate}|${l.categoryId}|${new Decimal(l.amount).toFixed(2)}`; if (seen.has(k)) dup.add(k); seen.add(k); }
  return [...dup];
}
