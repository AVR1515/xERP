import Decimal from 'decimal.js';

export type TaxDirection = 'sale' | 'purchase';
export interface Location { country?: string; state?: string; county?: string; city?: string }
export interface RateRow { id: string; jurisdictionId: string; jurisdictionCode: string; jurisdictionName: string; taxType: 'sales' | 'use' | 'ivu'; name: string; rate: string; validFrom: string; validTo: string | null; categoryCodes: string[] | null; accountId: string | null }
export interface ExemptionRow { id: string; jurisdictionId: string | null; certificateNo: string; kind: string; validFrom: string; validTo: string | null }
export interface CalcLineIn { amount: string; taxCode?: string; description?: string }
export interface TaxLine { rateId: string; jurisdiction: string; jurisdictionName: string; taxType: string; name: string; rate: string; base: string; amount: string; accountId: string | null; exemptCertificate?: string }
export interface CalcLineOut { index: number; amount: string; taxCode: string; taxable: boolean; taxes: TaxLine[]; tax: string }
export interface CalcResult { date: string; currency: string; direction: TaxDirection; lines: CalcLineOut[]; byJurisdiction: { jurisdiction: string; jurisdictionName: string; taxType: string; base: string; tax: string }[]; subtotal: string; totalTax: string; total: string; provider: string; fallbackFrom?: string; warnings: string[] }

const slug = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Jurisdiction codes that cover a location, broadest first: US-FL, US-FL-MIAMI-DADE, US-FL-MIAMI-DADE-MIAMI. */
export function candidateCodes(l: Location): string[] {
  const country = slug(l.country ?? 'US'); const out = [country];
  if (!l.state) return out;
  const st = `${country}-${slug(l.state)}`; out.push(st);
  if (st === 'US-PR') out.push('US-PR-MUNICIPAL'); // IVU = state 10.5% + municipal 1%, collected island-wide
  if (l.county) { const c = `${st}-${slug(l.county)}`; out.push(c); if (l.city) out.push(`${c}-${slug(l.city)}`); }
  else if (l.city) out.push(`${st}-${slug(l.city)}`);
  return out;
}

export const typesFor = (d: TaxDirection): RateRow['taxType'][] => (d === 'sale' ? ['sales', 'ivu'] : ['use']);
export const inRange = (date: string, from: string, to: string | null) => date >= from && (to === null || date <= to);
/** Two validity windows overlap (open-ended `to` = forever). */
export const overlaps = (a: { from: string; to: string | null }, b: { from: string; to: string | null }) => (a.to === null || b.from <= a.to) && (b.to === null || a.from <= b.to);

export interface CalcContext { date: string; direction: TaxDirection; decimals: number; currency: string; rates: RateRow[]; codes: Map<string, { taxable: boolean }>; exemptions: ExemptionRow[]; types?: RateRow['taxType'][]; defaultCode?: string }

/** Pure tax computation. `rates` are already limited to the ship-to jurisdictions; dates, types, categories and exemptions are applied here. */
export function calculate(lines: CalcLineIn[], c: CalcContext): Omit<CalcResult, 'provider'> {
  const types = c.types ?? typesFor(c.direction); const warnings: string[] = [];
  const active = c.rates.filter((r) => types.includes(r.taxType) && inRange(c.date, r.validFrom, r.validTo));
  const ex = c.exemptions.filter((e) => inRange(c.date, e.validFrom, e.validTo));
  const out: CalcLineOut[] = lines.map((l, index) => {
    const code = l.taxCode ?? c.defaultCode ?? 'standard';
    const cd = c.codes.get(code.toLowerCase());
    if (!cd) { warnings.push(`Line ${index + 1}: unknown tax code "${code}"; treated as taxable`); }
    const amount = new Decimal(l.amount);
    const taxes: TaxLine[] = [];
    for (const r of active) {
      const applies = r.categoryCodes ? r.categoryCodes.map((x) => x.toLowerCase()).includes(code.toLowerCase()) : (cd?.taxable ?? true);
      if (!applies) continue;
      const cert = ex.find((e) => e.jurisdictionId === null || e.jurisdictionId === r.jurisdictionId);
      const tax = cert ? new Decimal(0) : amount.times(r.rate).toDecimalPlaces(c.decimals, Decimal.ROUND_HALF_EVEN);
      taxes.push({ rateId: r.id, jurisdiction: r.jurisdictionCode, jurisdictionName: r.jurisdictionName, taxType: r.taxType, name: r.name, rate: new Decimal(r.rate).toFixed(), base: amount.toFixed(c.decimals), amount: tax.toFixed(c.decimals), accountId: r.accountId, ...(cert ? { exemptCertificate: cert.certificateNo } : {}) });
    }
    const tax = taxes.reduce((t, x) => t.plus(x.amount), new Decimal(0));
    return { index, amount: amount.toFixed(c.decimals), taxCode: code, taxable: taxes.some((t) => !t.exemptCertificate), taxes, tax: tax.toFixed(c.decimals) };
  });
  const map = new Map<string, { jurisdiction: string; jurisdictionName: string; taxType: string; base: Decimal; tax: Decimal }>();
  for (const l of out) for (const t of l.taxes) {
    const k = `${t.jurisdiction}|${t.taxType}`; const m = map.get(k) ?? { jurisdiction: t.jurisdiction, jurisdictionName: t.jurisdictionName, taxType: t.taxType, base: new Decimal(0), tax: new Decimal(0) };
    m.base = m.base.plus(t.base); m.tax = m.tax.plus(t.amount); map.set(k, m);
  }
  const subtotal = out.reduce((t, l) => t.plus(l.amount), new Decimal(0)); const totalTax = out.reduce((t, l) => t.plus(l.tax), new Decimal(0));
  return {
    date: c.date, currency: c.currency, direction: c.direction, lines: out,
    byJurisdiction: [...map.values()].map((m) => ({ jurisdiction: m.jurisdiction, jurisdictionName: m.jurisdictionName, taxType: m.taxType, base: m.base.toFixed(c.decimals), tax: m.tax.toFixed(c.decimals) })),
    subtotal: subtotal.toFixed(c.decimals), totalTax: totalTax.toFixed(c.decimals), total: subtotal.plus(totalTax).toFixed(c.decimals), warnings,
  };
}

/** Sample statutory rates for the seed (state + a few local examples). Rates change: always verify before filing. */
export const SEED_JURISDICTIONS: { code: string; name: string; level: 'country' | 'state' | 'county' | 'city' | 'district' }[] = [
  { code: 'US-PR', name: 'Puerto Rico', level: 'state' }, { code: 'US-PR-MUNICIPAL', name: 'Puerto Rico municipal', level: 'district' },
  { code: 'US-FL', name: 'Florida', level: 'state' }, { code: 'US-FL-MIAMI-DADE', name: 'Miami-Dade County, FL', level: 'county' },
  { code: 'US-TX', name: 'Texas', level: 'state' }, { code: 'US-CA', name: 'California', level: 'state' },
  { code: 'US-NY', name: 'New York', level: 'state' }, { code: 'US-NY-NEW-YORK', name: 'New York County, NY', level: 'county' },
  { code: 'US-OR', name: 'Oregon (no sales tax)', level: 'state' },
];
export const SEED_RATES: { j: string; rate: string; name: string; types: ('sales' | 'use' | 'ivu')[] }[] = [
  { j: 'US-PR', rate: '0.105', name: 'IVU estatal', types: ['ivu', 'use'] }, { j: 'US-PR-MUNICIPAL', rate: '0.01', name: 'IVU municipal', types: ['ivu', 'use'] },
  { j: 'US-FL', rate: '0.06', name: 'Florida sales tax', types: ['sales', 'use'] }, { j: 'US-FL-MIAMI-DADE', rate: '0.01', name: 'Miami-Dade surtax', types: ['sales', 'use'] },
  { j: 'US-TX', rate: '0.0625', name: 'Texas sales tax', types: ['sales', 'use'] }, { j: 'US-CA', rate: '0.0725', name: 'California base sales tax', types: ['sales', 'use'] },
  { j: 'US-NY', rate: '0.04', name: 'New York State sales tax', types: ['sales', 'use'] }, { j: 'US-NY-NEW-YORK', rate: '0.045', name: 'New York City sales tax', types: ['sales', 'use'] },
];
export const SEED_CODES = [{ code: 'standard', name: 'Standard goods and services', taxable: true }, { code: 'exempt', name: 'Exempt', taxable: false }, { code: 'food', name: 'Unprepared food', taxable: false }];
