import type { ReactNode } from 'react';
export interface Column<T> {
  id: string;
  header: string;
  value: (row: T) => string | number | null | undefined;
  /** Display text when it differs from the raw value. */
  format?: (row: T) => string;
  /** Rich cell content (controls, badges); `value`/`format` still drive sorting, search and export. */
  render?: (row: T) => ReactNode;
  align?: 'right';
  hidden?: boolean;
}
export interface TableState { search: string; sort: { id: string; dir: 'asc' | 'desc' } | null; page: number; pageSize: number }

const text = <T,>(c: Column<T>, r: T) => c.format?.(r) ?? String(c.value(r) ?? '');

function compare(a: string | number | null | undefined, b: string | number | null | undefined): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1; // empty values always last
  if (b == null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

export function applyTable<T>(rows: readonly T[], cols: readonly Column<T>[], s: TableState) {
  const q = s.search.trim().toLowerCase();
  let out = q ? rows.filter((r) => cols.some((c) => text(c, r).toLowerCase().includes(q))) : [...rows];
  const sc = s.sort && cols.find((c) => c.id === s.sort!.id);
  if (sc && s.sort) {
    const dir = s.sort.dir === 'asc' ? 1 : -1;
    out = out.map((r, i) => ({ r, i })).sort((x, y) => {
      const a = sc.value(x.r), b = sc.value(y.r);
      return (a == null || b == null ? compare(a, b) : dir * compare(a, b)) || x.i - y.i; // stable
    }).map((x) => x.r);
  }
  const total = out.length;
  const pages = Math.max(1, Math.ceil(total / s.pageSize));
  const page = Math.min(Math.max(1, s.page), pages);
  return { rows: out.slice((page - 1) * s.pageSize, page * s.pageSize), total, pages, page };
}

/** Cells that a spreadsheet would run as formulas are neutralised (CSV injection). */
const safe = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Exports the filtered and sorted rows (all pages) using the visible columns. */
export function toCsv<T>(rows: readonly T[], cols: readonly Column<T>[]): string {
  const lines = [cols.map((c) => cell(safe(c.header))).join(',')];
  for (const r of rows) lines.push(cols.map((c) => cell(safe(text(c, r)))).join(','));
  return lines.join('\r\n') + '\r\n';
}
