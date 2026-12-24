import { STANDARD_US } from '../gl/gl-rules';
import { defaultTaxConfig } from '../hcm/payroll-rules';
import { SEED_CODES, SEED_JURISDICTIONS, SEED_RATES } from '../tax/tax-rules';
import type { CountryPack } from './pack-types';

/** Puerto Rico base pack: IVU (state + municipal), Hacienda payroll withholding and SINOT/Choferil contributions, Spanish defaults. */
export const PR_PACK: CountryPack = {
  code: 'PR', name: 'Puerto Rico', country: 'PR', currency: 'USD', languages: ['es', 'en'], version: '0.1.0',
  description: 'IVU 10.5 % + municipal 1 %, Hacienda payroll withholding, SINOT and Choferil, ACH payments; Spanish by default.',
  coa: { accounts: STANDARD_US, book: { code: 'GAAP', name: 'US GAAP (primary)', kind: 'gaap' } },
  tax: {
    jurisdictions: SEED_JURISDICTIONS.filter((j) => j.code.startsWith('US-PR')), codes: SEED_CODES,
    rates: SEED_RATES.filter((r) => r.j.startsWith('US-PR')).map((r) => ({ jurisdiction: r.j, rate: r.rate, name: r.name, types: r.types })), liabilityAccounts: { ivu: '2310', use: '2310' },
  },
  payroll: { region: 'PR', config: defaultTaxConfig },
  reports: [
    { code: 'pr.ivu-return', name: 'Planilla Mensual de IVU (SURI)', frequency: 'monthly', implemented: false },
    { code: 'pr.480-6', name: 'Forma 480.6 — Declaración informativa', frequency: 'annual', implemented: false },
    { code: 'pr.499r-1', name: 'Forma 499R-1 / 499R-2 — Retención del patrono', frequency: 'quarterly', implemented: false },
    { code: 'pr.w2pr', name: 'Comprobante de retención (W-2PR)', frequency: 'annual', implemented: false },
    { code: 'pr.financial-statements', name: 'Estados financieros', frequency: 'on_demand', implemented: true, handler: 'finreports' },
  ],
  payments: [{ code: 'nacha-ccd-ppd', name: 'Archivo ACH NACHA (CCD / PPD)', implemented: true, handler: 'ap.nacha' }],
  documents: [
    { code: 'ar_invoice', name: 'Factura de cliente', implemented: true, handler: 'print.ar_invoice' }, { code: 'ar_receipt', name: 'Recibo de cliente', implemented: true, handler: 'print.ar_receipt' }, { code: 'ap_check', name: 'Cheque a proveedor', implemented: true, handler: 'print.ap_check' },
  ],
  settings: { taxIdLabel: 'Registro de Comerciante', personalTaxIdLabel: 'Seguro Social', dateFormat: 'DD/MM/YYYY', addressFormat: 'us', phoneFormat: '(###) ###-####', fiscalYearStartMonth: '1', defaultLanguage: 'es', measurementSystem: 'imperial' },
};
