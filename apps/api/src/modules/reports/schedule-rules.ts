import { z } from 'zod';

export const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
export const scheduleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  reportId: z.string().uuid(),
  frequency: z.enum(['daily', 'weekly', 'monthly']),
  weekday: z.number().int().min(0).max(6).optional(),
  monthDay: z.number().int().min(1).max(28).optional(),
  hourUtc: z.number().int().min(0).max(23).default(7),
  format: z.enum(['csv', 'xlsx', 'pdf']),
  recipients: z.array(z.string().trim().toLowerCase().max(200).regex(EMAIL, 'Invalid e-mail address')).max(20).default([]),
  toInbox: z.boolean().default(true),
  enabled: z.boolean().default(true),
}).superRefine((v, ctx) => {
  if (v.frequency === 'weekly' && v.weekday === undefined) ctx.addIssue({ code: 'custom', path: ['weekday'], message: 'A weekly schedule needs a weekday (0 = Sunday)' });
  if (v.frequency === 'monthly' && v.monthDay === undefined) ctx.addIssue({ code: 'custom', path: ['monthDay'], message: 'A monthly schedule needs a day of the month (1-28)' });
  if (!v.toInbox && v.recipients.length === 0) ctx.addIssue({ code: 'custom', path: ['recipients'], message: 'Choose at least one delivery: inbox or an e-mail recipient' });
});
export type ScheduleInput = z.infer<typeof scheduleSchema>;

/** First run strictly after `after` (UTC): daily at hour, weekly on weekday (0 = Sunday), monthly on day 1-28. */
export function nextRun(s: { frequency: string; weekday?: number | null; monthDay?: number | null; hourUtc: number }, after: Date): Date {
  const d = new Date(Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), after.getUTCDate(), s.hourUtc));
  if (s.frequency === 'daily') { if (d <= after) d.setUTCDate(d.getUTCDate() + 1); return d; }
  if (s.frequency === 'weekly') {
    d.setUTCDate(d.getUTCDate() + ((((s.weekday ?? 0) - d.getUTCDay()) % 7) + 7) % 7);
    if (d <= after) d.setUTCDate(d.getUTCDate() + 7);
    return d;
  }
  const m = new Date(Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), s.monthDay ?? 1, s.hourUtc));
  if (m <= after) m.setUTCMonth(m.getUTCMonth() + 1);
  return m;
}
