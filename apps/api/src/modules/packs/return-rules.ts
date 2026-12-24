import Decimal from 'decimal.js';
import { z } from 'zod';

const D = (v: Decimal.Value) => new Decimal(v);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const taxReturnQ = z.object({ from: date, to: date, region: z.enum(['US', 'PR']).optional() }).refine((q) => q.from <= q.to, 'from must not be after to');
export const form940Q = z.object({ year: z.coerce.number().int().min(2000).max(2100) });

export interface TaxRow { jurisdiction: string; jurisdictionName: string; taxType: string; name: string; rate: string; kind: string; base: string; amount: string; exempt: boolean }
/** Credit notes reduce the return; rows are in the company base currency. */
const sign = (kind: string) => (kind === 'credit_note' ? -1 : 1);

export function taxReturn(rows: TaxRow[], docs: { kind: string; subtotal: string }[], useTax: { jurisdiction: string; name: string; rate: string; base: string; amount: string }[], supplierTax: string) {
  const lines = new Map<string, { jurisdiction: string; jurisdictionName: string; taxType: string; name: string; rate: string; base: Decimal; tax: Decimal }>();
  let exempt = D(0);
  for (const r of rows) {
    const s = sign(r.kind);
    if (r.exempt) { exempt = exempt.plus(D(r.base).times(s)); continue; }
    const k = `${r.jurisdiction}|${r.taxType}|${r.rate}`; const cur = lines.get(k) ?? { jurisdiction: r.jurisdiction, jurisdictionName: r.jurisdictionName, taxType: r.taxType, name: r.name, rate: r.rate, base: D(0), tax: D(0) };
    cur.base = cur.base.plus(D(r.base).times(s)); cur.tax = cur.tax.plus(D(r.amount).times(s)); lines.set(k, cur);
  }
  const out = [...lines.values()].sort((a, b) => a.jurisdiction.localeCompare(b.jurisdiction) || a.taxType.localeCompare(b.taxType)).map((l) => ({ jurisdiction: l.jurisdiction, jurisdictionName: l.jurisdictionName, taxType: l.taxType, name: l.name, rate: l.rate, taxableSales: l.base.toFixed(2), taxCollected: l.tax.toFixed(2) }));
  const gross = docs.reduce((a, d) => a.plus(D(d.subtotal).times(sign(d.kind))), D(0)); const collected = out.reduce((a, l) => a.plus(l.taxCollected), D(0));
  const use = useTax.reduce((a, u) => a.plus(u.amount), D(0));
  return { lines: out, totals: { grossSales: gross.toFixed(2), exemptSales: exempt.toFixed(2), taxCollected: collected.toFixed(2), useTaxAccrued: use.toFixed(2), taxPayable: collected.plus(use).toFixed(2), supplierTaxPaid: D(supplierTax).toFixed(2) } };
}

export interface FutaLine { employeeId: string; region: string; ficaWages: string; gross: string; futa: string; payDate: string }
/** Form 940: FUTA wages are capped per employee at the wage base; PR employees are outside FUTA. */
export function form940(lines: FutaLine[], wageBase: string, year: number) {
  const us = lines.filter((l) => l.region === 'US'); const by = new Map<string, Decimal>();
  for (const l of us) by.set(l.employeeId, (by.get(l.employeeId) ?? D(0)).plus(l.ficaWages));
  const total = us.reduce((a, l) => a.plus(l.gross), D(0)); let taxable = D(0); let over = D(0);
  for (const w of by.values()) { const t = Decimal.min(w, wageBase); taxable = taxable.plus(t); over = over.plus(w.minus(t)); }
  const q = [0, 0, 0, 0].map(() => D(0)); for (const l of us) { const m = Number(l.payDate.slice(5, 7)); q[Math.floor((m - 1) / 3)] = q[Math.floor((m - 1) / 3)]!.plus(l.futa); }
  const tax = q.reduce((a, v) => a.plus(v), D(0));
  return { form: '940', year, employees: by.size, totalPayments: total.toFixed(2), paymentsOverWageBase: over.toFixed(2), futaTaxableWages: taxable.toFixed(2), futaWageBase: D(wageBase).toFixed(2), futaTax: tax.toFixed(2), quarterlyLiability: q.map((v, i) => ({ quarter: i + 1, liability: v.toFixed(2) })),
    warnings: ['The rate used is the net FUTA rate after the maximum state credit; credit-reduction states and state unemployment payments are not modelled.'] };
}
