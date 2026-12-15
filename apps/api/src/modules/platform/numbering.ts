export type Reset = 'never' | 'yearly' | 'monthly';

/** `{YYYY}`, `{YY}`, `{MM}` and exactly one `{N}` or `{N:width}` (zero padded). Everything else is literal. */
const TOKEN = /\{(YYYY|YY|MM|N(?::(\d{1,2}))?)\}/g;

export function validateFormat(format: string, reset: Reset): string | null {
  if (format.length > 60) return 'format is too long';
  const n = [...format.matchAll(TOKEN)].filter((m) => m[1]!.startsWith('N'));
  if (n.length !== 1) return 'format must contain exactly one {N} or {N:width} sequence token';
  if (/[{}]/.test(format.replace(TOKEN, ''))) return 'unknown or malformed {token}';
  if (reset === 'yearly' && !/\{(YYYY|YY)\}/.test(format)) return 'a yearly reset needs {YYYY} or {YY} so numbers stay unique';
  if (reset === 'monthly' && !(/\{(YYYY|YY)\}/.test(format) && /\{MM\}/.test(format))) return 'a monthly reset needs {YYYY} (or {YY}) and {MM}';
  return null;
}

/** Counter bucket for a document date (`YYYY-MM-DD`). */
export function periodFor(reset: Reset, date: string): string {
  return reset === 'never' ? '' : reset === 'yearly' ? date.slice(0, 4) : date.slice(0, 7);
}

export function renderNumber(format: string, n: number, date: string): string {
  return format.replace(TOKEN, (_all, tok: string, width?: string) => {
    if (tok === 'YYYY') return date.slice(0, 4);
    if (tok === 'YY') return date.slice(2, 4);
    if (tok === 'MM') return date.slice(5, 7);
    return String(n).padStart(width ? Number(width) : 0, '0');
  });
}
