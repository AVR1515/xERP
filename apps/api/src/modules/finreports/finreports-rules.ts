import Decimal from 'decimal.js';

export type CashCategory = 'operating' | 'investing' | 'financing';
export const CASH_CATEGORIES: CashCategory[] = ['operating', 'investing', 'financing'];
/** Fixed assets start at 1500 and long-term debt at 2500 in the standard chart; equity is always financing. */
export const FIXED_ASSET_FROM = 1500;
export const LONG_TERM_LIABILITY_FROM = 2500;

/** Direct-method classification of the account on the other side of a cash movement. */
export function classifyCash(type: string, code: string): CashCategory {
  const n = Number.parseInt(code, 10);
  if (type === 'equity') return 'financing';
  if (type === 'asset') return Number.isFinite(n) && n >= FIXED_ASSET_FROM ? 'investing' : 'operating';
  if (type === 'liability') return Number.isFinite(n) && n >= LONG_TERM_LIABILITY_FROM ? 'financing' : 'operating';
  return 'operating';
}

export interface TaxRow { jurisdiction: string; taxType: string; name: string; rate: string; base: string; amount: string; exempt: boolean; sign: 1 | -1 }
export interface TaxSummaryRow { jurisdiction: string; taxType: string; name: string; rate: string; taxableSales: string; exemptSales: string; tax: string }
/** Net of credit notes; exempt bases (certificate on file) are reported apart from taxable bases. */
export function summarizeTax(rows: TaxRow[]): TaxSummaryRow[] {
  const m = new Map<string, { r: TaxRow; taxable: Decimal; exempt: Decimal; tax: Decimal }>();
  for (const r of rows) {
    const k = `${r.jurisdiction}|${r.taxType}|${r.rate}`;
    const e = m.get(k) ?? { r, taxable: new Decimal(0), exempt: new Decimal(0), tax: new Decimal(0) };
    const base = new Decimal(r.base).times(r.sign); const tax = new Decimal(r.amount).times(r.sign);
    if (r.exempt) e.exempt = e.exempt.plus(base); else e.taxable = e.taxable.plus(base);
    e.tax = e.tax.plus(tax); m.set(k, e);
  }
  return [...m.values()].map(({ r, taxable, exempt, tax }) => ({ jurisdiction: r.jurisdiction, taxType: r.taxType, name: r.name, rate: new Decimal(r.rate).toFixed(), taxableSales: taxable.toFixed(), exemptSales: exempt.toFixed(), tax: tax.toFixed() }))
    .sort((a, b) => a.taxType.localeCompare(b.taxType) || a.jurisdiction.localeCompare(b.jurisdiction));
}
