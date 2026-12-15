import { useSyncExternalStore } from 'react';

export type ThemeChoice = 'light' | 'dark' | 'system';
const KEY = 'xerp.theme';
const ls = typeof localStorage === 'undefined' ? null : localStorage;
let choice: ThemeChoice = (ls?.getItem(KEY) as ThemeChoice | null) ?? 'system';
const listeners = new Set<() => void>();

export const resolveTheme = (c: ThemeChoice, prefersDark: boolean): 'light' | 'dark' => (c === 'system' ? (prefersDark ? 'dark' : 'light') : c);

export function applyTheme() {
  if (typeof document === 'undefined') return;
  const dark = typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = resolveTheme(choice, dark);
}
export function setTheme(c: ThemeChoice) {
  choice = c;
  ls?.setItem(KEY, c);
  applyTheme();
  listeners.forEach((l) => l());
}
export const useTheme = () => useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => choice);
if (typeof matchMedia !== 'undefined') matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
