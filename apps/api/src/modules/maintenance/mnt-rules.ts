import Decimal from 'decimal.js';
import { z } from 'zod';

export const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = (n: number) => z.string().trim().min(1).max(n);
const mins = z.number().int().min(0).max(1_000_000);
const pos = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).refine((v) => Number(v) > 0, 'must be greater than zero');
const rate = z.string().regex(/^\d{1,10}(\.\d{1,4})?$/);

export const assetIn = z.object({ code: text(20), name: text(80), workCenterId: uuid.nullable().optional(), serialNo: z.string().trim().max(60).nullable().optional(), locationNote: z.string().trim().max(120).nullable().optional(), laborRateHour: rate.optional() });
export const planIn = z.object({ assetId: uuid, name: text(100), instructions: z.string().trim().max(1000).nullable().optional(), intervalDays: z.number().int().min(1).max(3650), firstDue: date });
export const orderIn = z.object({ assetId: uuid, kind: z.enum(['preventive', 'corrective']), priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(), title: text(120), description: z.string().trim().max(1000).nullable().optional(), stopped: z.boolean().optional(), dueDate: date.nullable().optional() });
export const partIn = z.object({ productId: uuid, locationId: uuid, quantity: pos });
export const completeIn = z.object({ resolution: text(500), laborMinutes: mins, downtimeMinutes: mins.optional(), date: date.optional() });

export function addDays(d: string, n: number): string { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
/** A preventive plan repeats from the day the work was actually done, so late work does not shorten the next interval. */
export function nextDue(doneOn: string, intervalDays: number): string { return addDays(doneOn, intervalDays); }
export function laborCost(minutes: number, ratePerHour: string): string { return new Decimal(minutes).div(60).times(ratePerHour).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2); }

export interface Failure { downtimeMinutes: number }
/**
 * Reliability for a period: availability = 1 − downtime / period; MTTR = average downtime per failure;
 * MTBF = operating time (period − downtime) / failures. Null when there were no failures.
 */
export function reliability(periodDays: number, failures: Failure[]): { failures: number; downtimeMinutes: number; availability: string; mttrMinutes: string | null; mtbfHours: string | null } {
  const period = new Decimal(periodDays).times(24 * 60); const down = failures.reduce((s, f) => s.plus(f.downtimeMinutes), new Decimal(0));
  const n = failures.length;
  return {
    failures: n, downtimeMinutes: down.toNumber(), availability: period.minus(down).div(period).times(100).toDecimalPlaces(2).toFixed(2),
    mttrMinutes: n ? down.div(n).toDecimalPlaces(1).toFixed(1) : null,
    mtbfHours: n ? period.minus(down).div(n).div(60).toDecimalPlaces(1).toFixed(1) : null,
  };
}
export const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
