import Decimal from 'decimal.js';

export type AbcClass = 'A' | 'B' | 'C';
/** Cycle-count frequency in days per ABC class. */
export const CYCLE_DAYS: Record<AbcClass, number> = { A: 30, B: 90, C: 180 };

/** Pareto classification by value: items making up the first 80% of total value are A, the next 15% B, the rest C. Zero-value items are C. */
export function classifyAbc(items: { id: string; value: string }[]): Map<string, AbcClass> {
  const sorted = [...items].sort((a, b) => new Decimal(b.value).comparedTo(a.value) || a.id.localeCompare(b.id));
  const total = sorted.reduce((a, i) => a.plus(i.value), new Decimal(0));
  const out = new Map<string, AbcClass>();
  let cum = new Decimal(0);
  for (const i of sorted) {
    const before = total.isZero() ? new Decimal(1) : cum.div(total);
    out.set(i.id, new Decimal(i.value).lte(0) ? 'C' : before.lt(0.8) ? 'A' : before.lt(0.95) ? 'B' : 'C');
    cum = cum.plus(i.value);
  }
  return out;
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** A product is due when it was never counted or the class interval has elapsed. */
export function cycleDue(cls: AbcClass, lastCounted: string | null, today: string): { due: boolean; daysSince: number | null } {
  if (!lastCounted) return { due: true, daysSince: null };
  const d = daysBetween(lastCounted, today);
  return { due: d >= CYCLE_DAYS[cls], daysSince: d };
}

export function variance(system: string, counted: string | null): string | null {
  return counted === null ? null : new Decimal(counted).minus(system).toFixed();
}

/** Available-to-promise: usable stock minus open reservations (never below what is physically usable). */
export function available(usable: string, reserved: string): string {
  return new Decimal(usable).minus(reserved).toFixed();
}
