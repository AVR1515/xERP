import type { Key } from '../i18n/en';
import type { GroupId, ModuleDef } from './module';

export const GROUPS: { id: GroupId; label: Key }[] = [
  { id: 'overview', label: 'nav.overview' },
  { id: 'masterdata', label: 'nav.masterdata' },
  { id: 'finance', label: 'nav.finance' },
  { id: 'operations', label: 'nav.operations' },
  { id: 'people', label: 'nav.people' },
  { id: 'governance', label: 'nav.governance' },
  { id: 'administration', label: 'nav.administration' },
];

export type Availability = 'available' | 'planned' | 'unlicensed';
export interface NavItem { id: string; label: Key; availability: Availability; shortcut?: string }
export interface NavGroup { id: GroupId; label: Key; items: NavItem[] }

export interface NavContext {
  permissions: ReadonlySet<string>;
  /** Licensed business modules; `null` while still loading (nothing is shown as locked yet). */
  licensed: readonly string[] | null;
}

export const isPermitted = (m: ModuleDef, permissions: ReadonlySet<string>) =>
  [m.permission ?? []].flat().every((p) => permissions.has(p));

/** Navigation visible to the user: no entry for pages they cannot open, locked entries for unlicensed modules. */
export function buildNav(modules: readonly ModuleDef[], ctx: NavContext): NavGroup[] {
  return GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    items: modules
      .filter((m) => m.group === g.id && isPermitted(m, ctx.permissions))
      .map<NavItem>((m) => ({
        id: m.id,
        label: m.label,
        shortcut: m.shortcut,
        availability: m.planned || !m.component ? 'planned' : m.licenseModule && ctx.licensed && !ctx.licensed.includes(m.licenseModule) ? 'unlicensed' : 'available',
      })),
  })).filter((g) => g.items.length > 0);
}

/** Throws on duplicated ids or shortcuts so a bad module file fails the test suite, not the user. */
export function validateRegistry(modules: readonly ModuleDef[]): void {
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const m of modules) {
    if (ids.has(m.id)) throw new Error(`Duplicate module id: ${m.id}`);
    ids.add(m.id);
    if (m.shortcut) {
      if (!/^[a-z]$/.test(m.shortcut)) throw new Error(`Shortcut for ${m.id} must be one lowercase letter`);
      if (keys.has(m.shortcut)) throw new Error(`Duplicate shortcut "g ${m.shortcut}" (${m.id})`);
      keys.add(m.shortcut);
    }
  }
}

/** Loads every `src/modules/*.module.tsx` automatically. */
export function loadModules(files: Record<string, { default: ModuleDef | ModuleDef[] }>): ModuleDef[] {
  const all = Object.values(files).flatMap((f) => [f.default].flat());
  validateRegistry(all);
  return all;
}

export function matchPalette(items: { id: string; text: string }[], query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.map((i) => i.id);
  return items
    .map((i) => ({ id: i.id, at: i.text.toLowerCase().indexOf(q) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((x) => x.id);
}
