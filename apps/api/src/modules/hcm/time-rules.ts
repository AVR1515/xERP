import Decimal from 'decimal.js';
import { addDays } from './hcm-rules';

const ymd = (y: number, m: number, d: number) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
export const lastDay = (month: string) => { const [y, m] = month.split('-').map(Number) as [number, number]; return ymd(y, m, new Date(Date.UTC(y, m, 0)).getUTCDate()); };
export const daysInMonth = (month: string) => Number(lastDay(month).slice(8));

/** Completed months of service at `asOf` (a month completes on the anniversary day, or the last day of a shorter month). */
export function tenureMonths(hire: string, asOf: string): number {
  const [hy, hm, hd] = hire.split('-').map(Number) as [number, number, number]; const [ay, am, ad] = asOf.split('-').map(Number) as [number, number, number];
  let n = (ay - hy) * 12 + (am - hm);
  const target = Math.min(hd, new Date(Date.UTC(ay, am, 0)).getUTCDate());
  if (ad < target) n--;
  return Math.max(0, n);
}
export interface Tier { from_months: number; hours_per_month: string }
/** Monthly accrual rate for a tenure: the tier with the highest `from_months` already reached. */
export function rateFor(tiers: Tier[], months: number): Decimal {
  const t = [...tiers].sort((a, b) => b.from_months - a.from_months).find((x) => x.from_months <= months);
  return new Decimal(t?.hours_per_month ?? 0);
}

/**
 * Hours accrued for one calendar month. Prorated by the days employed in the month and by the contract's weekly
 * hours against a 40-hour week; rounded half-even to 2 decimals; never takes the balance above the cap.
 */
export function monthlyAccrual(a: { month: string; hire: string; termination?: string | null; tiers: Tier[]; waitingMonths: number; weeklyHours: number; balance: Decimal.Value; cap?: Decimal.Value | null }): Decimal {
  const first = `${a.month}-01`; const last = lastDay(a.month);
  if (a.hire > last || (a.termination && a.termination < first)) return new Decimal(0);
  const months = tenureMonths(a.hire, last);
  if (months < a.waitingMonths) return new Decimal(0);
  const start = a.hire > first ? a.hire : first; const end = a.termination && a.termination < last ? a.termination : last;
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;
  let h = rateFor(a.tiers, months).mul(days).div(daysInMonth(a.month)).mul(Math.min(a.weeklyHours, 40)).div(40).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
  if (a.cap !== null && a.cap !== undefined) { const room = new Decimal(a.cap).minus(a.balance); h = Decimal.max(0, Decimal.min(h, room)); }
  return h;
}

/** Working days between two dates (inclusive), Monday–Friday unless `workDays` says otherwise, minus holidays. */
export function workingDays(start: string, end: string, holidays: Set<string>, workDays: number[] = [1, 2, 3, 4, 5]): string[] {
  const out: string[] = [];
  for (let d = start, i = 0; d <= end && i < 400; d = addDays(d, 1), i++) if (workDays.includes(dow(d)) && !holidays.has(d)) out.push(d);
  return out;
}

const nthWeekday = (y: number, m: number, wd: number, n: number) => { const first = dow(ymd(y, m, 1)); return ymd(y, m, 1 + ((wd - first + 7) % 7) + (n - 1) * 7); };
const lastWeekday = (y: number, m: number, wd: number) => { const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); const ld = dow(ymd(y, m, last)); return ymd(y, m, last - ((ld - wd + 7) % 7)); };
/** Gregorian Easter Sunday (anonymous algorithm). */
export function easter(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1; return ymd(y, month, day);
}
/** US federal holidays on their calendar dates (observed-day shifts are not applied), plus Puerto Rico's own for `PR`. Always review against the company calendar. */
export function holidays(year: number, region: 'US' | 'PR'): { date: string; name: string }[] {
  const h = [
    { date: ymd(year, 1, 1), name: "New Year's Day" }, { date: nthWeekday(year, 1, 1, 3), name: 'Martin Luther King Jr. Day' }, { date: nthWeekday(year, 2, 1, 3), name: "Presidents' Day" },
    { date: lastWeekday(year, 5, 1), name: 'Memorial Day' }, { date: ymd(year, 6, 19), name: 'Juneteenth' }, { date: ymd(year, 7, 4), name: 'Independence Day' }, { date: nthWeekday(year, 9, 1, 1), name: 'Labor Day' },
    { date: nthWeekday(year, 10, 1, 2), name: 'Columbus Day' }, { date: ymd(year, 11, 11), name: 'Veterans Day' }, { date: nthWeekday(year, 11, 4, 4), name: 'Thanksgiving' }, { date: ymd(year, 12, 25), name: 'Christmas Day' },
  ];
  if (region === 'PR') h.push({ date: ymd(year, 1, 6), name: 'Three Kings Day' }, { date: ymd(year, 3, 22), name: 'Emancipation Day' }, { date: addDays(easter(year), -2), name: 'Good Friday' }, { date: ymd(year, 7, 25), name: 'Constitution Day' }, { date: ymd(year, 11, 19), name: 'Discovery of Puerto Rico' });
  return h.sort((a, b) => a.date.localeCompare(b.date));
}

/** Monday-based week start of a date. */
export const weekStart = (d: string) => addDays(d, -((dow(d) + 6) % 7));
export const minutesBetween = (a: Date, b: Date, breakMin = 0) => Math.max(0, Math.round((b.getTime() - a.getTime()) / 60_000) - breakMin);

/**
 * Splits worked minutes into regular and overtime per work week (FLSA: over 40 hours a week). Exempt employees have none.
 * `days` are the worked minutes keyed by date; overtime is attributed to the latest days of the week.
 */
export function weeklyOvertime(days: Record<string, number>, exempt: boolean, thresholdMin = 2400): { week: string; worked: number; regular: number; overtime: number }[] {
  const weeks = new Map<string, number>();
  for (const [d, m] of Object.entries(days)) weeks.set(weekStart(d), (weeks.get(weekStart(d)) ?? 0) + m);
  return [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([week, worked]) => { const ot = exempt ? 0 : Math.max(0, worked - thresholdMin); return { week, worked, regular: worked - ot, overtime: ot }; });
}
