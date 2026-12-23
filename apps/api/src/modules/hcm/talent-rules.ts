import { z } from 'zod';
import { addDays } from './hcm-rules';

export const STAGES = ['applied', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn'] as const;
export type Stage = (typeof STAGES)[number];
const NEXT: Record<Stage, Stage[]> = { applied: ['screening', 'rejected', 'withdrawn'], screening: ['interview', 'rejected', 'withdrawn'], interview: ['offer', 'rejected', 'withdrawn'], offer: ['hired', 'rejected', 'withdrawn'], hired: [], rejected: [], withdrawn: [] };
export const canMove = (from: Stage, to: Stage) => NEXT[from].includes(to);

export const ROLES = ['hr', 'manager', 'employee', 'it'] as const;
export const templateTasks = z.array(z.object({ title: z.string().trim().min(1).max(160), assigneeRole: z.enum(ROLES), dueDays: z.number().int().min(0).max(365) })).min(1).max(60);

/** Tasks of a template with their due dates counted from the employee's start date. */
export function scheduleTasks(tasks: { title: string; assigneeRole: string; dueDays: number }[], startDate: string) {
  return tasks.map((t) => ({ title: t.title, assigneeRole: t.assigneeRole, dueDate: addDays(startDate, t.dueDays) }));
}

/** Expiry date of a training completion, or null when it does not expire. */
export function expiryDate(completed: string, validityMonths: number | null): string | null {
  if (!validityMonths) return null;
  const d = new Date(`${completed}T00:00:00Z`); const day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + validityMonths);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

/** Weighted goal attainment (0–100), or null without goals. */
export function goalScore(goals: { weight: number; progress: number }[]): number | null {
  const w = goals.reduce((a, g) => a + g.weight, 0);
  return w === 0 ? null : Math.round(goals.reduce((a, g) => a + g.weight * g.progress, 0) / w);
}
