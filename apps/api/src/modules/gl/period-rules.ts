export type PeriodStatus = 'future' | 'open' | 'closed' | 'locked';

export interface GeneratedPeriod { number: number; name: string; start: string; end: string; isAdjustment: boolean }

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Twelve calendar-month periods starting on `startYear`-`startMonth`-01, plus an optional adjustment period. */
export function generatePeriods(startYear: number, startMonth: number, adjustmentPeriod: boolean): { start: string; end: string; code: string; periods: GeneratedPeriod[] } {
  const periods: GeneratedPeriod[] = [];
  for (let i = 0; i < 12; i++) {
    const s = new Date(Date.UTC(startYear, startMonth - 1 + i, 1));
    const e = new Date(Date.UTC(startYear, startMonth + i, 0));
    periods.push({ number: i + 1, name: `${MONTHS[s.getUTCMonth()]} ${s.getUTCFullYear()}`, start: iso(s), end: iso(e), isAdjustment: false });
  }
  const last = periods[11]!;
  if (adjustmentPeriod) periods.push({ number: 13, name: `Adjustments ${last.end.slice(0, 4)}`, start: last.end, end: last.end, isAdjustment: true });
  // The fiscal year is named after the calendar year in which it ends.
  return { start: periods[0]!.start, end: last.end, code: `FY${last.end.slice(0, 4)}`, periods };
}

const NEXT: Record<PeriodStatus, PeriodStatus[]> = { future: ['open'], open: ['closed'], closed: ['open', 'locked'], locked: [] };
export type PeriodAction = 'open' | 'close' | 'reopen' | 'lock';
const ACTION_TO: Record<PeriodAction, PeriodStatus> = { open: 'open', close: 'closed', reopen: 'open', lock: 'locked' };

/** Returns the new status, or an error message. `open` is for future periods, `reopen` for closed ones. */
export function transition(from: PeriodStatus, action: PeriodAction): { to: PeriodStatus } | { error: string } {
  const to = ACTION_TO[action];
  if (from === 'locked') return { error: 'The period is locked and can never change' };
  if (action === 'open' && from !== 'future') return { error: `Only a future period can be opened (it is ${from})` };
  if (action === 'reopen' && from !== 'closed') return { error: `Only a closed period can be reopened (it is ${from})` };
  if (!NEXT[from].includes(to)) return { error: `A ${from} period cannot be ${to === 'locked' ? 'locked' : to}` };
  return { to };
}

export function postable(status: PeriodStatus, moduleStatus: 'open' | 'closed' | undefined): string | null {
  if (status === 'future') return 'The period has not been opened yet';
  if (status === 'closed') return 'The period is closed';
  if (status === 'locked') return 'The period is locked';
  if (moduleStatus === 'closed') return 'The period is closed for this module';
  return null;
}
