import Decimal from 'decimal.js';

export interface LineIn { accountId: string; description?: string | null; debit?: string; credit?: string; costCenterId?: string | null; fundId?: string | null; dimensions?: Record<string, string> }
export interface LineOut { accountId: string; description: string | null; debit: string; credit: string; debitBase: string; creditBase: string; costCenterId: string | null; fundId: string | null; dimensions: Record<string, string> }

const D = (v?: string) => new Decimal(v && v !== '' ? v : '0');
export const round = (d: Decimal, decimals: number) => d.toDecimalPlaces(decimals, Decimal.ROUND_HALF_EVEN);

/** Shape problems per line (1-based): exactly one positive side, amounts within the currency's decimals. */
export function lineShapeErrors(lines: readonly LineIn[], decimals: number): string[] {
  const errors: string[] = [];
  lines.forEach((l, i) => {
    const n = i + 1; const d = D(l.debit), c = D(l.credit);
    if (d.isNaN() || c.isNaN() || d.isNeg() || c.isNeg()) return void errors.push(`Line ${n}: amounts must be non-negative numbers`);
    if (d.gt(0) === c.gt(0)) errors.push(`Line ${n}: enter either a debit or a credit greater than zero`);
    if (d.decimalPlaces() > decimals || c.decimalPlaces() > decimals) errors.push(`Line ${n}: the currency allows at most ${decimals} decimals`);
  });
  return errors;
}

/**
 * Converts every line to the base currency at `rate` (half-even). Rounding can leave base debits and credits a few minor units
 * apart even though the journal balances in its own currency; that difference is absorbed by the largest line on the heavier side
 * (never more than one minor unit per line), otherwise the journal is genuinely unbalanced.
 */
export function toBase(lines: readonly LineIn[], rate: string, currencyDecimals: number, baseDecimals: number): { lines: LineOut[]; totalDebit: string; totalCredit: string; balanced: boolean; transactionBalanced: boolean } {
  const r = new Decimal(rate);
  const out: LineOut[] = lines.map((l) => {
    const d = D(l.debit), c = D(l.credit);
    return { accountId: l.accountId, description: l.description ?? null, debit: d.toFixed(currencyDecimals), credit: c.toFixed(currencyDecimals),
      debitBase: round(d.mul(r), baseDecimals).toFixed(baseDecimals), creditBase: round(c.mul(r), baseDecimals).toFixed(baseDecimals),
      costCenterId: l.costCenterId ?? null, fundId: l.fundId ?? null, dimensions: l.dimensions ?? {} };
  });
  const sum = (k: 'debit' | 'credit') => out.reduce((a, l) => a.plus(l[k]), new Decimal(0));
  const transactionBalanced = sum('debit').eq(sum('credit'));
  let bd = out.reduce((a, l) => a.plus(l.debitBase), new Decimal(0)), bc = out.reduce((a, l) => a.plus(l.creditBase), new Decimal(0));
  if (transactionBalanced && !bd.eq(bc) && out.length) {
    const diff = bd.minus(bc); const unit = new Decimal(10).pow(-baseDecimals);
    if (diff.abs().lte(unit.mul(out.length))) {
      // Move the difference onto the largest line of the side that is too small... so totals match.
      const side: 'debitBase' | 'creditBase' = diff.gt(0) ? 'creditBase' : 'debitBase';
      const idx = out.reduce((best, l, i) => (new Decimal(l[side]).gt(new Decimal(out[best]![side])) ? i : best), 0);
      if (new Decimal(out[idx]![side]).gt(0)) {
        out[idx]![side] = new Decimal(out[idx]![side]).plus(diff.abs()).toFixed(baseDecimals);
        bd = out.reduce((a, l) => a.plus(l.debitBase), new Decimal(0)); bc = out.reduce((a, l) => a.plus(l.creditBase), new Decimal(0));
      }
    }
  }
  return { lines: out, totalDebit: bd.toFixed(baseDecimals), totalCredit: bc.toFixed(baseDecimals), balanced: bd.eq(bc) && bd.gt(0), transactionBalanced };
}
