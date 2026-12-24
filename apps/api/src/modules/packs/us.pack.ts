import { STANDARD_US } from '../gl/gl-rules';
import { defaultTaxConfig } from '../hcm/payroll-rules';
import { SEED_CODES, SEED_JURISDICTIONS, SEED_RATES } from '../tax/tax-rules';
import type { CountryPack } from './pack-types';

/** United States base pack: GAAP chart, sample state sales-tax rates, federal/state payroll figures, NACHA and the standard print templates. Rates and figures are starting values to verify before filing. */
export const US_PACK: CountryPack = {
  code: 'US', name: 'United States', country: 'US', currency: 'USD', languages: ['en', 'es'], version: '0.1.0',
  description: 'US GAAP chart of accounts, state sales and use tax, federal and state payroll, ACH (NACHA) payments.',
  coa: { accounts: STANDARD_US, book: { code: 'GAAP', name: 'US GAAP (primary)', kind: 'gaap' } },
  tax: {
    jurisdictions: SEED_JURISDICTIONS.filter((j) => j.code !== 'US-PR' && j.code !== 'US-PR-MUNICIPAL'), codes: SEED_CODES,
    rates: SEED_RATES.filter((r) => !r.j.startsWith('US-PR')).map((r) => ({ jurisdiction: r.j, rate: r.rate, name: r.name, types: r.types })), liabilityAccounts: { sales: '2300', use: '2300' },
  },
  payroll: { region: 'US', config: defaultTaxConfig },
  reports: [
    { code: 'us.sales-tax-return', name: 'State sales and use tax return', frequency: 'monthly', implemented: false },
    { code: 'us.form-941', name: 'Form 941 — Employer’s quarterly federal tax return', frequency: 'quarterly', implemented: false },
    { code: 'us.form-940', name: 'Form 940 — Federal unemployment (FUTA)', frequency: 'annual', implemented: false },
    { code: 'us.w2', name: 'Form W-2 / W-3 wage and tax statements', frequency: 'annual', implemented: false },
    { code: 'us.1099-nec', name: 'Form 1099-NEC contractor payments', frequency: 'annual', implemented: false },
    { code: 'us.financial-statements', name: 'Balance sheet, income statement and cash flow (US GAAP)', frequency: 'on_demand', implemented: true, handler: 'finreports' },
  ],
  payments: [{ code: 'nacha-ccd-ppd', name: 'NACHA ACH credit file (CCD / PPD)', implemented: true, handler: 'ap.nacha' }],
  documents: [
    { code: 'ar_invoice', name: 'Customer invoice', implemented: true, handler: 'print.ar_invoice' }, { code: 'ar_receipt', name: 'Customer receipt', implemented: true, handler: 'print.ar_receipt' }, { code: 'ap_check', name: 'Vendor check', implemented: true, handler: 'print.ap_check' },
  ],
  settings: { taxIdLabel: 'EIN', personalTaxIdLabel: 'SSN', dateFormat: 'MM/DD/YYYY', addressFormat: 'us', phoneFormat: '(###) ###-####', fiscalYearStartMonth: '1', defaultLanguage: 'en', measurementSystem: 'imperial' },
};
