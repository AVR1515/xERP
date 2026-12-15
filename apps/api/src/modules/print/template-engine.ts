/** Logic-less template engine for printable documents. No code execution: only paths, a few formatters, #each and #if. */
export class TemplateError extends Error {}

type Node = { t: 'text'; v: string } | { t: 'var'; helper: string | null; path: string; line: number } | { t: 'each'; path: string; body: Node[]; line: number } | { t: 'if'; path: string; yes: Node[]; no: Node[]; line: number };
export const HELPERS = ['money', 'date', 'upper', 'number'] as const;
const MAX_ITEMS = 1000, MAX_OUTPUT = 2_000_000, MAX_DEPTH = 8;
const FORBIDDEN = /<\s*(script|iframe|object|embed|link|meta|base|form)\b|\son[a-z]+\s*=|javascript:/i;

export function compile(source: string): Node[] {
  if (source.length > 200_000) throw new TemplateError('The template is too large (200 KB maximum)');
  const bad = FORBIDDEN.exec(source); if (bad) throw new TemplateError(`The template contains disallowed markup: ${bad[0].trim()}`);
  const root: Node[] = []; const stack: { kind: 'each' | 'if'; node: Node; target: Node[]; line: number }[] = []; let cur = root;
  const re = /\{\{\s*([#/]?)\s*([^{}]*?)\s*\}\}/g; let last = 0; let m: RegExpExecArray | null;
  const lineAt = (i: number) => source.slice(0, i).split('\n').length;
  while ((m = re.exec(source))) {
    if (m.index > last) cur.push({ t: 'text', v: source.slice(last, m.index) });
    last = re.lastIndex; const line = lineAt(m.index); const [, mark, body] = m;
    if (mark === '#') {
      const [kw, path, ...rest] = body!.split(/\s+/);
      if ((kw !== 'each' && kw !== 'if') || !path || rest.length) throw new TemplateError(`Line ${line}: expected {{#each path}} or {{#if path}}`);
      checkPath(path, line);
      if (stack.length >= MAX_DEPTH) throw new TemplateError(`Line ${line}: blocks nested too deeply`);
      const node: Node = kw === 'each' ? { t: 'each', path, body: [], line } : { t: 'if', path, yes: [], no: [], line };
      cur.push(node); stack.push({ kind: kw, node, target: cur, line }); cur = node.t === 'each' ? node.body : node.yes;
    } else if (mark === '/') {
      const top = stack.pop(); if (!top || top.kind !== body) throw new TemplateError(`Line ${line}: unexpected {{/${body}}}`);
      cur = top.target;
    } else if (body === 'else') {
      const top = stack[stack.length - 1]; if (!top || top.kind !== 'if' || top.node.t !== 'if') throw new TemplateError(`Line ${line}: {{else}} outside {{#if}}`);
      cur = top.node.no;
    } else {
      const parts = body!.split(/\s+/); let helper: string | null = null; let path = parts[0]!;
      if (parts.length === 2) { helper = parts[0]!; path = parts[1]!; if (!(HELPERS as readonly string[]).includes(helper)) throw new TemplateError(`Line ${line}: unknown helper "${helper}" (use ${HELPERS.join(', ')})`); }
      else if (parts.length !== 1 || !path) throw new TemplateError(`Line ${line}: invalid expression "{{${body}}}"`);
      checkPath(path, line); cur.push({ t: 'var', helper, path, line });
    }
  }
  if (stack.length) throw new TemplateError(`Line ${stack[stack.length - 1]!.line}: unclosed {{#${stack[stack.length - 1]!.kind}}}`);
  if (last < source.length) cur.push({ t: 'text', v: source.slice(last) });
  return root;
}
function checkPath(p: string, line: number) { if (!/^(this|@root|@number|@first|@last|[A-Za-z_][\w]*)(\.[A-Za-z_]\w*)*$/.test(p)) throw new TemplateError(`Line ${line}: invalid path "${p}"`); }

type Scope = { value: unknown; number?: number; first?: boolean; last?: boolean };
const own = (o: unknown, k: string): unknown => (o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k) ? (o as Record<string, unknown>)[k] : undefined);
function resolve(path: string, scopes: Scope[]): unknown {
  const [head, ...tail] = path.split('.'); let v: unknown;
  const top = scopes[scopes.length - 1]!;
  if (head === 'this') v = top.value;
  else if (head === '@root') v = scopes[0]!.value;
  else if (head === '@number') return top.number;
  else if (head === '@first') return top.first;
  else if (head === '@last') return top.last;
  else { for (let i = scopes.length - 1; i >= 0; i--) { const x = own(scopes[i]!.value, head!); if (x !== undefined) { v = x; break; } } }
  for (const k of tail) v = own(v, k);
  return v;
}
const truthy = (v: unknown) => !(v === undefined || v === null || v === false || v === '' || v === 0 || (Array.isArray(v) && !v.length));
export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export interface RenderCtx { locale: 'en' | 'es'; currency: string }
function format(helper: string | null, v: unknown, c: RenderCtx): string {
  if (v === undefined || v === null) return '';
  const s = String(v); const tag = c.locale === 'es' ? 'es-US' : 'en-US';
  if (helper === 'money') { const n = Number(s); return Number.isFinite(n) ? new Intl.NumberFormat(tag, { style: 'currency', currency: c.currency }).format(n) : s; }
  if (helper === 'number') { const n = Number(s); return Number.isFinite(n) ? new Intl.NumberFormat(tag, { maximumFractionDigits: 6 }).format(n) : s; }
  if (helper === 'date') { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); return m ? new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`)) : s; }
  if (helper === 'upper') return s.toUpperCase();
  return s;
}
export function render(nodes: Node[], data: unknown, c: RenderCtx): string {
  let out = '';
  const walk = (ns: Node[], scopes: Scope[]) => {
    for (const n of ns) {
      if (out.length > MAX_OUTPUT) throw new TemplateError('The rendered document is too large');
      if (n.t === 'text') out += n.v;
      else if (n.t === 'var') out += escapeHtml(format(n.helper, resolve(n.path, scopes), c));
      else if (n.t === 'if') walk(truthy(resolve(n.path, scopes)) ? n.yes : n.no, scopes);
      else { const items = resolve(n.path, scopes); if (!Array.isArray(items)) continue; if (items.length > MAX_ITEMS) throw new TemplateError(`Line ${n.line}: too many items to print (${MAX_ITEMS} maximum)`); items.forEach((it, i) => walk(n.body, [...scopes, { value: it, number: i + 1, first: i === 0, last: i === items.length - 1 }])); }
    }
  };
  walk(nodes, [{ value: data }]);
  return out;
}
/** Wraps a rendered body into a complete printable page. */
export const page = (title: string, css: string, body: string, lang: string) =>
  `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${css.replace(/<\/style/gi, '')}</style></head><body>${body}</body></html>`;
