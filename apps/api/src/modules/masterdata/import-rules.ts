/** Pure helpers for bulk import/export: RFC 4180 CSV, header normalisation, booleans. */

export function parseCsv(text: string): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false, i = 0, touched = false;
  while (i < src.length) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i += 2; continue; } quoted = false; i++; continue; }
      cell += ch; i++; continue;
    }
    if (ch === '"' && cell === '') { quoted = true; touched = true; i++; continue; }
    if (ch === ',') { row.push(cell); cell = ''; touched = true; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      i++;
      if (touched || cell !== '') { row.push(cell); rows.push(row); }
      row = []; cell = ''; touched = false; continue;
    }
    cell += ch; touched = true; i++;
  }
  if (quoted) throw new Error('Unterminated quoted field');
  if (touched || cell !== '') { row.push(cell); rows.push(row); }
  return rows;
}

/** Cells that a spreadsheet would execute as formulas are neutralised on export (CSV injection). */
export const safeCell = (v: unknown): string => {
  const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
};

export function toCsv(header: string[], rows: unknown[][]): string {
  const esc = (v: unknown) => { const s = safeCell(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [header, ...rows].map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

export const normHeader = (h: string) => h.trim().toLowerCase().replace(/[\s-]+/g, '_').replace(/[^a-z0-9_]/g, '');

export function parseBool(v: string | undefined): boolean | undefined {
  if (v === undefined || v.trim() === '') return undefined;
  const s = v.trim().toLowerCase();
  if (['1', 'true', 'yes', 'y', 'si', 'sí', 'x'].includes(s)) return true;
  if (['0', 'false', 'no', 'n'].includes(s)) return false;
  throw new Error(`"${v}" is not a yes/no value`);
}

/** Turns a table (first row = headers) into objects keyed by normalised header; blank rows dropped. */
export function tableToRecords(table: string[][], known: readonly string[]): { records: { line: number; data: Record<string, string> }[]; unknown: string[] } {
  if (!table.length) throw new Error('The file is empty');
  const headers = table[0]!.map(normHeader);
  const unknown = headers.filter((h) => h && !known.includes(h));
  const records = table.slice(1).map((r, idx) => ({ line: idx + 2, r })).filter(({ r }) => r.some((c) => c.trim() !== ''))
    .map(({ line, r }) => ({ line, data: Object.fromEntries(headers.map((h, k) => [h, (r[k] ?? '').trim()]).filter(([h]) => h)) as Record<string, string> }));
  return { records, unknown };
}
