export type Frequency = 'weekly' | 'monthly' | 'quarterly' | 'yearly';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (s: string) => new Date(`${s}T00:00:00Z`);
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/** The occurrence after `date`; monthly-based frequencies keep `anchorDay`, clamped to short months (31 → Feb 28/29). */
export function nextOccurrence(date: string, frequency: Frequency, anchorDay: number): string {
  const d = utc(date);
  if (frequency === 'weekly') { d.setUTCDate(d.getUTCDate() + 7); return iso(d); }
  const months = frequency === 'monthly' ? 1 : frequency === 'quarterly' ? 3 : 12;
  const total = d.getUTCFullYear() * 12 + d.getUTCMonth() + months;
  const y = Math.floor(total / 12), m = total % 12;
  return iso(new Date(Date.UTC(y, m, Math.min(anchorDay, daysIn(y, m)))));
}

/** Every occurrence from `from` (inclusive) up to `asOf` and `endDate`, capped to avoid runaway catch-ups. */
export function dueOccurrences(from: string, frequency: Frequency, anchorDay: number, asOf: string, endDate?: string | null, cap = 24): string[] {
  const out: string[] = [];
  for (let d = from; d <= asOf && (!endDate || d <= endDate) && out.length < cap; d = nextOccurrence(d, frequency, anchorDay)) out.push(d);
  return out;
}

export const addDays = (date: string, n: number) => { const d = utc(date); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
