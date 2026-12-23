import Decimal from 'decimal.js';
import { z } from 'zod';

export const uuid = z.string().uuid();
const money = z.string().regex(/^\d{1,14}(\.\d{1,2})?$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = (n: number) => z.string().trim().max(n);
const SOURCES = ['web', 'referral', 'event', 'campaign', 'cold', 'other'] as const;
export const campaignIn = z.object({ code: text(30).min(1), name: text(120).min(1), channel: z.enum(['email', 'web', 'event', 'social', 'print', 'referral', 'other']).optional(), budget: money.optional(), startsOn: date.nullable().optional(), endsOn: date.nullable().optional(), status: z.enum(['planned', 'active', 'completed', 'cancelled']).optional() });
export const leadIn = z.object({ name: text(120).min(1), companyName: text(120).nullable().optional(), email: z.string().trim().email().max(160).nullable().optional(), phone: text(40).nullable().optional(), source: z.enum(SOURCES).optional(), campaignId: uuid.nullable().optional(), ownerId: uuid.nullable().optional(), notes: text(1000).nullable().optional() });
export const leadStatusIn = z.object({ status: z.enum(['working', 'qualified', 'disqualified']), reason: text(300).optional() });
export const convertIn = z.object({ opportunityName: text(120).min(1), amount: money, expectedClose: date.nullable().optional(), partyId: uuid.nullable().optional(), forceNew: z.boolean().optional() });
export const oppIn = z.object({ name: text(120).min(1), partyId: uuid, amount: money, expectedClose: date.nullable().optional(), campaignId: uuid.nullable().optional(), ownerId: uuid.nullable().optional(), stageId: uuid.optional() });
export const oppUpdateIn = z.object({ name: text(120).min(1).optional(), amount: money.optional(), expectedClose: date.nullable().optional(), ownerId: uuid.nullable().optional() });
export const stageMoveIn = z.object({ stageId: uuid, lostReason: text(300).optional() });
export const stageUpdateIn = z.object({ name: text(60).min(1).optional(), probability: z.number().min(0).max(100).optional() });
export const activityIn = z.object({ type: z.enum(['call', 'email', 'meeting', 'task', 'note']), subject: text(200).min(1), notes: text(1000).nullable().optional(), dueDate: date.nullable().optional(), leadId: uuid.nullable().optional(), opportunityId: uuid.nullable().optional(), ownerId: uuid.nullable().optional() })
  .refine((a) => !!a.leadId !== !!a.opportunityId, 'Link the activity to a lead or to an opportunity');

export const DEFAULT_STAGES = [
  { code: 'new', name: 'New', probability: 10, kind: 'open' }, { code: 'qualified', name: 'Qualified', probability: 25, kind: 'open' }, { code: 'proposal', name: 'Proposal', probability: 50, kind: 'open' },
  { code: 'negotiation', name: 'Negotiation', probability: 75, kind: 'open' }, { code: 'won', name: 'Closed won', probability: 100, kind: 'won' }, { code: 'lost', name: 'Closed lost', probability: 0, kind: 'lost' },
] as const;

const SOURCE_POINTS: Record<string, number> = { referral: 30, web: 20, event: 15, campaign: 15, other: 10, cold: 5 };
/** Lead score 0–100: where it came from plus how reachable it is. */
export function leadScore(l: { source: string; email?: string | null; phone?: string | null; companyName?: string | null }): number {
  return Math.min(100, (SOURCE_POINTS[l.source] ?? 10) + (l.email ? 25 : 0) + (l.phone ? 15 : 0) + (l.companyName ? 20 : 0));
}
export const leadGrade = (score: number) => (score >= 70 ? 'A' : score >= 45 ? 'B' : 'C');

export interface PipeOpp { stageId: string; amount: string }
/** Pipeline by stage: count, amount and probability-weighted amount (exact decimals). */
export function pipeline(stages: { id: string; probability: string }[], opps: PipeOpp[]) {
  const rows = stages.map((s) => { const o = opps.filter((x) => x.stageId === s.id); const amount = o.reduce((a, x) => a.plus(x.amount), new Decimal(0)); return { stageId: s.id, count: o.length, amount: amount.toFixed(2), weighted: amount.times(s.probability).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2) }; });
  return { rows, count: rows.reduce((a, r) => a + r.count, 0), amount: rows.reduce((a, r) => a.plus(r.amount), new Decimal(0)).toFixed(2), weighted: rows.reduce((a, r) => a.plus(r.weighted), new Decimal(0)).toFixed(2) };
}
export const winRate = (won: number, lost: number) => (won + lost === 0 ? null : new Decimal(won).div(won + lost).times(100).toFixed(1));
/** Campaign return: (won revenue − budget) / budget; null when nothing was budgeted. */
export const campaignRoi = (wonAmount: string, budget: string) => (new Decimal(budget).isZero() ? null : new Decimal(wonAmount).minus(budget).div(budget).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_EVEN).toFixed(1));
export const isOverdue = (dueDate: string | null, done: boolean, today: string) => !done && !!dueDate && dueDate < today;
