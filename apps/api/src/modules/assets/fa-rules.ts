import Decimal from 'decimal.js';
import { z } from 'zod';

export const METHODS = ['straight_line', 'declining_balance', 'sum_of_digits'] as const;
export type Method = (typeof METHODS)[number];
const D = (v: Decimal.Value) => new Decimal(v);
const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = z.string().regex(/^\d{1,14}(\.\d{1,2})?$/);
const method = z.enum(METHODS);
export const bookIn = z.object({ code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(80) });
export const classIn = z.object({ code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(80), assetAccountId: uuid, accumAccountId: uuid, expenseAccountId: uuid, gainLossAccountId: uuid, method: method.optional(), lifeMonths: z.number().int().min(1).max(1200), salvagePct: z.string().regex(/^\d{1,3}(\.\d{1,3})?$/).optional(), dbFactor: z.string().regex(/^\d(\.\d{1,2})?$/).optional() });
export const assetIn = z.object({ name: z.string().trim().min(1).max(160), classId: uuid, acquisitionDate: date, cost: money.refine((v) => Number(v) > 0, 'must be greater than zero'), serialNo: z.string().trim().max(80).nullable().optional(), location: z.string().trim().max(120).nullable().optional(), costCenterId: uuid.nullable().optional() });
export const serviceIn = z.object({ inServiceDate: date, books: z.array(z.object({ bookId: uuid, method: method.optional(), lifeMonths: z.number().int().min(1).max(1200).optional(), salvageValue: money.optional() })).optional() });
export const runIn = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/) });
export const transferIn = z.object({ date, costCenterId: uuid.nullable().optional(), location: z.string().trim().max(120).nullable().optional() }).refine((v) => v.costCenterId !== undefined || v.location !== undefined, 'Give a cost center or a location');
export const revalueIn = z.object({ date, newCost: money.refine((v) => Number(v) > 0), surplusAccountId: uuid });
export const disposeIn = z.object({ date, proceeds: money.optional(), proceedsAccountId: uuid.optional() });

/** Months elapsed between two first-of-month dates (`YYYY-MM-01`). */
export const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));
export const firstOfMonth = (d: string) => `${d.slice(0, 7)}-01`;
export function addMonthsFirst(d: string, n: number): string { const t = Number(d.slice(5, 7)) - 1 + n; const y = Number(d.slice(0, 4)) + Math.floor(t / 12); return `${y}-${String(((t % 12) + 12) % 12 + 1).padStart(2, '0')}-01`; }
export const lastOfMonth = (first: string) => { const y = Number(first.slice(0, 4)); const m = Number(first.slice(5, 7)); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

export interface DepInput { method: Method; cost: string; salvage: string; lifeMonths: number; index: number; accumulated: string; dbFactor?: string }
/**
 * Depreciation of month `index` (0-based, full-month convention). Never takes the book below salvage; the last month
 * absorbs rounding so that the total equals cost − salvage exactly.
 *  - straight line: remaining depreciable ÷ remaining months (also correct after a revaluation);
 *  - declining balance: NBV × factor ÷ life, switching to straight line when that is larger;
 *  - sum of digits: depreciable × (life − index) ÷ (life × (life + 1) ÷ 2).
 */
export function monthlyDepreciation(i: DepInput): string {
  const remaining = D(i.cost).minus(i.salvage).minus(i.accumulated); if (remaining.lte(0) || i.index >= i.lifeMonths) return '0.00';
  const left = i.lifeMonths - i.index; if (left === 1) return r2(remaining).toFixed(2);
  const sl = remaining.div(left); let amt: Decimal;
  if (i.method === 'straight_line') amt = sl;
  else if (i.method === 'declining_balance') amt = Decimal.max(D(i.cost).minus(i.accumulated).times(i.dbFactor ?? '2').div(i.lifeMonths), sl);
  else amt = D(i.cost).minus(i.salvage).times(left).div(D(i.lifeMonths).times(i.lifeMonths + 1).div(2));
  return r2(Decimal.min(amt, remaining)).toFixed(2);
}
/** Full projected schedule from month `fromIndex` with the given accumulated balance. */
export function schedule(i: Omit<DepInput, 'index' | 'accumulated'>, startPeriod: string, fromIndex = 0, accumulated = '0.00') {
  const out: { period: string; amount: string; accumulated: string; nbv: string }[] = []; let acc = D(accumulated);
  for (let n = fromIndex; n < i.lifeMonths; n++) {
    const amount = monthlyDepreciation({ ...i, index: n, accumulated: acc.toFixed(2) }); acc = acc.plus(amount);
    out.push({ period: addMonthsFirst(startPeriod, n), amount, accumulated: acc.toFixed(2), nbv: D(i.cost).minus(acc).toFixed(2) });
    if (acc.gte(D(i.cost).minus(i.salvage))) break;
  }
  return out;
}
/** Disposal: gain = proceeds − NBV (negative = loss). Lines: Dr accumulated, Dr proceeds, Dr loss / Cr gain, Cr cost. */
export function disposalResult(cost: string, accumulated: string, proceeds: string) {
  const nbv = D(cost).minus(accumulated); const gain = D(proceeds).minus(nbv);
  return { nbv: nbv.toFixed(2), gain: gain.toFixed(2) };
}
export const canDispose = (status: string) => status === 'in_service';
