import Decimal from 'decimal.js';
import { z } from 'zod';
import { allocateProportional } from '../inv/valuation-rules';

export const uuid = z.string().uuid();
const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
const pos = money.refine((v) => Number(v) > 0, 'must be greater than zero');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const country = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'ISO 3166 alpha-2 country code');
const hts = z.string().trim().regex(/^\d{4}(\.\d{2}(\.\d{2,4})?)?$/, 'HTS code like 8712.00.15');

export const COST_KINDS = ['origin', 'freight', 'insurance', 'destination', 'brokerage', 'other'] as const;
export type CostKind = (typeof COST_KINDS)[number];
export const tariffIn = z.object({ htsCode: hts, description: z.string().trim().min(1).max(200), originCountry: country.nullable().optional(), dutyPercent: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/), validFrom: date, validTo: date.nullable().optional() });
export const importIn = z.object({
  supplierId: uuid.nullable().optional(), poId: uuid.nullable().optional(), incoterm: z.string().trim().toUpperCase().min(3).max(3), mode: z.enum(['sea', 'air', 'road', 'rail']).optional(),
  currency: z.string().trim().toUpperCase().length(3).optional(), fxRate: pos.optional(), originCountry: country, port: z.string().trim().max(80).nullable().optional(), expectedArrival: date.nullable().optional(),
  lines: z.array(z.object({ productId: uuid, htsCode: hts, qty: pos, unitValue: money })).min(1).max(200),
});
export const costIn = z.object({ kind: z.enum(COST_KINDS), description: z.string().trim().min(1).max(200), amount: pos });
export const docIn = z.object({ docType: z.string().trim().min(1).max(40), reference: z.string().trim().max(80).nullable().optional(), received: z.boolean() });
export const fileIn = z.object({ entryNo: z.string().trim().min(1).max(40).optional() });
export const landIn = z.object({ moveIds: z.array(uuid).min(1).max(200), date: date.optional() });

/** Incoterms 2020: which cost groups the SELLER bears; everything else falls on the buyer. Risk transfer point is informative. */
export const INCOTERMS: Record<string, { seller: CostKind[]; sea: boolean; risk: string }> = {
  EXW: { seller: [], sea: false, risk: 'seller premises' },
  FCA: { seller: ['origin'], sea: false, risk: 'named place, handed to buyer carrier' },
  FAS: { seller: ['origin'], sea: true, risk: 'alongside the vessel' },
  FOB: { seller: ['origin'], sea: true, risk: 'on board the vessel' },
  CPT: { seller: ['origin', 'freight'], sea: false, risk: 'handed to first carrier' },
  CFR: { seller: ['origin', 'freight'], sea: true, risk: 'on board the vessel' },
  CIP: { seller: ['origin', 'freight', 'insurance'], sea: false, risk: 'handed to first carrier' },
  CIF: { seller: ['origin', 'freight', 'insurance'], sea: true, risk: 'on board the vessel' },
  DAP: { seller: ['origin', 'freight'], sea: false, risk: 'destination, ready for unloading' },
  DPU: { seller: ['origin', 'freight', 'destination'], sea: false, risk: 'destination, unloaded' },
  DDP: { seller: ['origin', 'freight', 'destination', 'brokerage'], sea: false, risk: 'destination, cleared for import' },
};
export const isIncoterm = (t: string) => t in INCOTERMS;
/** Sea-only terms cannot be used for air, road or rail. */
export const termFitsMode = (t: string, mode: string) => !!INCOTERMS[t] && (!INCOTERMS[t]!.sea || mode === 'sea');
export const borneBy = (term: string, kind: CostKind): 'buyer' | 'seller' => (INCOTERMS[term]?.seller.includes(kind) ? 'seller' : 'buyer');
/** DDP: the seller pays the duty too, so it never reaches the buyer's landed cost. */
export const sellerPaysDuty = (term: string) => term === 'DDP';

/** Customs (transaction) value in company currency: price × FX, rounded half-even to cents. */
export const lineValue = (qty: string, unitValue: string, fx: string) => new Decimal(qty).times(unitValue).times(fx).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2);
export const percentToRate = (p: string) => new Decimal(p).div(100).toFixed(6);

export interface Tariff { htsCode: string; originCountry: string | null; dutyRate: string; validFrom: string; validTo: string | null }
/** Effective tariff on a date: an origin-specific entry beats the general one; among equals the latest start wins. */
export function pickTariff(tariffs: Tariff[], htsCode: string, origin: string, on: string): Tariff | undefined {
  const ok = tariffs.filter((t) => t.htsCode === htsCode && t.validFrom <= on && (!t.validTo || t.validTo >= on) && (t.originCountry === null || t.originCountry === origin));
  return ok.sort((a, b) => Number(b.originCountry !== null) - Number(a.originCountry !== null) || b.validFrom.localeCompare(a.validFrom))[0];
}
export const dutyOf = (value: string, rate: string) => new Decimal(value).times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2);

/** US merchandise processing fee (0.3464%, $31.67–$614.35 per entry) and harbor maintenance fee (0.125%, sea only). */
export function customsFees(totalValue: string, mode: string) {
  const v = new Decimal(totalValue);
  const mpf = Decimal.min(Decimal.max(v.times('0.003464'), '31.67'), '614.35').toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
  const hmf = mode === 'sea' ? v.times('0.00125').toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN) : new Decimal(0);
  return { mpf: v.isZero() ? '0.00' : mpf.toFixed(2), hmf: hmf.toFixed(2) };
}

export const REQUIRED_DOCS = ['commercial_invoice', 'packing_list', 'transport_document'];
export const missingDocs = (have: { docType: string; received: boolean }[]) => REQUIRED_DOCS.filter((d) => !have.some((h) => h.docType === d && h.received));

export interface LandedLine { id: string; value: string; qty: string }
/** Spreads duties, fees and buyer-borne charges over the lines by value; returns each line's share and landed unit cost. */
export function landedByLine(lines: LandedLine[], extra: string) {
  const shares = new Decimal(extra).isZero() ? lines.map(() => '0.00') : allocateProportional(extra, lines.map((l) => l.value));
  return lines.map((l, i) => { const landed = new Decimal(l.value).plus(shares[i]!); return { id: l.id, allocated: shares[i]!, landedValue: landed.toFixed(2), unitLanded: landed.div(l.qty).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toFixed(4) }; });
}
