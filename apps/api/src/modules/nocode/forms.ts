import { z } from 'zod';
import { checkValue, configSchema, FIELD_TYPES, validateConfig, type FieldDef } from '../platform/custom-fields';
import { condSchema, checkCond, evaluate, type Cond } from './rules';

export const formField = z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/), label: z.string().trim().min(1).max(120), type: z.enum(FIELD_TYPES), required: z.boolean().default(false), config: configSchema.default({}), help: z.string().max(300).optional(), visibleWhen: condSchema.optional() }).strict();
export type FormField = z.infer<typeof formField>;
export const fieldsSchema = z.array(formField).min(1).max(100);

export function checkFields(fields: FormField[]): string | null {
  const keys = new Set<string>();
  for (const f of fields) {
    if (keys.has(f.key)) return `Duplicate field key "${f.key}"`; const e = validateConfig(f.type, f.config); if (e) return `${f.key}: ${e}`;
    if (f.visibleWhen) { const c = checkCond(f.visibleWhen); if (c) return `${f.key}: ${c}`; if (!refsOk(f.visibleWhen, keys)) return `${f.key}: visibleWhen may only reference fields defined before it`; }
    keys.add(f.key);
  }
  return null;
}
function refsOk(c: Cond, before: Set<string>): boolean {
  if ('all' in c) return c.all.every((x) => refsOk(x, before)); if ('any' in c) return c.any.every((x) => refsOk(x, before)); if ('not' in c) return refsOk(c.not, before);
  return before.has(c.field.split('.')[0]!);
}
/** Validates a submission: hidden fields are dropped (and never required), unknown keys are rejected. */
export function validateSubmission(fields: FormField[], data: Record<string, unknown>): { ok: true; value: Record<string, unknown> } | { ok: false; errors: string[] } {
  const errors: string[] = []; const out: Record<string, unknown> = {}; const known = new Set(fields.map((f) => f.key));
  for (const k of Object.keys(data)) if (!known.has(k)) errors.push(`${k}: unknown field`);
  for (const f of fields) {
    if (f.visibleWhen && !evaluate(f.visibleWhen, out)) continue;
    const v = data[f.key]; if (v === undefined || v === null || v === '') { if (f.required) errors.push(`${f.key}: is required`); continue; }
    const r = checkValue({ key: f.key, label: f.label, type: f.type, required: f.required, config: f.config } as FieldDef, v); if (r.ok) out[f.key] = r.value; else errors.push(r.error);
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}
