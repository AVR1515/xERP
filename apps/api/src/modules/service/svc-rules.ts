import { z } from 'zod';

export const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = (n: number) => z.string().trim().max(n);
export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const policyIn = z.object({ name: text(80).min(1), isDefault: z.boolean().optional(), targets: z.array(z.object({ priority: z.enum(PRIORITIES), responseMinutes: z.number().int().min(1).max(525600), resolveMinutes: z.number().int().min(1).max(525600) })).length(4) })
  .refine((p) => new Set(p.targets.map((t) => t.priority)).size === 4, 'Give one target per priority')
  .refine((p) => p.targets.every((t) => t.resolveMinutes >= t.responseMinutes), 'Resolution time cannot be shorter than response time');
export const ticketIn = z.object({ subject: text(200).min(1), description: text(4000).nullable().optional(), partyId: uuid, contactEmail: z.string().trim().email().nullable().optional(), productId: uuid.nullable().optional(), warrantyId: uuid.nullable().optional(), category: text(60).nullable().optional(), channel: z.enum(['email', 'phone', 'web', 'chat', 'in_person']).optional(), priority: z.enum(PRIORITIES).optional(), assigneeId: uuid.nullable().optional(), policyId: uuid.optional() });
export const ticketUpdateIn = z.object({ priority: z.enum(PRIORITIES).optional(), assigneeId: uuid.nullable().optional(), category: text(60).nullable().optional() });
export const statusIn = z.object({ status: z.enum(['open', 'waiting_customer', 'resolved', 'closed']), resolution: text(2000).optional(), articleId: uuid.nullable().optional() });
export const commentIn = z.object({ body: text(4000).min(1), internal: z.boolean().optional() });
export const articleIn = z.object({ title: text(200).min(1), body: text(20000).min(1), category: text(60).nullable().optional(), publish: z.boolean().optional() });
export const articleUpdateIn = z.object({ title: text(200).min(1).optional(), body: text(20000).min(1).optional(), category: text(60).nullable().optional(), status: z.enum(['draft', 'published', 'archived']).optional() });
export const warrantyIn = z.object({ partyId: uuid, productId: uuid, serialNo: text(80).nullable().optional(), startsOn: date, months: z.number().int().min(1).max(120), terms: text(1000).nullable().optional() });

export const addMinutes = (d: Date, m: number) => new Date(d.getTime() + m * 60000);
/** Due time: creation + SLA target + time the clock was paused waiting for the customer. */
export const dueAt = (created: Date, targetMinutes: number, pausedMinutes: number) => addMinutes(created, targetMinutes + pausedMinutes);
export const pausedMinutesBetween = (from: Date, to: Date) => Math.max(0, Math.ceil((to.getTime() - from.getTime()) / 60000));

export type SlaState = 'met' | 'met_late' | 'ok' | 'at_risk' | 'breached';
/** One SLA clock: met (done before due), met_late, running ok / at risk (≥ 80 % of the window used) or breached. */
export function slaState(created: Date, due: Date, doneAt: Date | null, now: Date): SlaState {
  if (doneAt) return doneAt <= due ? 'met' : 'met_late';
  if (now > due) return 'breached';
  return (now.getTime() - created.getTime()) / (due.getTime() - created.getTime()) >= 0.8 ? 'at_risk' : 'ok';
}

const NEXT: Record<string, string[]> = { new: ['open', 'waiting_customer', 'resolved'], open: ['waiting_customer', 'resolved'], waiting_customer: ['open', 'resolved'], resolved: ['open', 'closed'], closed: [] };
export const canMove = (from: string, to: string) => (NEXT[from] ?? []).includes(to);

/** Warranty end date: start + months, clamped to the last day of a shorter month, minus one day (inclusive coverage). */
export function warrantyEnd(start: string, months: number): string {
  const [y, m, d] = start.split('-').map(Number) as [number, number, number];
  const total = (m - 1) + months; const ty = y + Math.floor(total / 12); const tm = total % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  const end = new Date(Date.UTC(ty, tm, Math.min(d, last)));
  end.setUTCDate(end.getUTCDate() - 1);
  return end.toISOString().slice(0, 10);
}
export const covered = (w: { status: string; startsOn: string; endsOn: string }, on: string) => w.status === 'active' && on >= w.startsOn && on <= w.endsOn;
