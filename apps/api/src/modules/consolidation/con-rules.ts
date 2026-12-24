import Decimal from 'decimal.js';
import { z } from 'zod';

const D = (v: Decimal.Value) => new Decimal(v);
const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
const uuid = z.string().uuid(); const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const code = z.string().trim().min(1).max(30);
export const groupIn = z.object({ code, name: z.string().trim().min(1).max(120), currency: z.string().length(3) });
export const memberIn = z.object({ ownershipPct: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/).refine((v) => Number(v) > 0 && Number(v) <= 100, 'must be between 0 and 100').optional(), method: z.enum(['full', 'proportional']).optional() });
export const mapIn = z.object({ companyId: uuid, accountId: uuid, groupCode: code });
export const ruleIn = z.object({ name: z.string().trim().min(1).max(120), debitCode: code, creditCode: code });
const amt = z.string().regex(/^\d{1,14}(\.\d{1,2})?$/);
export const adjustmentIn = z.object({ date, description: z.string().trim().min(1).max(200), lines: z.array(z.object({ code, debit: amt.optional(), credit: amt.optional() })).min(2).max(50) });
export const consolidateQ = z.object({ asOf: date, from: date.optional() });

export type AccType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
export const isPnl = (t: string) => t === 'revenue' || t === 'expense';
export interface Bal { code: string; name: string; type: AccType; amount: string } // signed: debit positive

/** Translate one member's balances: assets/liabilities/equity at the closing rate, income and expense at the average rate; the difference is the CTA. */
export function translate(rows: Bal[], closing: string, average: string, scale = '1'): { rows: Bal[]; cta: string } {
  const out = rows.map((r): Bal => ({ ...r, amount: r2(D(r.amount).times(isPnl(r.type) ? average : closing).times(scale)).toFixed(2) }));
  const sum = out.reduce((a, r) => a.plus(r.amount), D(0));
  return { rows: out, cta: sum.neg().toFixed(2) };
}
export interface ElimRule { name: string; debitCode: string; creditCode: string }
/** An elimination debits a credit-normal account and credits a debit-normal one (e.g. IC payable vs IC receivable); the lower of both balances is eliminated and any difference is flagged. */
export function eliminate(rule: ElimRule, balances: Record<string, string>) {
  const creditBal = D(balances[rule.debitCode] ?? 0).neg(); const debitBal = D(balances[rule.creditCode] ?? 0);
  const amount = creditBal.gt(0) && debitBal.gt(0) ? Decimal.min(creditBal, debitBal) : D(0);
  return { name: rule.name, debitCode: rule.debitCode, creditCode: rule.creditCode, side1: creditBal.toFixed(2), side2: debitBal.toFixed(2), eliminated: amount.toFixed(2), mismatch: creditBal.minus(debitBal).abs().toFixed(2), reconciled: creditBal.minus(debitBal).isZero() };
}
export function statements(rows: { type: string; consolidated: string }[]) {
  const s = (t: string) => rows.filter((r) => r.type === t).reduce((a, r) => a.plus(r.consolidated), D(0));
  const assets = s('asset'); const liabilities = s('liability').neg(); const equity = s('equity').neg(); const revenue = s('revenue').neg(); const expenses = s('expense'); const net = revenue.minus(expenses);
  return { assets: assets.toFixed(2), liabilities: liabilities.toFixed(2), equity: equity.toFixed(2), revenue: revenue.toFixed(2), expenses: expenses.toFixed(2), netIncome: net.toFixed(2), balanced: assets.minus(liabilities).minus(equity).minus(net).isZero() };
}
