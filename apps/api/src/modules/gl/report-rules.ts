import Decimal from 'decimal.js';
import type { AccountType, Side } from './gl-rules';

export interface AcctRow { id: string; code: string; name: string; type: AccountType; normal_balance: Side; parent_id: string | null; is_postable: boolean }
export interface Activity { debit: Decimal; credit: Decimal }
export interface Node { id: string; code: string; name: string; amount: string; isPostable: boolean; children: Node[] }

/** Balance in the account's natural direction (debit-normal: debit − credit; credit-normal: credit − debit). Contra accounts come out negative. */
export const natural = (side: Side, debit: Decimal.Value, credit: Decimal.Value) => (side === 'debit' ? new Decimal(debit).minus(credit) : new Decimal(credit).minus(debit));

/**
 * Builds the account tree of one `type` with amounts rolled up from postable accounts to their headers.
 * `amountOf` gives an account's own natural amount; zero branches are dropped unless `includeZero`.
 */
export function buildSection(rows: readonly AcctRow[], type: AccountType, amountOf: (r: AcctRow) => Decimal, includeZero: boolean, decimals: number): { total: string; nodes: Node[] } {
  const own = rows.filter((r) => r.type === type);
  const ids = new Set(own.map((r) => r.id));
  const kids = new Map<string | null, AcctRow[]>();
  for (const r of own) { const k = r.parent_id && ids.has(r.parent_id) ? r.parent_id : null; kids.set(k, [...(kids.get(k) ?? []), r]); }
  const make = (r: AcctRow): { node: Node; amt: Decimal } => {
    const ch = (kids.get(r.id) ?? []).map(make);
    const amt = ch.reduce((a, c) => a.plus(c.amt), amountOf(r));
    return { amt, node: { id: r.id, code: r.code, name: r.name, amount: amt.toFixed(decimals), isPostable: r.is_postable, children: ch.filter((c) => includeZero || !c.amt.isZero() || c.node.children.length).map((c) => c.node) } };
  };
  const top = (kids.get(null) ?? []).map(make);
  const total = top.reduce((a, t) => a.plus(t.amt), new Decimal(0));
  return { total: total.toFixed(decimals), nodes: top.filter((t) => includeZero || !t.amt.isZero() || t.node.children.length).map((t) => t.node) };
}

/** Closing balance split into the debit or credit column of a trial balance. */
export function tbColumns(net: Decimal, decimals: number): { debit: string; credit: string } {
  return net.gte(0) ? { debit: net.toFixed(decimals), credit: new Decimal(0).toFixed(decimals) } : { debit: new Decimal(0).toFixed(decimals), credit: net.neg().toFixed(decimals) };
}
