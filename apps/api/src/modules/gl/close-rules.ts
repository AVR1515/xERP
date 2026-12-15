import Decimal from 'decimal.js';

export interface PnlBalance { accountId: string; fundId: string | null; costCenterId: string | null; dimensions: Record<string, string>; net: Decimal }
export interface ClosingLine { accountId: string; debit?: string; credit?: string; fundId: string | null; costCenterId?: string | null; dimensions?: Record<string, string>; description?: string }

/**
 * Closing lines for one fund: every income/expense balance is reversed (net debit → credit and vice versa) and the difference
 * goes to retained earnings. `netIncome` is positive for a profit (credit to retained earnings).
 */
export function closingLines(balances: PnlBalance[], retainedAccountId: string): { lines: ClosingLine[]; netIncome: Decimal } {
  const live = balances.filter((b) => !b.net.isZero());
  if (!live.length) return { lines: [], netIncome: new Decimal(0) };
  const lines: ClosingLine[] = live.map((b) => ({
    accountId: b.accountId, fundId: b.fundId, costCenterId: b.costCenterId, dimensions: b.dimensions,
    ...(b.net.gt(0) ? { credit: b.net.toFixed() } : { debit: b.net.neg().toFixed() }),
  }));
  const net = live.reduce((t, b) => t.plus(b.net), new Decimal(0)); // net debit (loss) when positive
  const fundId = live[0]!.fundId;
  if (!net.isZero()) lines.push({ accountId: retainedAccountId, fundId, description: 'Net income to retained earnings', ...(net.gt(0) ? { debit: net.toFixed() } : { credit: net.neg().toFixed() }) });
  return { lines, netIncome: net.neg() };
}
