import { useSession } from '../api/session';
import { en, type Key } from './en';
import { es } from './es';

export const LOCALES = [
  { id: 'en-US', label: 'English (US)' },
  { id: 'es-PR', label: 'Español (Puerto Rico)' },
  { id: 'es-US', label: 'Español (EE. UU.)' },
] as const;
export type LocaleId = (typeof LOCALES)[number]['id'];

const catalogs: Record<'en' | 'es', Record<Key, string>> = { en, es };

export function resolveLocale(pref: string | null | undefined, browser: string = typeof navigator === 'undefined' ? 'en-US' : navigator.language): LocaleId {
  if (pref && LOCALES.some((l) => l.id === pref)) return pref as LocaleId;
  return browser.toLowerCase().startsWith('es') ? 'es-PR' : 'en-US';
}

export function translate(locale: LocaleId, key: Key, params?: Record<string, string | number>): string {
  const text = catalogs[locale.startsWith('es') ? 'es' : 'en'][key] ?? en[key];
  return params ? text.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? `{${k}}`)) : text;
}

export function formatMoney(amount: string | number, currency: string, locale: LocaleId): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(Number(amount));
}
export function formatNumber(n: number | string, locale: LocaleId, maximumFractionDigits = 2): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits }).format(Number(n));
}
/** `date` is a calendar date (YYYY-MM-DD) and is formatted without any timezone shift. */
export function formatDate(date: string, locale: LocaleId): string {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
}
export function formatDateTime(iso: string, locale: LocaleId, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(iso));
}

export function useI18n() {
  const { prefs } = useSession();
  const locale = resolveLocale(prefs.locale);
  return {
    locale,
    timezone: prefs.timezone ?? undefined,
    t: (key: Key, params?: Record<string, string | number>) => translate(locale, key, params),
    money: (a: string | number, c: string) => formatMoney(a, c, locale),
    number: (n: number | string, max?: number) => formatNumber(n, locale, max),
    date: (d: string) => formatDate(d, locale),
    dateTime: (iso: string) => formatDateTime(iso, locale, prefs.timezone ?? undefined),
  };
}

export type { Key };
