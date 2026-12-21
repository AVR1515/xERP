import Decimal from 'decimal.js';
import { r2 } from './payroll-rules';

/** Pure rules for benefits and deductions. `pre_tax` = Section 125 (reduces income tax and FICA); `pre_tax_income` = 401(k)/retirement (income tax only). */
export type TaxTreatment = 'pre_tax' | 'pre_tax_income' | 'post_tax';
export interface DeductionDef {
  deductionTypeId: string; code: string; name: string; kind: string; taxTreatment: TaxTreatment; calcMethod: 'fixed' | 'percent';
  amount: string; employerMatchPct: string; employerFixed: string; annualLimit: string | null; ytd: string;
}
export interface DeductionItem { deductionTypeId: string; code: string; name: string; kind: string; taxTreatment: TaxTreatment; amount: Decimal; employerAmount: Decimal }
const ZERO = new Decimal(0);

/** Pre-tax items and the unconstrained post-tax items for a pay period (post-tax limits are applied later by {@link limitPostTax}). */
export function computeDeductions(gross: Decimal, defs: DeductionDef[]): { items: DeductionItem[]; warnings: string[] } {
  const warnings: string[] = []; const items: DeductionItem[] = [];
  let preUsed = ZERO;
  for (const d of defs) {
    let amt = d.calcMethod === 'percent' ? gross.times(d.amount).div(100) : new Decimal(d.amount);
    amt = r2(amt);
    if (d.annualLimit !== null) {
      const room = Decimal.max(ZERO, new Decimal(d.annualLimit).minus(d.ytd));
      if (amt.gt(room)) { warnings.push(`${d.code}: annual limit reached`); amt = room; }
    }
    if (d.taxTreatment !== 'post_tax') {
      const room = Decimal.max(ZERO, gross.minus(preUsed));
      if (amt.gt(room)) { warnings.push(`${d.code}: limited to the available gross pay`); amt = room; }
      preUsed = preUsed.plus(amt);
    }
    const employer = amt.gt(0) ? r2(amt.times(d.employerMatchPct).div(100).plus(d.employerFixed)) : ZERO;
    items.push({ deductionTypeId: d.deductionTypeId, code: d.code, name: d.name, kind: d.kind, taxTreatment: d.taxTreatment, amount: amt, employerAmount: employer });
  }
  return { items, warnings };
}

/** Garnishments are capped at 25 % of disposable earnings (CCPA general limit), and post-tax items never push net pay below zero. */
export function limitPostTax(items: DeductionItem[], availableNet: Decimal, disposable: Decimal): { items: DeductionItem[]; warnings: string[] } {
  const warnings: string[] = []; let room = Decimal.max(ZERO, availableNet); let garnRoom = Decimal.max(ZERO, r2(disposable.times('0.25')));
  const out = items.map((it) => {
    if (it.taxTreatment !== 'post_tax') return it;
    let amt = it.amount;
    if (it.kind === 'garnishment' && amt.gt(garnRoom)) { warnings.push(`${it.code}: garnishment limited to 25% of disposable earnings`); amt = garnRoom; }
    if (amt.gt(room)) { warnings.push(`${it.code}: limited so net pay is not negative`); amt = room; }
    room = room.minus(amt); if (it.kind === 'garnishment') garnRoom = garnRoom.minus(amt);
    return amt.eq(it.amount) ? it : { ...it, amount: amt, employerAmount: amt.isZero() ? ZERO : it.employerAmount };
  });
  return { items: out, warnings };
}

export const sumAmount = (items: DeductionItem[], pick: (i: DeductionItem) => boolean = () => true) => items.filter(pick).reduce((a, i) => a.plus(i.amount), ZERO);
