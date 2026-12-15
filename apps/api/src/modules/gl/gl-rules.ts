export type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
export type Side = 'debit' | 'credit';

export const defaultNormal = (t: AccountType): Side => (t === 'asset' || t === 'expense' ? 'debit' : 'credit');

/** A child must share its parent's type; parents cannot be postable. */
export function checkParent(child: { type: AccountType }, parent: { type: AccountType; is_postable: boolean }): string | null {
  if (parent.type !== child.type) return `Parent is a ${parent.type} account; a ${child.type} account cannot sit under it`;
  return null;
}

/** True when making `parentId` the parent of `id` would create a loop. `parentOf` maps id → parent id. */
export function wouldCycle(id: string, parentId: string | null, parentOf: ReadonlyMap<string, string | null>): boolean {
  for (let cur: string | null = parentId, n = 0; cur; cur = parentOf.get(cur) ?? null, n++) { if (cur === id || n > 1000) return true; }
  return false;
}

export interface TreeNode<T> { node: T; children: TreeNode<T>[] }
export function buildTree<T extends { id: string; parent_id: string | null }>(rows: readonly T[]): TreeNode<T>[] {
  const nodes = new Map(rows.map((r) => [r.id, { node: r, children: [] as TreeNode<T>[] }]));
  const roots: TreeNode<T>[] = [];
  for (const n of nodes.values()) { const p = n.node.parent_id && nodes.get(n.node.parent_id); (p ? p.children : roots).push(n); }
  return roots;
}

export interface PostingDims { costCenterId?: string | null; fundId?: string | null; dimensions?: Record<string, string> }
export interface AccountDimRule { dimensionCode: string; requirement: 'required' | 'forbidden' }

/** Dimension rules for one posting line against its account. */
export function checkDimensions(rules: readonly AccountDimRule[], dims: PostingDims): string[] {
  const errors: string[] = [];
  for (const r of rules) {
    const has = !!dims.dimensions?.[r.dimensionCode];
    if (r.requirement === 'required' && !has) errors.push(`Dimension ${r.dimensionCode} is required for this account`);
    if (r.requirement === 'forbidden' && has) errors.push(`Dimension ${r.dimensionCode} is not allowed for this account`);
  }
  return errors;
}

/** Standard US chart template (commercial / nonprofit friendly). [code, name, type, parent code, postable] */
export const STANDARD_US: readonly [string, string, AccountType, string | null, boolean][] = [
  ['1000', 'Assets', 'asset', null, false],
  ['1100', 'Cash and cash equivalents', 'asset', '1000', false], ['1110', 'Operating checking', 'asset', '1100', true], ['1120', 'Savings', 'asset', '1100', true], ['1130', 'Petty cash', 'asset', '1100', true],
  ['1200', 'Accounts receivable', 'asset', '1000', true], ['1250', 'Allowance for doubtful accounts', 'asset', '1000', true],
  ['1300', 'Inventory', 'asset', '1000', true], ['1400', 'Prepaid expenses', 'asset', '1000', true],
  ['1500', 'Property and equipment', 'asset', '1000', true], ['1590', 'Accumulated depreciation', 'asset', '1000', true],
  ['2000', 'Liabilities', 'liability', null, false],
  ['2100', 'Accounts payable', 'liability', '2000', true], ['2200', 'Accrued expenses', 'liability', '2000', true],
  ['2300', 'Sales and use tax payable', 'liability', '2000', true], ['2310', 'IVU payable (Puerto Rico)', 'liability', '2000', true],
  ['2400', 'Payroll liabilities', 'liability', '2000', true], ['2500', 'Deferred revenue', 'liability', '2000', true], ['2700', 'Long-term debt', 'liability', '2000', true],
  ['3000', 'Equity', 'equity', null, false],
  ['3100', 'Paid-in capital', 'equity', '3000', true], ['3200', 'Retained earnings', 'equity', '3000', true],
  ['3300', 'Net assets without donor restrictions', 'equity', '3000', true], ['3400', 'Net assets with donor restrictions', 'equity', '3000', true],
  ['4000', 'Revenue', 'revenue', null, false],
  ['4100', 'Product sales', 'revenue', '4000', true], ['4200', 'Service revenue', 'revenue', '4000', true], ['4300', 'Grants and contributions', 'revenue', '4000', true], ['4900', 'Sales discounts and returns', 'revenue', '4000', true],
  ['5000', 'Cost of goods sold', 'expense', null, false],
  ['5100', 'Cost of goods sold - products', 'expense', '5000', true], ['5200', 'Purchase price variance', 'expense', '5000', true],
  ['6000', 'Operating expenses', 'expense', null, false],
  ['6100', 'Salaries and wages', 'expense', '6000', true], ['6200', 'Rent', 'expense', '6000', true], ['6300', 'Utilities', 'expense', '6000', true],
  ['6400', 'Professional fees', 'expense', '6000', true], ['6500', 'Depreciation expense', 'expense', '6000', true], ['6900', 'Bank charges', 'expense', '6000', true],
];
