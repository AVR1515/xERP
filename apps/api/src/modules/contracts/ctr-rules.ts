import Decimal from 'decimal.js';
import { z } from 'zod';

export const PERIODS = ['monthly', 'quarterly', 'annual'] as const;
export type Period = (typeof PERIODS)[number];
export const periodMonths = (p: Period) => (p === 'monthly' ? 1 : p === 'quarterly' ? 3 : 12);

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const num = z.string().regex(/^\d{1,10}(\.\d{1,4})?$/);
export const lineIn = z.object({ description: z.string().trim().min(1).max(200), quantity: num.refine((v) => Number(v) > 0, 'must be greater than zero'), unitPrice: num });
export const contractIn = z.object({ name: z.string().trim().min(1).max(160), customerId: uuid, startDate: date, endDate: date, billingPeriod: z.enum(PERIODS), autoRenew: z.boolean().optional(), renewalMonths: z.number().int().min(1).max(120).optional(), noticeDays: z.number().int().min(0).max(365).optional(), escalatorPct: z.string().regex(/^\d{1,3}(\.\d{1,3})?$/).optional(), revenueAccountId: uuid.nullable().optional(), taxState: z.string().trim().length(2).nullable().optional(), lines: z.array(lineIn).min(1).max(100) });
export const contractUpdateIn = contractIn.partial().extend({ version: z.number().int() });
export const runIn = z.object({ asOf: date });
export const renewIn = z.object({ asOf: date.optional(), months: z.number().int().min(1).max(120).optional(), escalatorPct: z.string().regex(/^\d{1,3}(\.\d{1,3})?$/).optional() });
export const reasonIn = z.object({ reason: z.string().trim().min(1).max(300) });

/** Add calendar months, clamping the day to the target month's length (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(d: string, n: number): string {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  const t = m - 1 + n; const ty = y + Math.floor(t / 12); const tm = ((t % 12) + 12) % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ty, tm, Math.min(day, last))).toISOString().slice(0, 10);
}
export function addDays(d: string, n: number): string { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/** Period k (0-based) is anchored to the contract start so month-end clamping never drifts. */
export function periodRange(start: string, period: Period, k: number, contractEnd: string) {
  const m = periodMonths(period); const s = addMonths(start, k * m); const fullEnd = addDays(addMonths(start, (k + 1) * m), -1);
  const end = fullEnd > contractEnd ? contractEnd : fullEnd;
  return { start: s, end, fullEnd, partial: end < fullEnd };
}
export interface Ln { quantity: string; unitPrice: string }
export const linesTotal = (lines: Ln[]) => lines.reduce((a, l) => a.plus(new Decimal(l.quantity).times(l.unitPrice)), new Decimal(0)).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
/** Amount of one period; a truncated final period is prorated by days. */
export function periodAmount(lines: Ln[], r: { start: string; end: string; fullEnd: string; partial: boolean }): string {
  const full = linesTotal(lines);
  if (!r.partial) return full.toFixed(2);
  return full.times(daysBetween(r.start, r.end) + 1).div(daysBetween(r.start, r.fullEnd) + 1).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2);
}
export const mrr = (lines: Ln[], period: Period) => linesTotal(lines).div(periodMonths(period)).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2);
export const arr = (lines: Ln[], period: Period) => linesTotal(lines).times(12).div(periodMonths(period)).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2);
/** Raise a unit price by a percentage, rounded half-even to 4 decimals. */
export const escalate = (price: string, pct: string) => new Decimal(price).times(new Decimal(100).plus(pct)).div(100).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toFixed(4);
export const renewedEnd = (end: string, months: number) => addDays(addMonths(addDays(end, 1), months), -1);
/** The renewal window opens `noticeDays` before the end date. */
export const renewalOpen = (end: string, noticeDays: number, today: string) => today >= addDays(end, -noticeDays);
export const daysToEnd = (end: string, today: string) => daysBetween(today, end);

const NEXT: Record<string, string[]> = { draft: ['active'], active: ['suspended', 'cancelled', 'expired'], suspended: ['active', 'cancelled'], cancelled: [], expired: [] };
export const canMove = (from: string, to: string) => (NEXT[from] ?? []).includes(to);
