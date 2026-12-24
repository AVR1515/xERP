import { z } from 'zod';

const uuid = z.string().uuid(); const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const perm = z.string().regex(/^[a-z0-9_]+\.[a-z0-9_]+\.[a-z0-9_]+$/);
export const ruleIn = z.object({ code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(120), description: z.string().trim().max(500).optional(), severity: z.enum(['high', 'medium', 'low']), permsA: z.array(perm).min(1).max(20), permsB: z.array(perm).min(1).max(20) });
export const exceptionIn = z.object({ ruleId: uuid, userId: uuid, reason: z.string().trim().min(5).max(500), expiresOn: date.optional() });
export const simulateQ = z.object({ userId: uuid, addRoleId: uuid });
export const controlIn = z.object({ code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(160), process: z.string().trim().min(1).max(60), objective: z.string().trim().max(500).optional(), controlType: z.enum(['preventive', 'detective']), frequency: z.enum(['continuous', 'daily', 'weekly', 'monthly', 'quarterly', 'annual']), automated: z.boolean().optional(), owner: z.string().trim().max(120).optional() });
export const testIn = z.object({ testedOn: date, result: z.enum(['pass', 'fail', 'not_applicable']), deficiency: z.enum(['minor', 'significant', 'material']).optional(), notes: z.string().trim().max(1000).optional() });
export const privacyIn = z.object({ kind: z.enum(['access', 'delete', 'correct', 'opt_out']), subjectType: z.enum(['party', 'employee', 'other']), subjectId: uuid.optional(), subjectName: z.string().trim().min(1).max(160), subjectEmail: z.string().trim().email().optional(), receivedOn: date.optional() });
export const resolveIn = z.object({ resolution: z.string().trim().min(3).max(1000) });
export const policyIn = z.object({ retentionDays: z.number().int().min(1).max(36500), legalHold: z.boolean().optional(), enabled: z.boolean().optional() });
export const runIn = z.object({ dryRun: z.boolean().optional() });
export const periodQ = z.object({ from: date, to: date }).refine((q) => q.from <= q.to, 'from must not be after to');
export const yearQ = z.object({ year: z.coerce.number().int().min(2000).max(2100) });

export interface SodRule { id?: string; code: string; name: string; description?: string; severity: 'high' | 'medium' | 'low'; permsA: string[]; permsB: string[] }
/** Default segregation-of-duties matrix for the modules shipped so far. Codes are validated against the permission catalogue in tests. */
export const DEFAULT_SOD_RULES: SodRule[] = [
  { code: 'AP-01', name: 'Maintain vendors and release payments', severity: 'high', permsA: ['md.parties.manage'], permsB: ['ap.payments.release'], description: 'A user who can create a vendor and pay it can set up fictitious suppliers.' },
  { code: 'AP-02', name: 'Enter and post vendor invoices and release payments', severity: 'high', permsA: ['ap.documents.create', 'ap.documents.post'], permsB: ['ap.payments.release'], description: 'Invoice entry or posting together with payment release.' },
  { code: 'AP-03', name: 'Create and release the same payment batch', severity: 'medium', permsA: ['ap.payments.create'], permsB: ['ap.payments.release'] },
  { code: 'PRC-01', name: 'Override three-way match and release payments', severity: 'high', permsA: ['proc.matching.override'], permsB: ['ap.payments.release'] },
  { code: 'PRC-02', name: 'Purchase orders and goods receipt', severity: 'medium', permsA: ['proc.orders.manage'], permsB: ['proc.receipts.post'] },
  { code: 'GL-01', name: 'Create and post journals', severity: 'medium', permsA: ['gl.journals.create'], permsB: ['gl.journals.post'] },
  { code: 'GL-02', name: 'Reopen periods and post journals', severity: 'high', permsA: ['gl.periods.reopen'], permsB: ['gl.journals.post'] },
  { code: 'BANK-01', name: 'Finalize bank reconciliations and release payments', severity: 'medium', permsA: ['bank.recon.finalize'], permsB: ['ap.payments.release'] },
  { code: 'AR-01', name: 'Cash receipts and invoice voiding', severity: 'medium', permsA: ['ar.receipts.create'], permsB: ['ar.documents.void'] },
  { code: 'HR-01', name: 'Run and approve payroll', severity: 'high', permsA: ['hcm.payroll.manage'], permsB: ['hcm.payroll.approve'] },
  { code: 'HR-02', name: 'Maintain employees and approve payroll', severity: 'high', permsA: ['hcm.employees.manage', 'hcm.compensation.manage'], permsB: ['hcm.payroll.approve'] },
  { code: 'HR-03', name: 'Approve and pay payroll', severity: 'medium', permsA: ['hcm.payroll.approve'], permsB: ['hcm.payroll.pay'] },
  { code: 'IAM-01', name: 'Manage roles and assign them to users', severity: 'high', permsA: ['iam.roles.manage'], permsB: ['iam.users.update'], description: 'Can grant oneself any access.' },
];

export interface UserPerms { id: string; email: string; name: string; perms: Set<string> }
export interface Violation { ruleCode: string; ruleName: string; severity: string; userId: string; email: string; name: string; conflictA: string[]; conflictB: string[]; mitigated: boolean; exceptionReason: string | null }
/** A violation = a user holding at least one permission of each side of a rule. An active, unexpired exception marks it mitigated. */
export function findViolations(users: UserPerms[], rules: SodRule[], exceptions: { ruleId: string; userId: string; reason: string; expiresOn: string | null }[], today: string): Violation[] {
  const out: Violation[] = [];
  for (const u of users) for (const r of rules) {
    const a = r.permsA.filter((p) => u.perms.has(p)); const b = r.permsB.filter((p) => u.perms.has(p)); if (!a.length || !b.length) continue;
    const ex = exceptions.find((e) => e.ruleId === r.id && e.userId === u.id && (!e.expiresOn || e.expiresOn >= today));
    out.push({ ruleCode: r.code, ruleName: r.name, severity: r.severity, userId: u.id, email: u.email, name: u.name, conflictA: a, conflictB: b, mitigated: !!ex, exceptionReason: ex?.reason ?? null });
  }
  const rank: Record<string, number> = { high: 0, medium: 1, low: 2 };
  return out.sort((x, y) => (rank[x.severity] ?? 9) - (rank[y.severity] ?? 9) || x.email.localeCompare(y.email) || x.ruleCode.localeCompare(y.ruleCode));
}

/** Statutory minimums (days) a policy may not go below: audit trail 7 years (SOX / IRS), others operational. */
export const RETENTION_MIN: Record<string, number> = { audit_log: 2555, notifications: 30, import_jobs: 30 };
export const retentionError = (category: string, days: number): string | null => (days < (RETENTION_MIN[category] ?? 1) ? `${category} must be kept at least ${RETENTION_MIN[category]} days` : null);

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
/** CCPA/CPRA: respond within 45 days of receipt. */
export const privacyDue = (received: string) => addDays(received, 45);
/** Earliest date a subject's personal data may be erased: parties 7 years after the last financial document, employees 4 years after termination (payroll tax records). null = no legal hold. */
export function erasureBlockedUntil(kind: 'party' | 'employee', ref: { lastDocument?: string | null; terminationDate?: string | null; active?: boolean }, today: string): string | null {
  if (kind === 'party') { if (!ref.lastDocument) return null; const until = `${Number(ref.lastDocument.slice(0, 4)) + 7}${ref.lastDocument.slice(4)}`; return until > today ? until : null; }
  if (ref.active || !ref.terminationDate) return '9999-12-31'; const until = `${Number(ref.terminationDate.slice(0, 4)) + 4}${ref.terminationDate.slice(4)}`; return until > today ? until : null;
}
export interface JeRow { id: string; number: string | null; entryDate: string; postedAt: string; total: string; source: string; createdBy: string | null; postedBy: string | null; description: string }
/** Journal-entry-testing flags used by external auditors. */
export function jetFlags(j: JeRow, lateDays = 30): string[] {
  const f: string[] = []; const dow = new Date(`${j.entryDate}T00:00:00Z`).getUTCDay(); if (dow === 0 || dow === 6) f.push('weekend');
  const posted = j.postedAt.slice(0, 10); if (Date.parse(posted) - Date.parse(j.entryDate) > lateDays * 86400000) f.push('late_posting');
  const t = Number(j.total); if (t >= 10000 && t % 1000 === 0) f.push('round_amount');
  if (j.createdBy && j.createdBy === j.postedBy) f.push('same_preparer_and_poster'); if (j.source === 'manual') f.push('manual');
  return f;
}
