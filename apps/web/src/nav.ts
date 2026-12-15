export interface NavGroup {
  label: string;
  items: { id: string; label: string; enabled: boolean }[];
}

/** Module registry for the shell. Modules appear here as phases are implemented. */
export const NAV: NavGroup[] = [
  { label: 'Overview', items: [{ id: 'home', label: 'Home', enabled: true }] },
  {
    label: 'Finance',
    items: [
      { id: 'gl', label: 'General Ledger', enabled: false },
      { id: 'ap', label: 'Payables', enabled: false },
      { id: 'ar', label: 'Receivables', enabled: false },
      { id: 'bank', label: 'Banking', enabled: false },
    ],
  },
  {
    label: 'Operations',
    items: [
      { id: 'inv', label: 'Inventory', enabled: false },
      { id: 'proc', label: 'Procurement', enabled: false },
      { id: 'sales', label: 'Sales', enabled: false },
    ],
  },
  { label: 'People', items: [{ id: 'hcm', label: 'Human Capital', enabled: false }] },
  { label: 'Governance', items: [{ id: 'grc', label: 'Risk & Compliance', enabled: false }] },
  {
    label: 'Administration',
    items: [
      { id: 'org', label: 'Organization', enabled: true },
      { id: 'users', label: 'Users & Roles', enabled: false },
      { id: 'audit', label: 'Audit log', enabled: true },
    ],
  },
];
