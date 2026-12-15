import { describe, expect, it } from 'vitest';
import { fiscalPeriodOf, fiscalYear } from './fiscal';

describe('fiscal calendar', () => {
  it('calendar-year company: FY = calendar year', () => {
    const fy = fiscalYear(2027, 1);
    expect(fy.start).toBe('2027-01-01');
    expect(fy.end).toBe('2027-12-31');
    expect(fy.periods).toHaveLength(12);
    expect(fiscalPeriodOf('2027-03-15', 1)).toEqual({ fiscalYear: 2027, period: 3 });
  });
  it('July start: FY is named after the year it ends', () => {
    const fy = fiscalYear(2027, 7);
    expect(fy.start).toBe('2026-07-01');
    expect(fy.end).toBe('2027-06-30');
    expect(fy.periods[0]).toEqual({ period: 1, start: '2026-07-01', end: '2026-07-31' });
    expect(fy.periods[7]).toEqual({ period: 8, start: '2027-02-01', end: '2027-02-28' });
    expect(fiscalPeriodOf('2026-07-01', 7)).toEqual({ fiscalYear: 2027, period: 1 });
    expect(fiscalPeriodOf('2027-06-30', 7)).toEqual({ fiscalYear: 2027, period: 12 });
    expect(fiscalPeriodOf('2026-12-15', 7)).toEqual({ fiscalYear: 2027, period: 6 });
  });
  it('handles leap years and every period boundary consistently', () => {
    expect(fiscalYear(2028, 3).periods[11]).toEqual({ period: 12, start: '2028-02-01', end: '2028-02-29' });
    for (const start of [1, 4, 7, 10]) {
      for (const p of fiscalYear(2030, start).periods) {
        expect(fiscalPeriodOf(p.start, start)).toEqual({ fiscalYear: 2030, period: p.period });
        expect(fiscalPeriodOf(p.end, start)).toEqual({ fiscalYear: 2030, period: p.period });
      }
    }
  });
});
