export interface Metrics { onTimePct: number | null; fillPct: number | null; returnPct: number | null; priceVarPct: number | null; ratingAvg: number | null }
export interface Score { score: number | null; grade: 'A' | 'B' | 'C' | 'D' | null; components: Record<string, number | null> }
const WEIGHTS = { delivery: 30, fill: 20, quality: 20, price: 15, rating: 15 } as const;
const clamp = (n: number) => Math.max(0, Math.min(100, n));
const r1 = (n: number) => Math.round(n * 10) / 10;

/** Weighted vendor score (0–100). Components without data are left out and the remaining weights are rescaled. */
export function computeScore(m: Metrics): Score {
  const components: Record<string, number | null> = {
    delivery: m.onTimePct === null ? null : clamp(m.onTimePct),
    fill: m.fillPct === null ? null : clamp(m.fillPct),
    quality: m.returnPct === null ? null : clamp(100 - 5 * m.returnPct),       // 20 % returned → 0
    price: m.priceVarPct === null ? null : clamp(100 - 10 * m.priceVarPct),    // 10 % over order price → 0
    rating: m.ratingAvg === null ? null : clamp(((m.ratingAvg - 1) / 4) * 100),
  };
  let sum = 0; let w = 0;
  for (const [k, v] of Object.entries(components)) if (v !== null) { sum += v * WEIGHTS[k as keyof typeof WEIGHTS]; w += WEIGHTS[k as keyof typeof WEIGHTS]; }
  if (!w) return { score: null, grade: null, components };
  const score = r1(sum / w);
  return { score, grade: score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : 'D', components: Object.fromEntries(Object.entries(components).map(([k, v]) => [k, v === null ? null : r1(v)])) };
}
