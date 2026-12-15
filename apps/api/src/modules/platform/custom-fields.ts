import { z } from 'zod';

export const FIELD_TYPES = ['text', 'number', 'date', 'boolean', 'select', 'multiselect'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FieldConfig { maxLength?: number; min?: number; max?: number; options?: string[] }
export interface FieldDef { key: string; label: string; type: FieldType; required: boolean; config: FieldConfig }

export const configSchema = z.object({
  maxLength: z.number().int().min(1).max(10_000).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  options: z.array(z.string().trim().min(1).max(100)).min(1).max(200).optional(),
}).strict();

/** Checks the configuration is coherent for the type (e.g. select needs options). */
export function validateConfig(type: FieldType, c: FieldConfig): string | null {
  if ((type === 'select' || type === 'multiselect') && !c.options?.length) return 'select fields need at least one option';
  if (c.options && new Set(c.options).size !== c.options.length) return 'options must be unique';
  if (type !== 'select' && type !== 'multiselect' && c.options) return 'options only apply to select fields';
  if (type !== 'text' && c.maxLength !== undefined) return 'maxLength only applies to text fields';
  if (type !== 'number' && (c.min !== undefined || c.max !== undefined)) return 'min/max only apply to number fields';
  if (c.min !== undefined && c.max !== undefined && c.min > c.max) return 'min cannot exceed max';
  return null;
}

/** Validates one value against its definition. Returns the normalised value or an error message. `null` means "clear". */
export function checkValue(def: FieldDef, v: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error: `${def.key}: ${error}` });
  if (v === null) return def.required ? bad('is required') : { ok: true, value: null };
  switch (def.type) {
    case 'text': {
      if (typeof v !== 'string') return bad('must be text');
      if (def.required && !v.trim()) return bad('is required');
      if (v.length > (def.config.maxLength ?? 2000)) return bad(`must be at most ${def.config.maxLength ?? 2000} characters`);
      return { ok: true, value: v };
    }
    case 'number': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return bad('must be a number');
      if (def.config.min !== undefined && v < def.config.min) return bad(`must be >= ${def.config.min}`);
      if (def.config.max !== undefined && v > def.config.max) return bad(`must be <= ${def.config.max}`);
      return { ok: true, value: v };
    }
    case 'date': {
      if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return bad('must be a date (YYYY-MM-DD)');
      const d = new Date(`${v}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return bad('is not a real date');
      return { ok: true, value: v };
    }
    case 'boolean': return typeof v === 'boolean' ? { ok: true, value: v } : bad('must be true or false');
    case 'select': return typeof v === 'string' && def.config.options?.includes(v) ? { ok: true, value: v } : bad('must be one of the configured options');
    case 'multiselect': {
      if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && def.config.options?.includes(x))) return bad('must be a list of configured options');
      if (def.required && v.length === 0) return bad('is required');
      return { ok: true, value: [...new Set(v as string[])] };
    }
  }
}
