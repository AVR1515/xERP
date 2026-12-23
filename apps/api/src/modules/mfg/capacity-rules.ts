import { addDays, isWorkday, nextWorkday } from './mrp-rules';

export interface CapJob { id: string; label: string; startDate: string; dueDate: string; ops: { seq: number; workCenter: string; minutes: number }[] }
export interface CapJobResult { id: string; label: string; start: string; end: string; dueDate: string; late: boolean; lateDays: number; unscheduled: boolean }
export interface LoadCell { workCenter: string; date: string; minutes: number; capacity: number }

const MAX_DAYS = 400;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * Schedules jobs through their operations over work-center calendars (Monday–Friday).
 * infinite: every operation starts when the previous one ends and ignores what else is loaded (it shows where the plan overloads).
 * finite: each work center day holds at most its capacity; earliest-due-date jobs are placed first and later ones wait.
 */
export function capacityPlan(jobs: CapJob[], capacity: Map<string, number>, mode: 'finite' | 'infinite', from: string, days: number) {
  const used = new Map<string, number>(); const key = (wc: string, d: string) => `${wc}|${d}`;
  const results: CapJobResult[] = [];
  for (const job of [...jobs].sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id))) {
    let cursor = nextWorkday(job.startDate < from ? from : job.startDate); let end = cursor; let unscheduled = false;
    for (const op of [...job.ops].sort((a, b) => a.seq - b.seq)) {
      const cap = capacity.get(op.workCenter) ?? 0;
      if (op.minutes <= 0) continue;
      if (cap <= 0) { unscheduled = true; continue; }
      let remaining = op.minutes; let d = cursor; let guard = 0;
      while (remaining > 1e-9 && guard++ < MAX_DAYS) {
        if (!isWorkday(d)) { d = addDays(d, 1); continue; }
        const free = mode === 'finite' ? cap - (used.get(key(op.workCenter, d)) ?? 0) : cap;
        const take = Math.min(Math.max(free, 0), remaining);
        if (take > 0) { used.set(key(op.workCenter, d), (used.get(key(op.workCenter, d)) ?? 0) + take); remaining -= take; end = d; }
        if (remaining > 1e-9) d = addDays(d, 1);
      }
      if (remaining > 1e-9) unscheduled = true;
      cursor = end;
    }
    const lateDays = Math.max(0, daysBetween(job.dueDate, end));
    results.push({ id: job.id, label: job.label, start: nextWorkday(job.startDate < from ? from : job.startDate), end, dueDate: job.dueDate, late: lateDays > 0, lateDays, unscheduled });
  }
  const load: LoadCell[] = []; const last = addDays(from, days);
  for (const [k, minutes] of used) { const [workCenter, date] = k.split('|') as [string, string]; if (date >= from && date < last) load.push({ workCenter, date, minutes: Math.round(minutes * 100) / 100, capacity: capacity.get(workCenter) ?? 0 }); }
  load.sort((a, b) => a.workCenter.localeCompare(b.workCenter) || a.date.localeCompare(b.date));
  return { jobs: results, load, overloaded: load.filter((l) => l.minutes > l.capacity + 1e-9) };
}
