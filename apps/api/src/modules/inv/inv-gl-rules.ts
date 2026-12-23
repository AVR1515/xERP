import Decimal from 'decimal.js';

export interface GlAccounts { wip?: string | null; inventory: string; cogs: string; grni: string; adjustment: string; ppv: string; revaluation: string }
export interface CostEntry { kind: string; value: string; variance: string; isStandard: boolean; returnToVendor?: boolean; returnFromCustomer?: boolean; productionIssue?: boolean; productionReceipt?: boolean }
export interface JournalLine { accountId: string; debit?: string; credit?: string; description?: string }

const abs = (v: string) => new Decimal(v).abs();
const f = (d: Decimal) => d.toFixed(2);

/**
 * Journal lines for one valuation entry (the accounting side of the sub-ledger). Returns null when nothing needs posting.
 * Receipts and landed costs credit the "goods received not invoiced" clearing account; the AP invoice clears it later.
 */
export function entryLines(e: CostEntry, a: GlAccounts, memo: string): JournalLine[] | null {
  const v = new Decimal(e.value), x = new Decimal(e.variance);
  const lines: JournalLine[] = [];
  const dr = (accountId: string, d: Decimal) => { if (d.gt(0)) lines.push({ accountId, debit: f(d), description: memo }); };
  const cr = (accountId: string, d: Decimal) => { if (d.gt(0)) lines.push({ accountId, credit: f(d), description: memo }); };
  switch (e.kind) {
    case 'receipt':
      if (e.productionReceipt) { if (!a.wip) return null; dr(a.inventory, v); if (x.gt(0)) dr(a.ppv, x); else cr(a.ppv, x.abs()); cr(a.wip, v.plus(x)); break; }
      dr(a.inventory, v); if (x.gt(0)) dr(a.ppv, x); else cr(a.ppv, x.abs()); cr(e.returnFromCustomer ? a.cogs : a.grni, v.plus(x));
      break;
    case 'issue':
      if (e.productionIssue) { if (!a.wip) return null; dr(a.wip, v.abs()); cr(a.inventory, v.abs()); break; }
      dr(e.returnToVendor ? a.grni : a.cogs, v.abs()); cr(a.inventory, v.abs());
      break;
    case 'adjust_in':
      dr(a.inventory, v); cr(a.adjustment, v);
      break;
    case 'adjust_out':
      dr(a.adjustment, v.abs()); cr(a.inventory, v.abs());
      break;
    case 'landed':
      dr(a.inventory, v); dr(e.isStandard ? a.ppv : a.cogs, x); cr(a.grni, v.plus(x));
      break;
    case 'revaluation':
      if (v.gt(0)) { dr(a.inventory, v); cr(a.revaluation, v); } else { dr(a.revaluation, v.abs()); cr(a.inventory, v.abs()); }
      break;
    default:
      return null;
  }
  return lines.length ? lines : null;
}

export function balanced(lines: JournalLine[]): boolean {
  const d = lines.reduce((s, l) => s.plus(l.debit ?? 0), new Decimal(0)), c = lines.reduce((s, l) => s.plus(l.credit ?? 0), new Decimal(0));
  return d.eq(c);
}

export { abs };
