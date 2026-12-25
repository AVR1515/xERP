import { z } from 'zod';

export type Cond = { all: Cond[] } | { any: Cond[] } | { not: Cond } | { field: string; op: Op; value?: unknown };
const OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'in', 'exists', 'empty'] as const;
export type Op = (typeof OPS)[number];
const PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+){0,5}$/;
export const MAX_LEAVES = 20; const MAX_DEPTH = 4;

export const condSchema: z.ZodType<Cond> = z.lazy(() => z.union([
  z.object({ all: z.array(condSchema).min(1).max(MAX_LEAVES) }).strict(), z.object({ any: z.array(condSchema).min(1).max(MAX_LEAVES) }).strict(), z.object({ not: condSchema }).strict(),
  z.object({ field: z.string().regex(PATH), op: z.enum(OPS), value: z.unknown().optional() }).strict(),
]));
/** Rejects conditions that are too deep or too large to be sensible (they are evaluated on every event). */
export function checkCond(c: Cond, depth = 1, acc = { n: 0 }): string | null {
  if (depth > MAX_DEPTH) return `Conditions can nest at most ${MAX_DEPTH} levels`;
  if ('all' in c || 'any' in c) { for (const x of 'all' in c ? c.all : c.any) { const e = checkCond(x, depth + 1, acc); if (e) return e; } return null; }
  if ('not' in c) return checkCond(c.not, depth + 1, acc);
  if (++acc.n > MAX_LEAVES) return `At most ${MAX_LEAVES} comparisons per rule`;
  if ((c.op === 'in') && !Array.isArray(c.value)) return `"in" needs a list`;
  if (!['exists', 'empty'].includes(c.op) && c.value === undefined) return `"${c.op}" needs a value`;
  return null;
}
export function getPath(ctx: unknown, path: string): unknown {
  let cur: unknown = ctx; for (const p of path.split('.')) { if (cur === null || typeof cur !== 'object' || p === '__proto__' || p === 'constructor') return undefined; cur = (cur as Record<string, unknown>)[p]; } return cur;
}
const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
function cmp(a: unknown, b: unknown): number | null { const x = num(a), y = num(b); if (!Number.isNaN(x) && !Number.isNaN(y)) return x - y; return typeof a === 'string' && typeof b === 'string' ? (a < b ? -1 : a > b ? 1 : 0) : null; }
export function evaluate(c: Cond | null | undefined, ctx: unknown): boolean {
  if (!c) return true;
  if ('all' in c) return c.all.every((x) => evaluate(x, ctx)); if ('any' in c) return c.any.some((x) => evaluate(x, ctx)); if ('not' in c) return !evaluate(c.not, ctx);
  const v = getPath(ctx, c.field);
  switch (c.op) {
    case 'exists': return v !== undefined && v !== null; case 'empty': return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
    case 'eq': return v === c.value || (cmp(v, c.value) === 0); case 'ne': return !(v === c.value || cmp(v, c.value) === 0);
    case 'gt': { const r = cmp(v, c.value); return r !== null && r > 0; } case 'gte': { const r = cmp(v, c.value); return r !== null && r >= 0; }
    case 'lt': { const r = cmp(v, c.value); return r !== null && r < 0; } case 'lte': { const r = cmp(v, c.value); return r !== null && r <= 0; }
    case 'contains': return Array.isArray(v) ? v.includes(c.value) : typeof v === 'string' && typeof c.value === 'string' && v.toLowerCase().includes(c.value.toLowerCase());
    case 'in': return Array.isArray(c.value) && c.value.some((x) => x === v || cmp(v, x) === 0);
  }
}
/** `{{after.total}}` placeholders; unknown paths render empty. Only plain data is reachable. */
export function render(tpl: string, ctx: unknown): string {
  return tpl.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*\}\}/g, (_m, p: string) => { const v = getPath(ctx, p); return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); });
}

const tpl = z.string().min(1).max(500);
export const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('notify'), userId: z.string().uuid().optional(), toActor: z.boolean().optional(), title: tpl, body: z.string().max(1000).optional() }).strict().refine((a) => !!a.userId !== !!a.toActor, 'Choose userId or toActor'),
  z.object({ type: z.literal('start_approval'), amountField: z.string().regex(PATH).optional(), summary: z.string().max(200).optional() }).strict(),
  z.object({ type: z.literal('set_custom_field'), key: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/), value: z.union([z.string().max(500), z.number(), z.boolean()]) }).strict(),
  z.object({ type: z.literal('plugin'), key: z.string().regex(/^[a-z][a-z0-9-]{2,39}$/) }).strict(),
  z.object({ type: z.literal('http'), url: z.string().url().max(500) }).strict(),
]);
export type Action = z.infer<typeof actionSchema>;
export const triggerSchema = z.string().refine((s) => /^(\*|[a-z_]+\.(\*|[a-z_]+)|\*\.[a-z_]+)$/.test(s), 'Use entity.action, entity.* or *.action');
