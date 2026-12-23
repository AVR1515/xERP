import Decimal from 'decimal.js';
import { z } from 'zod';

const D = (v: Decimal.Value) => new Decimal(v);
const uuid = z.string().uuid();
const money = z.string().regex(/^\d{1,14}(\.\d{1,2})?$/);
const month = z.number().int().min(1).max(12);
export const budgetIn = z.object({ name: z.string().trim().min(1).max(80), year: z.number().int().min(2000).max(2200), kind: z.enum(['budget', 'forecast']).optional(), controlMode: z.enum(['none', 'warn', 'block']).optional(), notes: z.string().trim().max(500).nullable().optional() });
export const budgetUpdateIn = z.object({ name: z.string().trim().min(1).max(80).optional(), controlMode: z.enum(['none', 'warn', 'block']).optional(), notes: z.string().trim().max(500).nullable().optional() });
export const linesIn = z.object({ lines: z.array(z.object({ accountId: uuid, costCenterId: uuid.nullable().optional(), month, amount: money })).max(5000) });
export const spreadIn = z.object({ accountId: uuid, costCenterId: uuid.nullable().optional(), annual: money, weights: z.array(z.number().min(0)).length(12).optional() });
export const copyIn = z.object({ name: z.string().trim().min(1).max(80), year: z.number().int().min(2000).max(2200).optional(), kind: z.enum(['budget', 'forecast']).optional(), factorPct: z.string().regex(/^\d{1,4}(\.\d{1,3})?$/).optional() });
export const encIn = z.object({ description: z.string().trim().min(1).max(200), accountId: uuid, costCenterId: uuid.nullable().optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), amount: money.refine((v) => Number(v) > 0, 'must be greater than zero'), sourceRef: z.string().trim().min(1).max(80).optional() });
export const liquidateIn = z.object({ amount: money.refine((v) => Number(v) > 0, 'must be greater than zero') });
export const checkQ = z.object({ accountId: uuid, costCenterId: uuid.optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), amount: money.optional() });
export const reportQ = z.object({ budgetId: uuid.optional(), year: z.coerce.number().int().optional(), throughMonth: z.coerce.number().int().min(1).max(12).optional(), groupBy: z.enum(['account', 'account_cc']).optional(), method: z.enum(['budget', 'runrate']).optional() });

/** Spread an annual amount over 12 months by weights (even by default); largest remainder in cents so the sum is exact. */
export function spread(total: string, weights: number[] = Array(12).fill(1)): string[] {
  const cents = D(total).times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN); const w = weights.map((x) => D(x)); const sw = w.reduce((a, b) => a.plus(b), D(0));
  if (sw.lte(0)) throw new Error('Weights must add up to more than zero');
  const raw = w.map((x) => cents.times(x).div(sw)); const base = raw.map((x) => x.floor()); let left = cents.minus(base.reduce((a, b) => a.plus(b), D(0)));
  const order = raw.map((x, i) => ({ i, r: x.minus(x.floor()) })).sort((a, b) => b.r.comparedTo(a.r) || a.i - b.i);
  for (const o of order) { if (left.lte(0)) break; base[o.i] = base[o.i]!.plus(1); left = left.minus(1); }
  return base.map((c) => c.div(100).toFixed(2));
}
const DEBIT_NORMAL = new Set(['asset', 'expense']);
/** Actual amount on the account's normal side. */
export const netActual = (type: string, debit: string, credit: string) => (DEBIT_NORMAL.has(type) ? D(debit).minus(credit) : D(credit).minus(debit)).toFixed(2);
/** Expense: favourable when under budget (budget − actual − encumbered). Revenue: favourable when over (actual − budget). */
export function variance(type: string, budget: string, actual: string, encumbered = '0') {
  const exp = type !== 'revenue'; const v = exp ? D(budget).minus(actual).minus(encumbered) : D(actual).minus(budget);
  const used = D(budget).isZero() ? null : D(actual).plus(exp ? encumbered : 0).div(budget).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_EVEN).toNumber();
  return { variance: v.toFixed(2), usedPct: used, favorable: v.gte(0) };
}
/** Full-year outlook: elapsed months at actual, the rest at budget or at the average monthly actual (run rate). */
export function outlook(budget: string[], actual: string[], through: number, method: 'budget' | 'runrate') {
  const ytd = actual.slice(0, through).reduce((a, b) => a.plus(b), D(0)); const rest = budget.slice(through).reduce((a, b) => a.plus(b), D(0)); const annual = budget.reduce((a, b) => a.plus(b), D(0));
  const projected = ytd.plus(method === 'runrate' ? (through > 0 ? ytd.div(through).times(12 - through) : D(0)) : rest).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
  return { ytdActual: ytd.toFixed(2), annualBudget: annual.toFixed(2), projected: projected.toFixed(2), variance: annual.minus(projected).toFixed(2) };
}
/** Budget control: 'block' refuses a commitment that exceeds what is available, 'warn' allows it with a warning. */
export function control(mode: string, available: string, amount: string) {
  const over = D(amount).gt(available); return { over, blocked: over && mode === 'block', warning: over && mode === 'warn' };
}
export const encRemaining = (amount: string, liquidated: string) => D(amount).minus(liquidated).toFixed(2);
/** Open commitment of a PO line: the not-yet-invoiced share of its amount. */
export const poOpenAmount = (amount: string, qty: string, invoicedQty: string) => (D(qty).lte(0) ? D(0) : D(amount).times(Decimal.max(D(qty).minus(invoicedQty), 0)).div(qty)).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2);
export const COMMITTED_PO = ['approved', 'partially_received', 'received'];
