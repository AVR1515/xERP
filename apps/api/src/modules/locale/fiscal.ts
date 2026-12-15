export interface FiscalPeriod {
  period: number; // 1..12
  start: string; // YYYY-MM-DD
  end: string; // YYYY-MM-DD (inclusive)
}

export interface FiscalYear {
  fiscalYear: number;
  start: string;
  end: string;
  periods: FiscalPeriod[];
}

const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-based
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/**
 * Convention: a fiscal year is named after the calendar year in which it ENDS
 * (start month July, FY2027 = 2026-07-01 .. 2027-06-30). With January as start month it equals the calendar year.
 * Periods are the 12 calendar months of the fiscal year.
 */
export function fiscalYear(fiscalYearNumber: number, startMonth: number): FiscalYear {
  const startYear = startMonth === 1 ? fiscalYearNumber : fiscalYearNumber - 1;
  const periods: FiscalPeriod[] = [];
  for (let i = 0; i < 12; i++) {
    const m0 = startMonth - 1 + i;
    const y = startYear + Math.floor(m0 / 12);
    const m = (m0 % 12) + 1;
    periods.push({ period: i + 1, start: iso(y, m, 1), end: iso(y, m, lastDay(y, m)) });
  }
  return { fiscalYear: fiscalYearNumber, start: periods[0]!.start, end: periods[11]!.end, periods };
}

/** Fiscal year and period that contain a calendar date (YYYY-MM-DD). */
export function fiscalPeriodOf(date: string, startMonth: number): { fiscalYear: number; period: number } {
  const [y, m] = date.split('-').map(Number) as [number, number];
  const fiscalYearNumber = startMonth === 1 ? y : m >= startMonth ? y + 1 : y;
  const period = ((m - startMonth + 12) % 12) + 1;
  return { fiscalYear: fiscalYearNumber, period };
}
