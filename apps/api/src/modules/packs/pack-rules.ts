import Decimal from 'decimal.js';
import { COMPONENT_ORDER, type ComponentId, type CountryPack } from './pack-types';

const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'];
const CODE = /^[A-Za-z0-9._-]{1,40}$/;

/** Structural checks of a pack definition: duplicates, dangling references, out-of-range rates. Empty list = valid. */
export function validatePack(p: CountryPack): string[] {
  const e: string[] = []; const dup = (name: string, xs: string[]) => { const seen = new Set<string>(); for (const x of xs) { if (seen.has(x)) e.push(`${name}: duplicate ${x}`); seen.add(x); } };
  if (!/^[A-Z]{2}(-[A-Z0-9]+)?$/.test(p.code)) e.push(`code ${p.code} must look like US or PR`); if (!/^\d+\.\d+\.\d+$/.test(p.version)) e.push('version must be MAJOR.MINOR.PATCH'); if (!/^[A-Z]{3}$/.test(p.currency)) e.push('currency must be an ISO 4217 code'); if (!p.languages.length) e.push('at least one language');
  if (p.coa) { const codes = p.coa.accounts.map((a) => a[0]); dup('coa', codes); const set = new Set(codes);
    for (const [code, , type, parent] of p.coa.accounts) { if (!CODE.test(code)) e.push(`coa: bad account code ${code}`); if (!ACCOUNT_TYPES.includes(type)) e.push(`coa: ${code} has unknown type ${type}`); if (parent && !set.has(parent)) e.push(`coa: ${code} has unknown parent ${parent}`); if (parent === code) e.push(`coa: ${code} is its own parent`); } }
  if (p.tax) { const js = new Set(p.tax.jurisdictions.map((j) => j.code)); dup('tax jurisdictions', p.tax.jurisdictions.map((j) => j.code)); dup('tax codes', p.tax.codes.map((c) => c.code));
    for (const r of p.tax.rates) { if (!js.has(r.jurisdiction)) e.push(`tax: rate "${r.name}" references unknown jurisdiction ${r.jurisdiction}`); const v = new Decimal(r.rate); if (v.lt(0) || v.gt(1)) e.push(`tax: rate "${r.name}" must be a fraction between 0 and 1`); if (!r.types.length) e.push(`tax: rate "${r.name}" has no tax type`); }
    if (p.coa) { const codes = new Set(p.coa.accounts.map((a) => a[0])); for (const [t, acc] of Object.entries(p.tax.liabilityAccounts)) if (acc && !codes.has(acc)) e.push(`tax: liability account ${acc} (${t}) is not in the pack chart`); } }
  for (const [k, items] of [['reports', p.reports], ['payments', p.payments], ['documents', p.documents]] as const) if (items) { dup(k, items.map((i) => i.code)); for (const i of items) { if (i.implemented && !i.handler) e.push(`${k}: ${i.code} is implemented but names no handler`); if (i.endpoint && !i.endpoint.startsWith('/api/v1/')) e.push(`${k}: ${i.code} endpoint must start with /api/v1/`); } }
  return e;
}
/** Components a pack provides, in install order. */
export function componentsOf(p: CountryPack): ComponentId[] {
  const has: Record<ComponentId, boolean> = { coa: !!p.coa, tax: !!p.tax, payroll: !!p.payroll, reports: !!p.reports?.length, payments: !!p.payments?.length, documents: !!p.documents?.length, settings: !!p.settings && Object.keys(p.settings).length > 0 };
  return COMPONENT_ORDER.filter((c) => has[c]);
}
/** Counts per component, for the catalogue. */
export function summarize(p: CountryPack): Record<string, number> {
  return { coa: p.coa?.accounts.length ?? 0, jurisdictions: p.tax?.jurisdictions.length ?? 0, rates: p.tax?.rates.length ?? 0, reports: p.reports?.length ?? 0, payments: p.payments?.length ?? 0, documents: p.documents?.length ?? 0, settings: Object.keys(p.settings ?? {}).length };
}
/** True when a newer pack version than the installed one exists. */
export function upgradeAvailable(installed: string, current: string): boolean {
  const a = installed.split('.').map(Number); const b = current.split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((b[i] ?? 0) !== (a[i] ?? 0)) return (b[i] ?? 0) > (a[i] ?? 0); } return false;
}
