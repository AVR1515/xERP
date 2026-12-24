import Decimal from 'decimal.js';
import { z } from 'zod';
import { addDays, addMonths, daysBetween } from '../contracts/ctr-rules';

const D = (v: Decimal.Value) => new Decimal(v);
const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = z.string().regex(/^\d{1,14}(\.\d{1,2})?$/).refine((v) => Number(v) > 0, 'must be greater than zero');
const rate = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/);
export const loanIn = z.object({ lender: z.string().trim().min(1).max(120), principal: money, annualRate: rate, termMonths: z.number().int().min(1).max(600), amortization: z.enum(['annuity', 'equal_principal', 'interest_only']).optional(), startDate: date, loanAccountId: uuid, interestAccountId: uuid, bankAccountId: uuid });
export const payIn = z.object({ date });
export const investmentIn = z.object({ name: z.string().trim().min(1).max(120), kind: z.enum(['cd', 'treasury_bill', 'money_market', 'bond']), principal: money, annualRate: rate, startDate: date, maturityDate: date, investmentAccountId: uuid, incomeAccountId: uuid, bankAccountId: uuid });
export const matureIn = z.object({ date, interestReceived: z.string().regex(/^\d{1,14}(\.\d{1,2})?$/).optional() });
export const hedgeIn = z.object({ currency: z.string().length(3), direction: z.enum(['buy', 'sell']), notional: money, contractRate: z.string().regex(/^\d{1,6}(\.\d{1,8})?$/), tradeDate: date, settlementDate: date, counterparty: z.string().trim().max(120).nullable().optional() });
export const settleIn = z.object({ date, settleRate: z.string().regex(/^\d{1,6}(\.\d{1,8})?$/), bankAccountId: uuid, gainLossAccountId: uuid });
export const cashItemIn = z.object({ date, description: z.string().trim().min(1).max(200), amount: z.string().regex(/^-?\d{1,14}(\.\d{1,2})?$/).refine((v) => Number(v) !== 0, 'must not be zero'), category: z.string().trim().min(1).max(30).optional() });
export const forecastQ = z.object({ from: date.optional(), weeks: z.coerce.number().int().min(1).max(52).optional(), minCash: z.string().regex(/^-?\d+(\.\d+)?$/).optional(), arDelayDays: z.coerce.number().int().min(0).max(120).optional() });

export interface Installment { no: number; dueDate: string; principal: string; interest: string; payment: string; balance: string }
/** Amortization schedule, monthly installments anchored to the start date. The last one absorbs rounding so principal repays exactly. */
export function loanSchedule(i: { principal: string; annualRate: string; termMonths: number; startDate: string; type: 'annuity' | 'equal_principal' | 'interest_only' }): Installment[] {
  const n = i.termMonths; const r = D(i.annualRate).div(1200); let bal = D(i.principal); const out: Installment[] = [];
  const annuity = r.isZero() ? D(i.principal).div(n) : D(i.principal).times(r).div(D(1).minus(D(1).plus(r).pow(-n)));
  const fixed = r2(annuity); const evenP = r2(D(i.principal).div(n));
  for (let k = 1; k <= n; k++) {
    const interest = r2(bal.times(r)); let principal: Decimal;
    if (k === n) principal = bal; else if (i.type === 'interest_only') principal = D(0); else if (i.type === 'equal_principal') principal = evenP; else principal = fixed.minus(interest);
    bal = bal.minus(principal); out.push({ no: k, dueDate: addMonths(i.startDate, k), principal: principal.toFixed(2), interest: interest.toFixed(2), payment: principal.plus(interest).toFixed(2), balance: bal.toFixed(2) });
  }
  return out;
}
/** Simple interest, actual/365. */
export const simpleInterest = (principal: string, annualRate: string, days: number) => r2(D(principal).times(annualRate).div(100).times(Math.max(days, 0)).div(365)).toFixed(2);
/** Mark-to-market of a forward in base currency: buying foreign gains when the spot rises, selling when it falls. */
export const hedgeMtm = (direction: 'buy' | 'sell', notional: string, contractRate: string, spot: string) => r2(D(notional).times(direction === 'buy' ? D(spot).minus(contractRate) : D(contractRate).minus(spot))).toFixed(2);
export interface Exposure { currency: string; receivables: string; payables: string; net: string; hedged: string; unhedged: string }
/** Net long position (receivables − payables) against forwards: selling foreign hedges a long position, buying hedges a short one. */
export function exposure(ar: Record<string, string>, ap: Record<string, string>, forwards: { currency: string; direction: 'buy' | 'sell'; notional: string }[]): Exposure[] {
  const cur = new Set([...Object.keys(ar), ...Object.keys(ap), ...forwards.map((f) => f.currency)]);
  return [...cur].sort().map((c) => { const net = D(ar[c] ?? 0).minus(ap[c] ?? 0); const hedged = forwards.filter((f) => f.currency === c).reduce((a, f) => a.plus(f.direction === 'sell' ? f.notional : D(f.notional).neg()), D(0));
    return { currency: c, receivables: D(ar[c] ?? 0).toFixed(2), payables: D(ap[c] ?? 0).toFixed(2), net: net.toFixed(2), hedged: hedged.toFixed(2), unhedged: net.minus(hedged).toFixed(2) }; });
}
export interface CashItem { date: string; amount: string; category: string }
/** Weekly buckets from `from`; anything earlier (overdue) lands in week 1, anything beyond the horizon is left out. */
export function cashForecast(opening: string, items: CashItem[], from: string, weeks: number, minCash = '0') {
  const buckets = Array.from({ length: weeks }, (_, w) => ({ start: addDays(from, w * 7), end: addDays(from, w * 7 + 6), inflows: {} as Record<string, string>, outflows: {} as Record<string, string>, totalIn: D(0), totalOut: D(0) }));
  for (const it of items) { const idx = Math.max(0, Math.floor(daysBetween(from, it.date) / 7)); if (idx >= weeks) continue; const b = buckets[idx]!; const amt = D(it.amount);
    if (amt.gt(0)) { b.inflows[it.category] = D(b.inflows[it.category] ?? 0).plus(amt).toFixed(2); b.totalIn = b.totalIn.plus(amt); } else { b.outflows[it.category] = D(b.outflows[it.category] ?? 0).plus(amt.abs()).toFixed(2); b.totalOut = b.totalOut.plus(amt.abs()); } }
  let bal = D(opening); const rows = buckets.map((b, w) => { bal = bal.plus(b.totalIn).minus(b.totalOut); return { week: w + 1, start: b.start, end: b.end, inflows: b.inflows, outflows: b.outflows, totalIn: b.totalIn.toFixed(2), totalOut: b.totalOut.toFixed(2), net: b.totalIn.minus(b.totalOut).toFixed(2), closing: bal.toFixed(2), shortfall: bal.lt(minCash) }; });
  const low = rows.reduce((m, r) => (D(r.closing).lt(m.closing) ? r : m), rows[0]!);
  return { opening: D(opening).toFixed(2), weeks: rows, lowest: { week: low.week, start: low.start, balance: low.closing }, shortfallWeeks: rows.filter((r) => r.shortfall).map((r) => r.week) };
}
