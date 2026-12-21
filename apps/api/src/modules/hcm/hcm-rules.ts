import { z } from 'zod';

export const uuid = z.string().uuid();
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date (YYYY-MM-DD)').refine((s) => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; }, 'a real calendar date');
export const amount = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'an amount with at most six decimals');
export const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'temporary', 'seasonal', 'intern'] as const;
export const CONTRACT_TYPES = ['indefinite', 'fixed_term', 'seasonal', 'internship'] as const;
export const PAY_FREQUENCIES = ['weekly', 'biweekly', 'semimonthly', 'monthly'] as const;
export const TERMINATION_TYPES = ['voluntary', 'involuntary', 'retirement', 'end_of_contract', 'death'] as const;

export const contractSchema = z.object({
  contractType: z.enum(CONTRACT_TYPES).default('indefinite'), employmentType: z.enum(EMPLOYMENT_TYPES).default('full_time'),
  payType: z.enum(['salary', 'hourly']), baseAmount: amount, currency: z.string().regex(/^[A-Z]{3}$/).default('USD'),
  payFrequency: z.enum(PAY_FREQUENCIES), weeklyHours: z.number().gt(0).max(168).default(40), flsaExempt: z.boolean().default(false),
  startDate: isoDate, endDate: isoDate.nullable().optional(),
}).superRefine((c, ctx) => {
  if (c.endDate && c.endDate < c.startDate) ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'The end date cannot be before the start date' });
  if (c.contractType === 'fixed_term' && !c.endDate) ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'A fixed-term contract needs an end date' });
  if (c.payType === 'hourly' && c.flsaExempt) ctx.addIssue({ code: 'custom', path: ['flsaExempt'], message: 'Hourly employees cannot be overtime-exempt' });
});
export type ContractInput = z.infer<typeof contractSchema>;

/** US SSN / ITIN: nine digits, not an impossible number. Stored formatted NNN-NN-NNNN. */
export function normalizeSsn(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const v = raw.trim(); const d = v.replace(/\D/g, '');
  if (!/^\d{9}$/.test(d) || !/^[\d-]+$/.test(v)) return { ok: false, error: 'SSN must be 9 digits (NNN-NN-NNNN)' };
  if (d.startsWith('000') || d.startsWith('666') || d.slice(3, 5) === '00' || d.slice(5) === '0000') return { ok: false, error: 'SSN is not a valid number' };
  return { ok: true, value: `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` };
}
export const maskSsn = (last4: string | null) => (last4 ? `***-**-${last4}` : null);

/** Would making `managerId` the manager of `employeeId` create a loop? `parentOf` maps employee → manager. */
export function createsCycle(employeeId: string, managerId: string | null, parentOf: Map<string, string | null>): boolean {
  const seen = new Set<string>();
  for (let cur = managerId; cur; cur = parentOf.get(cur) ?? null) {
    if (cur === employeeId) return true;
    if (seen.has(cur)) return true; // already corrupt: refuse to extend it
    seen.add(cur);
  }
  return false;
}

export interface OrgNode { id: string; name: string; title: string | null; department: string | null; status: string; reports: OrgNode[]; headcount: number }
/** Builds the reporting tree (forest) with the total head count under each node. Managers outside the set make their reports roots. */
export function buildOrgTree(rows: { id: string; name: string; title: string | null; department: string | null; status: string; manager_id: string | null }[]): OrgNode[] {
  const nodes = new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, title: r.title, department: r.department, status: r.status, reports: [] as OrgNode[], headcount: 1 }]));
  const roots: OrgNode[] = [];
  for (const r of rows) { const n = nodes.get(r.id)!; const p = r.manager_id ? nodes.get(r.manager_id) : undefined; (p ? p.reports : roots).push(n); }
  const total = (n: OrgNode, depth = 0): number => { if (depth > 200) return 0; n.reports.sort((a, b) => a.name.localeCompare(b.name)); n.headcount = 1 + n.reports.reduce((a, c) => a + total(c, depth + 1), 0); return n.headcount; };
  roots.sort((a, b) => a.name.localeCompare(b.name)); roots.forEach((r) => total(r));
  return roots;
}

export const todayIso = () => new Date().toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const fullName = (e: { first_name: string; middle_name?: string | null; last_name: string; preferred_name?: string | null }) => [e.preferred_name || e.first_name, e.last_name].join(' ');
