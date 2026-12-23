import Decimal from 'decimal.js';
import { z } from 'zod';

export const uuid = z.string().uuid();
const money = z.string().regex(/^\d{1,14}(\.\d{1,2})?$/);
const hours = z.string().regex(/^\d{1,5}(\.\d{1,2})?$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = (n: number) => z.string().trim().max(n);
export const resourceIn = z.object({ code: text(30).min(1), name: text(120).min(1), employeeId: uuid.nullable().optional(), costRate: money.optional(), billRate: money.optional(), active: z.boolean().optional() });
export const resourceUpdateIn = z.object({ name: text(120).min(1).optional(), costRate: money.optional(), billRate: money.optional(), active: z.boolean().optional() });
export const projectIn = z.object({ name: text(160).min(1), customerId: uuid.nullable().optional(), managerId: uuid.nullable().optional(), billingType: z.enum(['fixed', 'time_materials', 'non_billable']).optional(), startDate: date.nullable().optional(), endDate: date.nullable().optional(), budgetHours: hours.optional(), budgetCost: money.optional(), contractValue: money.optional(), revenueAccountId: uuid.nullable().optional(), description: text(1000).nullable().optional() });
export const projectUpdateIn = projectIn.partial().extend({ status: z.enum(['planning', 'active', 'on_hold', 'completed', 'cancelled']).optional() });
export const taskIn = z.object({ name: text(160).min(1), parentId: uuid.nullable().optional(), kind: z.enum(['task', 'milestone']).optional(), plannedHours: hours.optional(), resourceId: uuid.nullable().optional(), dueDate: date.nullable().optional(), billingAmount: money.nullable().optional() });
export const taskUpdateIn = z.object({ name: text(160).min(1).optional(), plannedHours: hours.optional(), resourceId: uuid.nullable().optional(), dueDate: date.nullable().optional(), billingAmount: money.nullable().optional(), status: z.enum(['todo', 'in_progress', 'done']).optional(), progress: z.number().int().min(0).max(100).optional() });
export const timeIn = z.object({ projectId: uuid, taskId: uuid, resourceId: uuid, workDate: date, hours: hours.refine((h) => Number(h) > 0 && Number(h) <= 24, 'Hours must be between 0 and 24'), description: text(300).nullable().optional(), billable: z.boolean().optional() });
export const idsIn = z.object({ ids: z.array(uuid).min(1).max(500), reason: text(300).optional() });
export const costIn = z.object({ costDate: date, description: text(200).min(1), amount: money.refine((v) => Number(v) > 0, 'must be greater than zero'), billable: z.boolean().optional() });
export const billTimeIn = z.object({ docDate: date, through: date.optional(), state: text(2).optional() });
export const billMilestoneIn = z.object({ docDate: date, state: text(2).optional() });

/** Next WBS code under a parent: the highest sibling number + 1 (`1`, `1.1`, `1.2.3`). */
export function nextWbs(parent: string | null, siblings: string[]): string {
  const last = siblings.map((w) => Number(w.split('.').pop())).filter((n) => Number.isFinite(n));
  const n = (last.length ? Math.max(...last) : 0) + 1;
  return parent ? `${parent}.${n}` : String(n);
}
export const wbsDepth = (wbs: string) => wbs.split('.').length - 1;

export interface TaskNode { id: string; parentId: string | null; kind: 'task' | 'milestone'; plannedHours: string; progress: number }
/** Roll-up: a task with children is the sum of its leaves (hours) and their hours-weighted progress; milestones carry no hours. */
export function rollup(tasks: TaskNode[]): Map<string, { plannedHours: string; progress: number }> {
  const kids = new Map<string | null, TaskNode[]>(); for (const t of tasks) kids.set(t.parentId, [...(kids.get(t.parentId) ?? []), t]);
  const out = new Map<string, { plannedHours: string; progress: number }>();
  const walk = (t: TaskNode): { h: Decimal; done: Decimal } => {
    const c = kids.get(t.id) ?? [];
    let r: { h: Decimal; done: Decimal };
    if (!c.length) { const h = t.kind === 'milestone' ? new Decimal(0) : new Decimal(t.plannedHours); r = { h, done: h.times(t.progress) }; }
    else r = c.map(walk).reduce((a, b) => ({ h: a.h.plus(b.h), done: a.done.plus(b.done) }), { h: new Decimal(0), done: new Decimal(0) });
    out.set(t.id, { plannedHours: r.h.toFixed(2), progress: r.h.isZero() ? (!c.length ? t.progress : 0) : r.done.div(r.h).toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN).toNumber() });
    return r;
  };
  for (const t of kids.get(null) ?? []) walk(t);
  return out;
}
/** Project completion: hours-weighted progress of all top-level work. */
export function percentComplete(tasks: TaskNode[]): number {
  const r = rollup(tasks); const top = tasks.filter((t) => t.parentId === null && t.kind === 'task');
  const h = top.reduce((a, t) => a.plus(r.get(t.id)!.plannedHours), new Decimal(0)); if (h.isZero()) return 0;
  return top.reduce((a, t) => a.plus(new Decimal(r.get(t.id)!.plannedHours).times(r.get(t.id)!.progress)), new Decimal(0)).div(h).toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN).toNumber();
}
/** Earned-value indicators on cost: EV = budget × % complete; CPI = EV / actual; EAC = budget / CPI. */
export function earnedValue(budgetCost: string, pct: number, actualCost: string) {
  const ev = new Decimal(budgetCost).times(pct).div(100); const ac = new Decimal(actualCost);
  const cpi = ac.isZero() ? null : ev.div(ac);
  return { earned: ev.toFixed(2), variance: ev.minus(ac).toFixed(2), cpi: cpi ? cpi.toFixed(2) : null, estimateAtCompletion: cpi && cpi.gt(0) ? new Decimal(budgetCost).div(cpi).toFixed(2) : null };
}
/** Hours by resource and day must stay within 24. */
export const dayTotalOk = (existing: string[], adding: string) => existing.reduce((a, h) => a.plus(h), new Decimal(adding)).lte(24);

export interface BillEntry { resourceId: string; resource: string; hours: string; billRate: string }
export interface BillCost { description: string; amount: string }
/** Invoice lines for time and materials: one line per resource and rate (hours × rate) plus pass-through costs. */
export function timeInvoiceLines(entries: BillEntry[], costs: BillCost[]) {
  const g = new Map<string, { resource: string; rate: string; hours: Decimal }>();
  for (const e of entries) { const k = `${e.resourceId}|${e.billRate}`; const a = g.get(k) ?? { resource: e.resource, rate: e.billRate, hours: new Decimal(0) }; a.hours = a.hours.plus(e.hours); g.set(k, a); }
  const lines = [...g.values()].sort((a, b) => a.resource.localeCompare(b.resource)).map((x) => ({ description: `${x.resource} — ${x.hours.toFixed(2)} h @ ${x.rate}`, quantity: x.hours.toFixed(2), unitPrice: x.rate, amount: x.hours.times(x.rate).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2) }));
  const mats = costs.map((c) => ({ description: c.description, quantity: '1', unitPrice: c.amount, amount: new Decimal(c.amount).toFixed(2) }));
  const all = [...lines, ...mats]; return { lines: all, total: all.reduce((a, l) => a.plus(l.amount), new Decimal(0)).toFixed(2) };
}
/** A fixed-price project cannot bill more than its contract value across milestones. */
export const withinContract = (contract: string, billedSoFar: string, next: string) => new Decimal(billedSoFar).plus(next).lte(contract);
