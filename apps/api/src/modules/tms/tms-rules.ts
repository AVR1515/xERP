import Decimal from 'decimal.js';
import { z } from 'zod';

export const uuid = z.string().uuid();
const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const carrierIn = z.object({ code: z.string().trim().min(1).max(30), name: z.string().trim().min(1).max(120), mode: z.enum(['road', 'air', 'sea', 'rail', 'courier']).optional(), trackingUrl: z.string().url().max(300).nullable().optional(), active: z.boolean().optional() });
export const routeIn = z.object({ code: z.string().trim().min(1).max(30), name: z.string().trim().min(1).max(120), origin: z.string().trim().min(1).max(120), destination: z.string().trim().min(1).max(120), distanceKm: money.optional(), transitDays: z.number().int().min(0).max(365).optional() });
export const rateIn = z.object({ carrierId: uuid, routeId: uuid.nullable().optional(), basis: z.enum(['flat', 'per_kg', 'per_km']), rate: money, minCharge: money.optional(), validFrom: date, validTo: date.nullable().optional() });
export const quoteQ = z.object({ routeId: uuid, weightKg: money.default('0'), date: date.optional() });
export const shipmentIn = z.object({ carrierId: uuid, routeId: uuid.nullable().optional(), deliveryId: uuid.nullable().optional(), weightKg: money.optional(), plannedDate: date, trackingNo: z.string().trim().max(80).nullable().optional() });
export const eventIn = z.object({ status: z.enum(['in_transit', 'delivered', 'exception']), location: z.string().trim().max(120).optional(), note: z.string().trim().max(500).optional(), date: date.optional() });
export const freightIn = z.object({ amount: money });

export interface Rate { id: string; carrierId: string; routeId: string | null; basis: 'flat' | 'per_kg' | 'per_km'; rate: string; minCharge: string; validFrom: string; validTo: string | null }
/** Charge for one rate: flat, per kg or per km, never below the minimum charge. */
export function charge(r: Rate, weightKg: string, distanceKm: string): string {
  const base = r.basis === 'flat' ? new Decimal(r.rate) : new Decimal(r.rate).times(r.basis === 'per_kg' ? weightKg : distanceKm);
  return Decimal.max(base, r.minCharge).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toFixed(4);
}
/** Quotes every valid rate for the route (route-specific or general) and ranks them cheapest first; a route-specific rate wins over a general one of the same carrier. */
export function quote(rates: Rate[], routeId: string, weightKg: string, distanceKm: string, on: string) {
  const ok = rates.filter((r) => r.validFrom <= on && (!r.validTo || r.validTo >= on) && (r.routeId === null || r.routeId === routeId));
  const best = new Map<string, Rate>();
  for (const r of ok) { const cur = best.get(r.carrierId); if (!cur || (cur.routeId === null && r.routeId !== null) || (cur.routeId === r.routeId && r.validFrom > cur.validFrom)) best.set(r.carrierId, r); }
  return [...best.values()].map((r) => ({ carrierId: r.carrierId, rateId: r.id, basis: r.basis, amount: charge(r, weightKg, distanceKm) })).sort((a, b) => new Decimal(a.amount).comparedTo(b.amount) || a.carrierId.localeCompare(b.carrierId));
}

const NEXT: Record<string, string[]> = { planned: ['in_transit', 'exception', 'cancelled'], in_transit: ['in_transit', 'delivered', 'exception'], exception: ['in_transit', 'delivered', 'cancelled'], delivered: [], cancelled: [] };
export const canMove = (from: string, to: string) => (NEXT[from] ?? []).includes(to);
export const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
/** Delivered on or before planned date + transit days. */
export const onTime = (planned: string, transitDays: number, delivered: string) => delivered <= addDays(planned, transitDays);
