import { describe, expect, it } from 'vitest';
import { en } from './en';
import { es } from './es';
import { formatDate, formatMoney, resolveLocale, translate } from './index';

// index.ts imports the session store, which touches browser storage; provide minimal stand-ins.
describe('catalogues', () => {
  it('Spanish defines exactly the English keys', () => {
    expect(Object.keys(es).sort()).toEqual(Object.keys(en).sort());
  });
  it('no empty strings and placeholders match across languages', () => {
    for (const k of Object.keys(en) as (keyof typeof en)[]) {
      expect(es[k].length, k).toBeGreaterThan(0);
      const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
      expect(ph(es[k]), k).toBe(ph(en[k]));
    }
  });
});

describe('formatting', () => {
  it('interpolates parameters', () => {
    expect(translate('en-US', 'common.accessible', { count: 3 })).toBe('3 accessible');
    expect(translate('es-PR', 'common.accessible', { count: 3 })).toBe('3 con acceso');
  });
  it('resolves locale from preference, then browser', () => {
    expect(resolveLocale('es-US', 'en-US')).toBe('es-US');
    expect(resolveLocale(null, 'es-MX')).toBe('es-PR');
    expect(resolveLocale(null, 'en-GB')).toBe('en-US');
    expect(resolveLocale('fr-FR', 'en-US')).toBe('en-US');
  });
  it('formats money and calendar dates without timezone drift', () => {
    expect(formatMoney('1234.5', 'USD', 'en-US')).toBe('$1,234.50');
    expect(formatDate('2026-12-01', 'en-US')).toBe('Dec 1, 2026');
    const es = formatDate('2026-12-01', 'es-PR');
    expect(es).toContain('2026');
    expect(es).not.toBe(formatDate('2026-12-01', 'en-US'));
    expect(formatDate('2026-01-01', 'en-US')).toBe('Jan 1, 2026'); // no UTC-offset drift into Dec 31
  });
});
