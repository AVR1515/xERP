import type { TaxConfig } from '../hcm/payroll-rules';

export type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
export type ComponentId = 'coa' | 'tax' | 'payroll' | 'reports' | 'payments' | 'documents' | 'settings';
export const COMPONENT_ORDER: readonly ComponentId[] = ['coa', 'tax', 'payroll', 'reports', 'payments', 'documents', 'settings'];

export interface PackCoa { accounts: readonly (readonly [code: string, name: string, type: AccountType, parent: string | null, postable: boolean])[]; book?: { code: string; name: string; kind: 'gaap' | 'ifrs' | 'fiscal' | 'management' | 'other' } }
export interface PackTax {
  jurisdictions: { code: string; name: string; level: 'country' | 'state' | 'county' | 'city' | 'district' }[];
  codes: { code: string; name: string; taxable: boolean }[];
  rates: { jurisdiction: string; rate: string; name: string; types: ('sales' | 'use' | 'ivu')[]; validFrom?: string }[];
  /** GL account code credited with the tax of each type (resolved at install; null when the chart lacks it). */
  liabilityAccounts: Partial<Record<'sales' | 'use' | 'ivu', string>>;
}
export interface PackPayroll { region: 'US' | 'PR'; config: (year: number) => TaxConfig }
/** A catalogue entry: something the country needs. `implemented` tells whether the platform can already produce it (`handler` names the producer). */
export interface PackItem { code: string; name: string; description?: string; frequency?: 'monthly' | 'quarterly' | 'annual' | 'on_demand'; implemented: boolean; handler?: string; endpoint?: string; params?: ('year' | 'quarter' | 'from' | 'to')[] }
export interface CountryPack {
  code: string; name: string; country: string; currency: string; languages: string[]; version: string; description: string;
  coa?: PackCoa; tax?: PackTax; payroll?: PackPayroll; reports?: PackItem[]; payments?: PackItem[]; documents?: PackItem[];
  /** Locale defaults other modules read: tax-id label, date format, etc. */
  settings?: Record<string, string>;
}
