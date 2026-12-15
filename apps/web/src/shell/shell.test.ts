import { describe, expect, it } from 'vitest';
import { en } from '../i18n/en';
import { buildNav, loadModules, matchPalette, validateRegistry } from './registry';
import type { ModuleDef } from './module';
import { interpretKey } from './shortcuts';
import { applyTable, toCsv, type Column } from './table';
import { parseRoute } from './router';
import { resolveTheme } from './theme';

const Page = () => null;
const files = import.meta.glob('../modules/*.module.{ts,tsx}', { eager: true }) as Record<string, { default: ModuleDef | ModuleDef[] }>;

describe('module registry', () => {
  const mods = loadModules(files);
  it('discovers every module file with valid, translated labels and unique ids/shortcuts', () => {
    expect(mods.length).toBeGreaterThan(8);
    for (const m of mods) expect(en[m.label], `label of ${m.id}`).toBeTypeOf('string');
    expect(() => validateRegistry(mods)).not.toThrow();
  });
  it('registers a brand-new module from a single definition', () => {
    const extra: ModuleDef = { id: 'widgets', group: 'operations', label: 'nav.inv', component: Page };
    const nav = buildNav([...mods, extra], { permissions: new Set(), licensed: [] });
    expect(nav.flatMap((g) => g.items).find((i) => i.id === 'widgets')?.availability).toBe('available');
  });
  it('rejects duplicate ids and shortcuts', () => {
    const a: ModuleDef = { id: 'a', group: 'overview', label: 'nav.home', shortcut: 'x', component: Page };
    expect(() => validateRegistry([a, { ...a, shortcut: 'y' }])).toThrow(/Duplicate module id/);
    expect(() => validateRegistry([a, { ...a, id: 'b' }])).toThrow(/Duplicate shortcut/);
  });
  it('hides what the user may not open and locks unlicensed modules', () => {
    const list: ModuleDef[] = [
      { id: 'open', group: 'overview', label: 'nav.home', component: Page },
      { id: 'secret', group: 'administration', label: 'nav.audit', permission: 'audit.log.read', component: Page },
      { id: 'gl', group: 'finance', label: 'nav.gl', licenseModule: 'gl', component: Page },
      { id: 'later', group: 'finance', label: 'nav.ap', licenseModule: 'ap', planned: true },
    ];
    const flat = (p: string[], l: string[] | null) => Object.fromEntries(buildNav(list, { permissions: new Set(p), licensed: l }).flatMap((g) => g.items).map((i) => [i.id, i.availability]));
    expect(flat([], [])).toEqual({ open: 'available', gl: 'unlicensed', later: 'planned' }); // 'secret' hidden
    expect(flat(['audit.log.read'], ['gl'])).toMatchObject({ secret: 'available', gl: 'available' });
    expect(flat([], null).gl).toBe('available'); // while the licence is loading nothing flashes as locked
  });
  it('filters the palette by label and shortcuts follow the g-then-letter model', () => {
    const items = [{ id: 'org', text: 'Organization' }, { id: 'audit', text: 'Audit log' }, { id: 'sec', text: 'Account security' }];
    expect(matchPalette(items, 'aud')).toEqual(['audit']);
    expect(matchPalette(items, 'or')).toEqual(['org']);
    expect(matchPalette(items, '')).toHaveLength(3);
    const k = (key: string, o: object = {}) => ({ key, ctrlKey: false, metaKey: false, ...o });
    expect(interpretKey(k('k', { ctrlKey: true }), false, true).action).toEqual({ type: 'palette' });
    const g = interpretKey(k('g'), false, false);
    expect(g.pendingG).toBe(true);
    expect(interpretKey(k('o'), g.pendingG, false).action).toEqual({ type: 'goto', key: 'o' });
    expect(interpretKey(k('o'), false, false).action).toBeNull();
    expect(interpretKey(k('g'), false, true).pendingG).toBe(false); // typing in a field never triggers shortcuts
    expect(interpretKey(k('?'), false, false).action).toEqual({ type: 'help' });
  });
  it('parses hash routes and resolves the theme', () => {
    expect(parseRoute('')).toBe('home');
    expect(parseRoute('#/org')).toBe('org');
    expect(parseRoute('#/audit?x=1')).toBe('audit');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
  });
});

describe('data table logic', () => {
  interface Row { name: string; qty: number | null; note?: string }
  const cols: Column<Row>[] = [
    { id: 'name', header: 'Name', value: (r) => r.name },
    { id: 'qty', header: 'Qty', value: (r) => r.qty, align: 'right' },
    { id: 'note', header: 'Note', value: (r) => r.note },
  ];
  const rows: Row[] = [{ name: 'item 10', qty: 5 }, { name: 'item 2', qty: null }, { name: 'Item 1', qty: 20, note: '=SUM(A1)' }, { name: 'beta, "x"', qty: 1 }];
  const base = { search: '', sort: null, page: 1, pageSize: 2 };

  it('sorts naturally with empty values last in both directions', () => {
    expect(applyTable(rows, cols, { ...base, pageSize: 10, sort: { id: 'name', dir: 'asc' } }).rows.map((r) => r.name)).toEqual(['beta, "x"', 'Item 1', 'item 2', 'item 10']);
    expect(applyTable(rows, cols, { ...base, pageSize: 10, sort: { id: 'qty', dir: 'desc' } }).rows.map((r) => r.qty)).toEqual([20, 5, 1, null]);
    expect(applyTable(rows, cols, { ...base, pageSize: 10, sort: { id: 'qty', dir: 'asc' } }).rows.map((r) => r.qty)).toEqual([1, 5, 20, null]);
  });
  it('filters across columns and paginates with clamping', () => {
    expect(applyTable(rows, cols, { ...base, search: 'item' }).total).toBe(3);
    const p = applyTable(rows, cols, { ...base, page: 99 });
    expect(p).toMatchObject({ page: 2, pages: 2, total: 4 });
    expect(p.rows).toHaveLength(2);
    expect(applyTable(rows, cols, { ...base, search: 'zzz' }).total).toBe(0);
  });
  it('exports CSV with quoting and formula-injection protection', () => {
    const csv = toCsv(rows, cols);
    expect(csv.split('\r\n')[0]).toBe('Name,Qty,Note');
    expect(csv).toContain('"beta, ""x"""');
    expect(csv).toContain("'=SUM(A1)");
    expect(csv).not.toMatch(/,=SUM/);
  });
});
