import type { Key } from './i18n/en';

export interface NavGroup {
  label: Key;
  items: { id: string; label: Key; enabled: boolean }[];
}

/** Module registry for the shell. Modules appear here as phases are implemented. */
export const NAV: NavGroup[] = [
  { label: 'nav.overview', items: [{ id: 'home', label: 'nav.home', enabled: true }] },
  {
    label: 'nav.finance',
    items: [
      { id: 'gl', label: 'nav.gl', enabled: false },
      { id: 'ap', label: 'nav.ap', enabled: false },
      { id: 'ar', label: 'nav.ar', enabled: false },
      { id: 'bank', label: 'nav.bank', enabled: false },
    ],
  },
  {
    label: 'nav.operations',
    items: [
      { id: 'inv', label: 'nav.inv', enabled: false },
      { id: 'proc', label: 'nav.proc', enabled: false },
      { id: 'sales', label: 'nav.sales', enabled: false },
    ],
  },
  { label: 'nav.people', items: [{ id: 'hcm', label: 'nav.hcm', enabled: false }] },
  { label: 'nav.governance', items: [{ id: 'grc', label: 'nav.grc', enabled: false }] },
  {
    label: 'nav.administration',
    items: [
      { id: 'org', label: 'nav.org', enabled: true },
      { id: 'locale', label: 'nav.locale', enabled: true },
      { id: 'users', label: 'nav.users', enabled: false },
      { id: 'audit', label: 'nav.audit', enabled: true },
      { id: 'security', label: 'nav.security', enabled: true },
    ],
  },
];
