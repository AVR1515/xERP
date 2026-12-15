import Decimal from 'decimal.js';

/**
 * Pure helpers of the posting engine: a tiny, safe expression language (no eval), payload paths, conditions and templates.
 * Expressions: numbers, payload paths (`invoice.total`), `path?` (0 when missing), + - * / ( ) and unary minus.
 */

export type Payload = Record<string, unknown>;
export class RuleError extends Error {}

type Node = { k: 'num'; v: Decimal } | { k: 'path'; p: string; optional: boolean } | { k: 'neg'; a: Node } | { k: 'bin'; op: '+' | '-' | '*' | '/'; a: Node; b: Node };

export function getPath(payload: Payload, path: string): unknown {
  let cur: unknown = payload;
  for (const part of path.split('.')) { if (cur === null || typeof cur !== 'object') return undefined; cur = (cur as Record<string, unknown>)[part]; }
  return cur;
}

export function parseExpr(src: string): Node {
  const tokens = src.match(/\s*(\d+(?:\.\d+)?|[A-Za-z_][A-Za-z0-9_.]*\??|[-+*/()]|\S)/g)?.map((t) => t.trim()) ?? [];
  let i = 0;
  const peek = () => tokens[i], next = () => tokens[i++];
  const factor = (): Node => {
    const t = next();
    if (t === undefined) throw new RuleError('Unexpected end of expression');
    if (t === '-') return { k: 'neg', a: factor() };
    if (t === '(') { const e = expr(); if (next() !== ')') throw new RuleError('Missing )'); return e; }
    if (/^\d/.test(t)) return { k: 'num', v: new Decimal(t) };
    if (/^[A-Za-z_]/.test(t)) return t.endsWith('?') ? { k: 'path', p: t.slice(0, -1), optional: true } : { k: 'path', p: t, optional: false };
    throw new RuleError(`Unexpected "${t}" in expression`);
  };
  const term = (): Node => { let a = factor(); while (peek() === '*' || peek() === '/') { const op = next() as '*' | '/'; a = { k: 'bin', op, a, b: factor() }; } return a; };
  const expr = (): Node => { let a = term(); while (peek() === '+' || peek() === '-') { const op = next() as '+' | '-'; a = { k: 'bin', op, a, b: term() }; } return a; };
  if (!tokens.length) throw new RuleError('Empty expression');
  const e = expr();
  if (i < tokens.length) throw new RuleError(`Unexpected "${tokens[i]}" in expression`);
  return e;
}

export function evaluate(src: string | Node, payload: Payload): Decimal {
  const n = typeof src === 'string' ? parseExpr(src) : src;
  switch (n.k) {
    case 'num': return n.v;
    case 'neg': return evaluate(n.a, payload).neg();
    case 'path': {
      const v = getPath(payload, n.p);
      if (v === undefined || v === null || v === '') { if (n.optional) return new Decimal(0); throw new RuleError(`Missing payload field ${n.p}`); }
      if (typeof v !== 'string' && typeof v !== 'number') throw new RuleError(`Payload field ${n.p} is not a number`);
      let d: Decimal;
      try { d = new Decimal(v); } catch { throw new RuleError(`Payload field ${n.p} is not a number`); }
      if (!d.isFinite()) throw new RuleError(`Payload field ${n.p} is not a number`);
      return d;
    }
    case 'bin': {
      const a = evaluate(n.a, payload), b = evaluate(n.b, payload);
      if (n.op === '+') return a.plus(b);
      if (n.op === '-') return a.minus(b);
      if (n.op === '*') return a.mul(b);
      if (b.isZero()) throw new RuleError('Division by zero');
      return a.div(b);
    }
  }
}

export interface Condition { path: string; op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'exists' | 'in'; value?: unknown }

export function matches(conds: readonly Condition[], payload: Payload): boolean {
  return conds.every((c) => {
    const v = getPath(payload, c.path);
    if (c.op === 'exists') return v !== undefined && v !== null && v !== '';
    if (c.op === 'in') return Array.isArray(c.value) && c.value.some((x) => String(x) === String(v));
    if (c.op === 'eq') return String(v) === String(c.value);
    if (c.op === 'ne') return String(v) !== String(c.value);
    if (v === undefined || v === null || v === '') return false;
    const a = new Decimal(v as string | number), b = new Decimal(c.value as string | number);
    return c.op === 'gt' ? a.gt(b) : c.op === 'gte' ? a.gte(b) : c.op === 'lt' ? a.lt(b) : a.lte(b);
  });
}

/** `Invoice {invoice.number} for {party.name}` → text; missing fields render empty. */
export const renderTemplate = (tpl: string, payload: Payload) => tpl.replace(/\{([A-Za-z_][A-Za-z0-9_.]*)\}/g, (_m, p: string) => { const v = getPath(payload, p); return v === undefined || v === null ? '' : String(v); }).trim().slice(0, 500);

export interface RuleLine { side: 'debit' | 'credit'; accountId?: string; accountPath?: string; amount: string; memo?: string; costCenterId?: string | null; costCenterPath?: string; fundId?: string | null; fundPath?: string; dimensions?: Record<string, string> }

/** Static checks used when a rule is saved. */
export function validateRule(lines: readonly RuleLine[], conds: readonly Condition[]): string[] {
  const errors: string[] = [];
  if (lines.length < 2) errors.push('A rule needs at least two lines');
  if (!lines.some((l) => l.side === 'debit') || !lines.some((l) => l.side === 'credit')) errors.push('A rule needs at least one debit and one credit line');
  lines.forEach((l, i) => {
    if (!l.accountId && !l.accountPath) errors.push(`Line ${i + 1}: give an accountId or an accountPath`);
    if (l.accountId && l.accountPath) errors.push(`Line ${i + 1}: use either accountId or accountPath, not both`);
    try { parseExpr(l.amount); } catch (e) { errors.push(`Line ${i + 1}: ${(e as Error).message}`); }
  });
  conds.forEach((c, i) => { if ((c.op === 'gt' || c.op === 'gte' || c.op === 'lt' || c.op === 'lte') && (c.value === undefined || Number.isNaN(Number(c.value)))) errors.push(`Condition ${i + 1}: a numeric value is required`); });
  return errors;
}
