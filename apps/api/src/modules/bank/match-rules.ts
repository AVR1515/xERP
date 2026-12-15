import Decimal from 'decimal.js';

export interface GlCandidate { id: string; journalId: string; journalNumber: string | null; date: string; description: string; amount: string; source: string }
export interface Scored extends GlCandidate { score: number; reasons: string[] }
const dayDiff = (a: string, b: string) => Math.abs((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 864e5);

/** Candidates for a statement line: same signed amount, close in date; reference/check number in text raises the score. */
export function scoreCandidates(line: { date: string; amount: string; description: string; reference: string | null }, cands: GlCandidate[], windowDays: number): Scored[] {
  const out: Scored[] = [];
  for (const c of cands) {
    if (!new Decimal(c.amount).eq(line.amount)) continue;
    const gap = dayDiff(line.date, c.date); if (gap > windowDays) continue;
    const reasons = ['amount']; let score = 50 - Math.min(gap, windowDays) * (30 / Math.max(windowDays, 1));
    if (gap === 0) reasons.push('same date'); else reasons.push(`${gap} day(s) apart`);
    const ref = (line.reference ?? '').trim();
    if (ref.length >= 3 && `${c.description} ${c.journalNumber ?? ''}`.toLowerCase().includes(ref.toLowerCase())) { score += 40; reasons.push('reference'); }
    out.push({ ...c, score: Math.round(score), reasons });
  }
  return out.sort((a, b) => b.score - a.score || a.date.localeCompare(b.date));
}
/** A match is automatic only when it is unambiguous: a single candidate, or a clear winner by reference. */
export function pickAuto(s: Scored[]): Scored | null {
  if (s.length === 1) return s[0]!;
  const top = s[0]; if (!top || !top.reasons.includes('reference')) return null;
  return s.filter((x) => x.reasons.includes('reference')).length === 1 ? top : null;
}

export interface BankRule { id: string; name: string; priority: number; matchText: string | null; direction: 'any' | 'debit' | 'credit'; amountMin: string | null; amountMax: string | null; accountId: string; memo: string | null }
export function ruleMatches(r: Pick<BankRule, 'matchText' | 'direction' | 'amountMin' | 'amountMax'>, l: { description: string; amount: string }): boolean {
  const a = new Decimal(l.amount);
  if (r.direction === 'credit' && !a.gt(0)) return false;
  if (r.direction === 'debit' && !a.lt(0)) return false;
  if (r.matchText && !l.description.toLowerCase().includes(r.matchText.toLowerCase())) return false;
  if (r.amountMin !== null && a.abs().lt(r.amountMin)) return false;
  if (r.amountMax !== null && a.abs().gt(r.amountMax)) return false;
  return true;
}

export interface Recon { statementClosing: string; glBalance: string; depositsInTransit: string; outstandingChecks: string; unrecorded: string; adjustedBank: string; adjustedBook: string; difference: string }
/** Classic bank reconciliation: adjusted bank balance vs adjusted book balance. */
export function reconcile(statementClosing: string, glBalance: string, unmatchedGl: string[], unmatchedStatement: string[]): Recon {
  const sum = (xs: Decimal[]) => xs.reduce((t, x) => t.plus(x), new Decimal(0));
  const g = unmatchedGl.map((x) => new Decimal(x));
  const dit = sum(g.filter((x) => x.gt(0))), oc = sum(g.filter((x) => x.lt(0))).neg(), unrec = sum(unmatchedStatement.map((x) => new Decimal(x)));
  const bank = new Decimal(statementClosing).plus(dit).minus(oc), book = new Decimal(glBalance).plus(unrec);
  return { statementClosing: new Decimal(statementClosing).toFixed(), glBalance: new Decimal(glBalance).toFixed(), depositsInTransit: dit.toFixed(), outstandingChecks: oc.toFixed(), unrecorded: unrec.toFixed(), adjustedBank: bank.toFixed(), adjustedBook: book.toFixed(), difference: bank.minus(book).toFixed() };
}
