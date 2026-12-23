import Decimal from 'decimal.js';
import { z } from 'zod';

export const uuid = z.string().uuid();
const num = z.string().regex(/^-?\d{1,14}(\.\d{1,6})?$/);
const pos = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).refine((v) => Number(v) > 0, 'must be greater than zero');
const text = (n: number) => z.string().trim().min(1).max(n);

export const charIn = z.object({ name: text(80), kind: z.enum(['measure', 'pass_fail']), unit: z.string().trim().max(12).nullable().optional(), minValue: num.nullable().optional(), maxValue: num.nullable().optional(), critical: z.boolean().optional() })
  .refine((c) => c.kind === 'pass_fail' || c.minValue != null || c.maxValue != null, { message: 'A measured characteristic needs a minimum or a maximum' })
  .refine((c) => c.minValue == null || c.maxValue == null || new Decimal(c.minValue).lte(c.maxValue), { message: 'The minimum cannot exceed the maximum' });
export const planIn = z.object({ code: text(20), name: text(80), productId: uuid, blocking: z.boolean().optional(), chars: z.array(charIn).min(1).max(60) });
export const inspectionIn = z.object({ planId: uuid, orderId: uuid.nullable().optional(), lotRef: z.string().trim().max(60).nullable().optional(), quantity: pos });
export const resultIn = z.object({ results: z.array(z.object({ charId: uuid, value: num.nullable().optional(), passed: z.boolean().optional(), note: z.string().trim().max(200).nullable().optional() })).min(1), rejectedQuantity: z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).optional(), notes: z.string().trim().max(500).nullable().optional() });
export const ncrIn = z.object({ productId: uuid, description: text(500), severity: z.enum(['minor', 'major', 'critical']), quantity: z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).optional(), orderId: uuid.nullable().optional(), inspectionId: uuid.nullable().optional() });
export const dispositionIn = z.object({ disposition: z.enum(['use_as_is', 'rework', 'scrap', 'return_to_vendor']), cause: z.string().trim().max(500).nullable().optional() });
export const capaIn = z.object({ ncrId: uuid.nullable().optional(), kind: z.enum(['corrective', 'preventive']), title: text(120), rootCause: z.string().trim().max(500).nullable().optional(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), actions: z.array(z.object({ description: text(300), assignee: z.string().trim().max(80).nullable().optional(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() })).max(30).optional() });

export interface Char { id: string; name: string; kind: 'measure' | 'pass_fail'; minValue: string | null; maxValue: string | null; critical: boolean }
export interface Verdict { charId: string; passed: boolean; critical: boolean; reason?: string }
/** Judges one reading: measurements must fall inside the limits (inclusive); pass/fail readings come as a flag. */
export function judge(c: Char, value: string | null | undefined, passed: boolean | undefined): Verdict {
  if (c.kind === 'pass_fail') {
    if (passed === undefined) throw new Error(`"${c.name}" needs a pass/fail result`);
    return { charId: c.id, passed, critical: c.critical };
  }
  if (value == null) throw new Error(`"${c.name}" needs a measured value`);
  const v = new Decimal(value);
  if (c.minValue != null && v.lt(c.minValue)) return { charId: c.id, passed: false, critical: c.critical, reason: `below minimum ${new Decimal(c.minValue).toFixed()}` };
  if (c.maxValue != null && v.gt(c.maxValue)) return { charId: c.id, passed: false, critical: c.critical, reason: `above maximum ${new Decimal(c.maxValue).toFixed()}` };
  return { charId: c.id, passed: true, critical: c.critical };
}
/** The inspection passes only if every characteristic does; the worst failing characteristic sets the NCR severity. */
export function outcome(vs: Verdict[]): { status: 'passed' | 'failed'; severity: 'minor' | 'major' | 'critical' | null; failures: number } {
  const bad = vs.filter((v) => !v.passed);
  if (!bad.length) return { status: 'passed', severity: null, failures: 0 };
  return { status: 'failed', severity: bad.some((b) => b.critical) ? 'critical' : bad.length > 1 ? 'major' : 'minor', failures: bad.length };
}
/** Statistics for the quality dashboard: first-pass yield and defect rate by units. */
export function quality(rows: { status: string; inspected: string; rejected: string }[]): { inspections: number; failed: number; passRate: string | null; defectRate: string | null } {
  const done = rows.filter((r) => r.status !== 'open'); if (!done.length) return { inspections: 0, failed: 0, passRate: null, defectRate: null };
  const failed = done.filter((r) => r.status === 'failed').length;
  const ins = done.reduce((s, r) => s.plus(r.inspected), new Decimal(0)), rej = done.reduce((s, r) => s.plus(r.rejected), new Decimal(0));
  return { inspections: done.length, failed, passRate: new Decimal(done.length - failed).div(done.length).times(100).toFixed(1), defectRate: rej.div(ins).times(100).toFixed(2) };
}
