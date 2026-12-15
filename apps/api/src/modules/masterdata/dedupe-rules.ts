/** Pure duplicate-detection helpers. */

const SUFFIXES = new Set(['inc', 'incorporated', 'llc', 'llp', 'lp', 'corp', 'corporation', 'co', 'company', 'ltd', 'limited', 'pllc', 'pc', 'sa', 'srl', 'the']);

/** Lower-case, strip accents/punctuation and legal suffixes: "The Acme, Inc." → "acme". */
export function normalizeName(s: string): string {
  const words = s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const kept = words.filter((w) => !SUFFIXES.has(w));
  return (kept.length ? kept : words).join(' ');
}

const bigrams = (s: string) => { const t = ` ${s} `; const m = new Map<string, number>(); for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); } return m; };

/** Sørensen–Dice coefficient over character bigrams, 0..1. */
export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b);
  let inter = 0, na = 0, nb = 0;
  for (const [g, n] of A) { na += n; inter += Math.min(n, B.get(g) ?? 0); }
  for (const n of B.values()) nb += n;
  return (2 * inter) / (na + nb);
}

export interface Candidate { id: string; name: string; email: string | null; taxHash: string | null }
export interface Pair { a: string; b: string; reason: 'tax_id' | 'email' | 'name' | 'similar_name'; score: number }
export interface Group { ids: string[]; reasons: string[]; score: number }

const RANK: Record<Pair['reason'], number> = { tax_id: 4, email: 3, name: 2, similar_name: 1 };

export function findPairs(items: Candidate[], threshold = 0.88): Pair[] {
  const best = new Map<string, Pair>();
  const add = (a: string, b: string, reason: Pair['reason'], score: number) => {
    const [x, y] = a < b ? [a, b] : [b, a]; const k = `${x}|${y}`; const cur = best.get(k);
    if (!cur || RANK[reason] > RANK[cur.reason]) best.set(k, { a: x, b: y, reason, score });
  };
  const bucket = (key: (c: Candidate) => string | null, reason: Pair['reason'], score: number) => {
    const m = new Map<string, string[]>();
    for (const c of items) { const k = key(c); if (k) m.set(k, [...(m.get(k) ?? []), c.id]); }
    for (const ids of m.values()) for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) add(ids[i]!, ids[j]!, reason, score);
  };
  bucket((c) => c.taxHash, 'tax_id', 1);
  bucket((c) => c.email?.trim().toLowerCase() || null, 'email', 0.95);
  const norm = items.map((c) => ({ id: c.id, n: normalizeName(c.name) }));
  bucket((c) => normalizeName(c.name) || null, 'name', 0.92);
  // Fuzzy: compare only within blocks sharing the first 3 characters, so large files stay tractable.
  const blocks = new Map<string, typeof norm>();
  for (const r of norm) if (r.n) { const k = r.n.slice(0, 3); blocks.set(k, [...(blocks.get(k) ?? []), r]); }
  for (const list of blocks.values()) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const s = similarity(list[i]!.n, list[j]!.n);
    if (s >= threshold && list[i]!.n !== list[j]!.n) add(list[i]!.id, list[j]!.id, 'similar_name', Math.round(s * 100) / 100);
  }
  return [...best.values()];
}

/** Connected components of the pair graph. */
export function groupPairs(pairs: Pair[]): Group[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => { let r = x; while ((parent.get(r) ?? r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
  for (const p of pairs) { parent.set(find(p.a), find(p.b)); }
  const out = new Map<string, { ids: Set<string>; reasons: Set<string>; score: number }>();
  for (const p of pairs) {
    const root = find(p.a); const g = out.get(root) ?? { ids: new Set(), reasons: new Set(), score: 0 };
    g.ids.add(p.a); g.ids.add(p.b); g.reasons.add(p.reason); g.score = Math.max(g.score, p.score); out.set(root, g);
  }
  return [...out.values()].map((g) => ({ ids: [...g.ids].sort(), reasons: [...g.reasons], score: g.score })).sort((x, y) => y.score - x.score || x.ids[0]!.localeCompare(y.ids[0]!));
}
