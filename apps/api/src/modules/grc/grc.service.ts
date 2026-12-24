import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { PERMISSIONS } from '../iam/permissions';
import { DEFAULT_SOD_RULES, erasureBlockedUntil, findViolations, jetFlags, privacyDue, retentionError, RETENTION_MIN, type JeRow, type SodRule, type UserPerms } from './grc-rules';

type Row = Record<string, unknown>;
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);
const mask4 = (v: unknown) => (v ? `***-**-${v as string}` : null);
const DEFAULT_CONTROLS = [
  { code: 'C-AP-01', name: 'Three-way match before payment', process: 'Procure-to-pay', objective: 'Only goods and services received and invoiced correctly are paid.', controlType: 'preventive', frequency: 'continuous', automated: true, owner: 'AP manager' },
  { code: 'C-AP-02', name: 'Payment batch approval workflow', process: 'Procure-to-pay', objective: 'Payments are approved by someone other than the preparer.', controlType: 'preventive', frequency: 'continuous', automated: true, owner: 'Controller' },
  { code: 'C-GL-01', name: 'Journal approval before posting', process: 'Record-to-report', objective: 'Manual journals are reviewed before they hit the ledger.', controlType: 'preventive', frequency: 'continuous', automated: true, owner: 'Controller' },
  { code: 'C-GL-02', name: 'Period-close checklist signed off', process: 'Record-to-report', objective: 'Each period is closed only after the checklist is complete.', controlType: 'detective', frequency: 'monthly', automated: false, owner: 'Controller' },
  { code: 'C-GL-03', name: 'Bank reconciliations reviewed', process: 'Record-to-report', objective: 'Cash agrees with bank statements.', controlType: 'detective', frequency: 'monthly', automated: false, owner: 'Treasury' },
  { code: 'C-GL-04', name: 'Parallel books reconciled to the primary book', process: 'Record-to-report', objective: 'Differences between bases are explained.', controlType: 'detective', frequency: 'quarterly', automated: false, owner: 'Controller' },
  { code: 'C-HR-01', name: 'Payroll approved by an independent approver', process: 'Hire-to-retire', objective: 'Payroll is approved by someone who did not prepare it.', controlType: 'preventive', frequency: 'continuous', automated: true, owner: 'HR director' },
  { code: 'C-IT-01', name: 'Quarterly user access review', process: 'IT general controls', objective: 'Access remains appropriate to each role.', controlType: 'detective', frequency: 'quarterly', automated: false, owner: 'IT security' },
  { code: 'C-IT-02', name: 'Segregation-of-duties monitoring', process: 'IT general controls', objective: 'Conflicting access is detected and mitigated.', controlType: 'detective', frequency: 'monthly', automated: true, owner: 'IT security' },
  { code: 'C-IT-03', name: 'Audit trail retained for 7 years', process: 'IT general controls', objective: 'Changes to financial data are traceable.', controlType: 'preventive', frequency: 'continuous', automated: true, owner: 'IT security' },
] as const;

@Injectable()
export class GrcService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private rec(companyId: string, user: AuthUser, entity: string, id: string, action: string, after: object) { return this.audit.record({ entity, entityId: id, action, after, companyId, actor: who(user) }); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> { const c = await this.pool.connect(); try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); } }

  // ---- segregation of duties ----------------------------------------------------------------------------------------------------
  private async userPerms(companyId: string, extra?: { userId: string; roleId: string }): Promise<UserPerms[]> {
    const rows = await this.q(`SELECT u.id, u.email, u.full_name, array_remove(array_agg(DISTINCT rp.permission), NULL) AS perms FROM iam_users u
        LEFT JOIN iam_user_roles ur ON ur.user_id = u.id AND (ur.company_id IS NULL OR ur.company_id = $1) LEFT JOIN iam_role_permissions rp ON rp.role_id = ur.role_id
        WHERE u.deleted_at IS NULL AND u.status = 'active' GROUP BY u.id, u.email, u.full_name ORDER BY u.email`, [companyId]);
    const add = extra ? new Set((await this.q('SELECT permission FROM iam_role_permissions WHERE role_id = $1', [extra.roleId])).map((r) => r.permission as string)) : null;
    return rows.map((r) => ({ id: r.id as string, email: r.email as string, name: r.full_name as string, perms: new Set([...(r.perms as string[]), ...(extra && extra.userId === r.id ? add! : [])]) }));
  }
  async rules(companyId: string): Promise<SodRule[]> { return (await this.q('SELECT id, code, name, description, severity, perms_a, perms_b, active FROM grc_sod_rules WHERE company_id = $1 ORDER BY code', [companyId])).map((r): SodRule & { active: boolean } => ({ id: r.id as string, code: r.code as string, name: r.name as string, description: (r.description as string | null) ?? undefined, severity: r.severity as 'high', permsA: r.perms_a as string[], permsB: r.perms_b as string[], active: r.active as boolean })); }
  private checkPerms(codes: string[]) { const known = new Set<string>(PERMISSIONS.map((p) => p.code)); const bad = codes.filter((c) => !known.has(c)); if (bad.length) throw new BadRequestException(`Unknown permission: ${bad.join(', ')}`); }
  async seedRules(companyId: string, user: AuthUser) {
    let added = 0; for (const r of DEFAULT_SOD_RULES) added += (await this.pool.query('INSERT INTO grc_sod_rules (id, company_id, code, name, description, severity, perms_a, perms_b) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (company_id, code) DO NOTHING', [uuidv7(), companyId, r.code, r.name, r.description ?? null, r.severity, r.permsA, r.permsB])).rowCount ?? 0;
    await this.rec(companyId, user, 'grc_sod_rule', companyId, 'seed', { added }); return { added, total: DEFAULT_SOD_RULES.length };
  }
  async createRule(companyId: string, user: AuthUser, i: { code: string; name: string; description?: string; severity: string; permsA: string[]; permsB: string[] }) {
    this.checkPerms([...i.permsA, ...i.permsB]); const id = uuidv7();
    try { await this.q('INSERT INTO grc_sod_rules (id, company_id, code, name, description, severity, perms_a, perms_b) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, i.code, i.name, i.description ?? null, i.severity, i.permsA, i.permsB]); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('The rule code already exists'); throw e; }
    await this.rec(companyId, user, 'grc_sod_rule', id, 'create', i); return (await this.rules(companyId)).find((r) => r.id === id)!;
  }
  async exceptions(companyId: string) { return this.q(`SELECT e.id, e.rule_id, r.code AS rule_code, e.user_id, u.email, e.reason, e.expires_on::text AS expires_on FROM grc_sod_exceptions e JOIN grc_sod_rules r ON r.id = e.rule_id JOIN iam_users u ON u.id = e.user_id WHERE e.company_id = $1 ORDER BY r.code, u.email`, [companyId]); }
  async addException(companyId: string, user: AuthUser, i: { ruleId: string; userId: string; reason: string; expiresOn?: string }) {
    if (!(await this.q('SELECT 1 FROM grc_sod_rules WHERE id = $1 AND company_id = $2', [i.ruleId, companyId]))[0]) throw new NotFoundException('Rule not found');
    if (i.userId === user.id) throw new BadRequestException('You cannot approve an exception for yourself'); const id = uuidv7();
    await this.q('INSERT INTO grc_sod_exceptions (id, company_id, rule_id, user_id, reason, approved_by, expires_on) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (rule_id, user_id) DO UPDATE SET reason = $5, approved_by = $6, expires_on = $7', [id, companyId, i.ruleId, i.userId, i.reason, user.id, i.expiresOn ?? null]);
    await this.rec(companyId, user, 'grc_sod_exception', id, 'approve', i); return this.exceptions(companyId);
  }
  async removeException(companyId: string, user: AuthUser, id: string) { const r = await this.q('DELETE FROM grc_sod_exceptions WHERE id = $1 AND company_id = $2 RETURNING id', [id, companyId]); if (!r[0]) throw new NotFoundException('Exception not found'); await this.rec(companyId, user, 'grc_sod_exception', id, 'revoke', {}); return this.exceptions(companyId); }
  async violations(companyId: string) {
    const rules = (await this.rules(companyId)).filter((r) => (r as SodRule & { active?: boolean }).active !== false); const ex = (await this.exceptions(companyId)).map((e) => ({ ruleId: e.rule_id as string, userId: e.user_id as string, reason: e.reason as string, expiresOn: (e.expires_on as string | null) ?? null }));
    const v = findViolations(await this.userPerms(companyId), rules, ex, today());
    return { rules: rules.length, violations: v, summary: { total: v.length, open: v.filter((x) => !x.mitigated).length, mitigated: v.filter((x) => x.mitigated).length, high: v.filter((x) => !x.mitigated && x.severity === 'high').length } };
  }
  /** What would change if a role were assigned: new conflicts only. */
  async simulate(companyId: string, userId: string, roleId: string) {
    if (!(await this.q('SELECT 1 FROM iam_roles WHERE id = $1', [roleId]))[0]) throw new NotFoundException('Role not found');
    const rules = await this.rules(companyId); const before = findViolations((await this.userPerms(companyId)).filter((u) => u.id === userId), rules, [], today()); const after = findViolations((await this.userPerms(companyId, { userId, roleId })).filter((u) => u.id === userId), rules, [], today());
    const had = new Set(before.map((v) => v.ruleCode)); return { newConflicts: after.filter((v) => !had.has(v.ruleCode)), existing: before.length };
  }

  // ---- control matrix ------------------------------------------------------------------------------------------------------------
  async seedControls(companyId: string, user: AuthUser) {
    let added = 0; for (const c of DEFAULT_CONTROLS) added += (await this.pool.query('INSERT INTO grc_controls (id, company_id, code, name, process, objective, control_type, frequency, automated, owner) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (company_id, code) DO NOTHING', [uuidv7(), companyId, c.code, c.name, c.process, c.objective, c.controlType, c.frequency, c.automated, c.owner])).rowCount ?? 0;
    await this.rec(companyId, user, 'grc_control', companyId, 'seed', { added }); return { added, total: DEFAULT_CONTROLS.length };
  }
  async controls(companyId: string): Promise<Row[]> {
    return this.q(`SELECT c.id, c.code, c.name, c.process, c.objective, c.control_type, c.frequency, c.automated, c.owner, c.status, t.tested_on::text AS last_tested, t.result AS last_result, t.deficiency AS last_deficiency,
        (SELECT count(*)::int FROM grc_control_tests x WHERE x.control_id = c.id) AS tests FROM grc_controls c
        LEFT JOIN LATERAL (SELECT tested_on, result, deficiency FROM grc_control_tests x WHERE x.control_id = c.id ORDER BY tested_on DESC, created_at DESC LIMIT 1) t ON true WHERE c.company_id = $1 ORDER BY c.code`, [companyId]);
  }
  async createControl(companyId: string, user: AuthUser, i: { code: string; name: string; process: string; objective?: string; controlType: string; frequency: string; automated?: boolean; owner?: string }) {
    const id = uuidv7(); try { await this.q('INSERT INTO grc_controls (id, company_id, code, name, process, objective, control_type, frequency, automated, owner) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, companyId, i.code, i.name, i.process, i.objective ?? null, i.controlType, i.frequency, i.automated ?? false, i.owner ?? null]); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('The control code already exists'); throw e; }
    await this.rec(companyId, user, 'grc_control', id, 'create', i); return (await this.controls(companyId)).find((c) => c.id === id)!;
  }
  async addTest(companyId: string, user: AuthUser, controlId: string, i: { testedOn: string; result: string; deficiency?: string; notes?: string }) {
    if (!(await this.q('SELECT 1 FROM grc_controls WHERE id = $1 AND company_id = $2', [controlId, companyId]))[0]) throw new NotFoundException('Control not found');
    if ((i.result === 'fail') !== !!i.deficiency) throw new BadRequestException('A failed test needs a deficiency classification, and only a failed test has one');
    const id = uuidv7(); await this.q('INSERT INTO grc_control_tests (id, company_id, control_id, tested_on, tester_id, result, deficiency, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, controlId, i.testedOn, user.id, i.result, i.deficiency ?? null, i.notes ?? null]);
    await this.rec(companyId, user, 'grc_control_test', id, 'record', { controlId, ...i }); return (await this.controls(companyId)).find((c) => c.id === controlId)!;
  }
  controlTests(companyId: string, controlId: string) { return this.q('SELECT id, tested_on::text AS tested_on, result, deficiency, notes, tester_id FROM grc_control_tests WHERE company_id = $1 AND control_id = $2 ORDER BY tested_on DESC, created_at DESC', [companyId, controlId]); }

  // ---- privacy requests ----------------------------------------------------------------------------------------------------------
  private async nextNumber(companyId: string, c: PoolClient) { const n = (await this.q('SELECT count(*)::int + 1 AS n FROM grc_privacy_requests WHERE company_id = $1', [companyId], c))[0]!.n as number; return `PR-${String(n).padStart(4, '0')}`; }
  async requests(companyId: string): Promise<Row[]> { const t = today(); return (await this.q(`SELECT id, number, kind, subject_type, subject_id, subject_name, subject_email, status, received_on::text AS received_on, due_on::text AS due_on, completed_at, resolution FROM grc_privacy_requests WHERE company_id = $1 ORDER BY received_on DESC, number DESC`, [companyId])).map((r): Row => ({ ...r, overdue: (r.status === 'received' || r.status === 'verified') && (r.due_on as string) < t })); }
  async createRequest(companyId: string, user: AuthUser, i: { kind: string; subjectType: string; subjectId?: string; subjectName: string; subjectEmail?: string; receivedOn?: string }) {
    if (i.subjectType !== 'other' && !i.subjectId) throw new BadRequestException('Choose the party or employee the request is about');
    if (i.subjectId) { const ok = i.subjectType === 'party' ? await this.q('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.subjectId, companyId]) : await this.q('SELECT 1 FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.subjectId, companyId]); if (!ok[0]) throw new NotFoundException('Subject not found'); }
    const id = uuidv7(); const received = i.receivedOn ?? today();
    await this.tx(async (c) => { const no = await this.nextNumber(companyId, c); await this.q('INSERT INTO grc_privacy_requests (id, company_id, number, kind, subject_type, subject_id, subject_name, subject_email, received_on, due_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, companyId, no, i.kind, i.subjectType, i.subjectId ?? null, i.subjectName, i.subjectEmail ?? null, received, privacyDue(received), user.id], c); await this.audit.record({ entity: 'grc_privacy_request', entityId: id, action: 'receive', after: { number: no, kind: i.kind, subject: i.subjectName }, companyId, actor: who(user) }, c); });
    return (await this.requests(companyId)).find((r) => r.id === id)!;
  }
  private async request(companyId: string, id: string) { const r = (await this.q('SELECT * FROM grc_privacy_requests WHERE id = $1 AND company_id = $2', [id, companyId]))[0]; if (!r) throw new NotFoundException('Request not found'); return r; }
  async verify(companyId: string, user: AuthUser, id: string) {
    const r = await this.request(companyId, id); if (r.status !== 'received') throw new ConflictException('Only a received request can be verified');
    await this.q(`UPDATE grc_privacy_requests SET status = 'verified', verified_at = now() WHERE id = $1`, [id]); await this.rec(companyId, user, 'grc_privacy_request', id, 'verify', {}); return (await this.requests(companyId)).find((x) => x.id === id)!;
  }
  /** Everything held about the subject (tax IDs and account numbers masked), for access and portability requests. */
  async exportSubject(companyId: string, user: AuthUser, id: string) {
    const r = await this.request(companyId, id); if (r.status === 'received') throw new ConflictException('Verify the requester’s identity first'); if (!r.subject_id) return { request: r.number, subject: { name: r.subject_name, email: r.subject_email }, data: {} };
    let data: Row;
    if (r.subject_type === 'party') {
      const sid = r.subject_id as string; const p = (await this.q(`SELECT code, person_type, legal_name, trade_name, email, phone, website, notes, country, tax_id_type, tax_id_last4, created_at FROM md_parties WHERE id = $1`, [sid]))[0]!;
      data = { profile: { ...p, tax_id_last4: undefined, tax_id: mask4(p.tax_id_last4) }, contacts: await this.q('SELECT name, role, email, phone FROM md_party_contacts WHERE party_id = $1 AND deleted_at IS NULL', [sid]), addresses: await this.q('SELECT type, line1, line2, city, state, postal_code, country FROM md_party_addresses WHERE party_id = $1 AND deleted_at IS NULL', [sid]),
        bankAccounts: (await this.q('SELECT bank_name, holder_name, account_last4 FROM md_party_bank_accounts WHERE party_id = $1 AND deleted_at IS NULL', [sid])).map((b) => ({ bank_name: b.bank_name, holder_name: b.holder_name, account: `****${b.account_last4 as string}` })),
        receivableDocuments: await this.q(`SELECT number, kind, doc_date::text AS doc_date, total::numeric(24,2)::text AS total, currency FROM ar_documents WHERE customer_id = $1 AND status = 'posted' ORDER BY doc_date`, [sid]), payableDocuments: await this.q(`SELECT number, kind, doc_date::text AS doc_date, total::numeric(24,2)::text AS total, currency FROM ap_documents WHERE supplier_id = $1 AND status = 'posted' ORDER BY doc_date`, [sid]) };
    } else {
      const sid = r.subject_id as string; const e = (await this.q(`SELECT employee_number, first_name, middle_name, last_name, work_email, personal_email, phone, birth_date::text AS birth_date, ssn_last4, address_line1, address_line2, city, state, postal_code, country, hire_date::text AS hire_date, termination_date::text AS termination_date, status FROM hcm_employees WHERE id = $1`, [sid]))[0]!;
      data = { profile: { ...e, ssn_last4: undefined, ssn: mask4(e.ssn_last4) }, directDeposit: (await this.q('SELECT account_type, account_last4 FROM hcm_employee_bank WHERE employee_id = $1', [sid])).map((b) => ({ account_type: b.account_type, account: `****${b.account_last4 as string}` })),
        payroll: await this.q(`SELECT r.pay_date::text AS pay_date, l.gross::text AS gross, l.net::text AS net FROM hcm_pay_lines l JOIN hcm_pay_runs r ON r.id = l.run_id WHERE l.employee_id = $1 AND r.status IN ('approved', 'paid') ORDER BY r.pay_date`, [sid]) };
    }
    await this.rec(companyId, user, 'grc_privacy_request', id, 'export', { subjectType: r.subject_type }); return { request: r.number, kind: r.kind, generatedOn: today(), subject: { type: r.subject_type, name: r.subject_name }, data };
  }
  async resolve(companyId: string, user: AuthUser, id: string, status: 'completed' | 'rejected', resolution: string) {
    const r = await this.request(companyId, id); if (r.status === 'completed' || r.status === 'rejected') throw new ConflictException('The request is already closed');
    if (status === 'completed' && r.status !== 'verified') throw new ConflictException('Verify the requester’s identity first');
    if (status === 'completed' && r.kind === 'delete') throw new ConflictException('Use the erase action to complete a deletion request');
    await this.q(`UPDATE grc_privacy_requests SET status = $2, resolution = $3, completed_at = now() WHERE id = $1`, [id, status, resolution]); await this.rec(companyId, user, 'grc_privacy_request', id, status === 'completed' ? 'complete' : 'reject', { resolution }); return (await this.requests(companyId)).find((x) => x.id === id)!;
  }
  /** Deletion: personal data is anonymised in place (ledger rows keep their numbers). Blocked — and the request rejected with the reason — while a legal retention period or an open balance applies. */
  async erase(companyId: string, user: AuthUser, id: string) {
    const r = await this.request(companyId, id); if (r.kind !== 'delete') throw new ConflictException('Not a deletion request'); if (r.status !== 'verified') throw new ConflictException('Verify the requester’s identity first'); if (!r.subject_id) throw new BadRequestException('The request has no linked record to erase');
    const sid = r.subject_id as string; let block: string | null; let reason: string;
    if (r.subject_type === 'party') {
      const last = (await this.q(`SELECT max(d)::text AS d FROM (SELECT max(doc_date) AS d FROM ar_documents WHERE customer_id = $1 AND status = 'posted' UNION ALL SELECT max(doc_date) FROM ap_documents WHERE supplier_id = $1 AND status = 'posted') x`, [sid]))[0]!.d as string | null;
      const open = (await this.q(`SELECT (SELECT count(*) FROM ar_documents WHERE customer_id = $1 AND status = 'posted' AND kind <> 'credit_note' AND total > amount_applied) + (SELECT count(*) FROM ap_documents WHERE supplier_id = $1 AND status = 'posted' AND kind = 'invoice' AND total - withholding_total - amount_applied - amount_paid > 0) AS n`, [sid]))[0]!.n;
      if (Number(open) > 0) throw new ConflictException('The party has open balances; settle them before erasing');
      block = erasureBlockedUntil('party', { lastDocument: last }, today()); reason = 'financial records must be kept for 7 years';
    } else {
      const e = (await this.q('SELECT status, termination_date::text AS t FROM hcm_employees WHERE id = $1', [sid]))[0]; if (!e) throw new NotFoundException('Employee not found');
      block = erasureBlockedUntil('employee', { active: e.status !== 'terminated', terminationDate: e.t as string | null }, today()); reason = 'payroll tax records must be kept for 4 years after termination';
    }
    if (block) { const msg = `Erasure refused: ${reason} (until ${block === '9999-12-31' ? 'the employee is terminated plus 4 years' : block}). Personal data not required by law can be corrected on request.`; await this.q(`UPDATE grc_privacy_requests SET status = 'rejected', resolution = $2, completed_at = now() WHERE id = $1`, [id, msg]); await this.rec(companyId, user, 'grc_privacy_request', id, 'reject', { reason: msg }); return (await this.requests(companyId)).find((x) => x.id === id)!; }
    await this.tx(async (c) => {
      if (r.subject_type === 'party') {
        await c.query(`UPDATE md_parties SET legal_name = 'Deleted subject ' || code, trade_name = NULL, email = NULL, phone = NULL, website = NULL, notes = NULL, tax_id_type = NULL, tax_id_enc = NULL, tax_id_last4 = NULL, tax_id_hash = NULL, status = 'inactive', version = version + 1, updated_at = now() WHERE id = $1`, [sid]);
        await c.query(`UPDATE md_party_contacts SET name = 'Redacted', role = NULL, email = NULL, phone = NULL WHERE party_id = $1`, [sid]);
        await c.query(`UPDATE md_party_addresses SET line1 = 'Redacted', line2 = NULL, city = 'Redacted', postal_code = NULL WHERE party_id = $1`, [sid]);
        await c.query(`UPDATE md_party_bank_accounts SET holder_name = 'Redacted', account_enc = 'redacted', account_last4 = '0000', routing_number = NULL, deleted_at = COALESCE(deleted_at, now()) WHERE party_id = $1`, [sid]);
      } else {
        await c.query(`UPDATE hcm_employees SET first_name = 'Deleted', middle_name = NULL, last_name = 'Subject', preferred_name = NULL, work_email = NULL, personal_email = NULL, phone = NULL, birth_date = NULL, ssn_enc = NULL, ssn_last4 = NULL, ssn_hash = NULL, address_line1 = NULL, address_line2 = NULL, city = NULL, postal_code = NULL, version = version + 1, updated_at = now() WHERE id = $1`, [sid]);
        await c.query(`DELETE FROM hcm_employee_bank WHERE employee_id = $1`, [sid]);
      }
      await c.query(`UPDATE grc_privacy_requests SET status = 'completed', resolution = 'Personal data anonymised; ledger and payroll amounts retained without identifiers.', completed_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: 'grc_privacy_request', entityId: id, action: 'erase', after: { subjectType: r.subject_type }, companyId, actor: who(user) }, c);
    });
    return (await this.requests(companyId)).find((x) => x.id === id)!;
  }
  optOuts(companyId: string) { return this.q(`SELECT number, subject_type, subject_id, subject_name, subject_email, completed_at FROM grc_privacy_requests WHERE company_id = $1 AND kind = 'opt_out' AND status = 'completed' ORDER BY completed_at DESC`, [companyId]); }

  // ---- retention -----------------------------------------------------------------------------------------------------------------
  async policies(companyId: string) {
    const rows = await this.q('SELECT category, retention_days, legal_hold, enabled, updated_at FROM grc_retention_policies WHERE company_id = $1', [companyId]); const m = new Map(rows.map((r) => [r.category as string, r]));
    const last = new Map((await this.q('SELECT DISTINCT ON (category) category, run_at, dry_run, affected FROM grc_retention_runs WHERE company_id = $1 ORDER BY category, run_at DESC', [companyId])).map((r) => [r.category as string, r]));
    return Object.keys(RETENTION_MIN).map((category) => ({ category, minimumDays: RETENTION_MIN[category], configured: m.has(category), retentionDays: (m.get(category)?.retention_days as number | undefined) ?? null, legalHold: (m.get(category)?.legal_hold as boolean | undefined) ?? false, enabled: (m.get(category)?.enabled as boolean | undefined) ?? false, lastRun: last.get(category) ?? null }));
  }
  async setPolicy(companyId: string, user: AuthUser, category: string, i: { retentionDays: number; legalHold?: boolean; enabled?: boolean }) {
    if (!(category in RETENTION_MIN)) throw new NotFoundException('Unknown retention category'); const err = retentionError(category, i.retentionDays); if (err) throw new BadRequestException(err);
    await this.q(`INSERT INTO grc_retention_policies (id, company_id, category, retention_days, legal_hold, enabled) VALUES ($1,$2,$3,$4,COALESCE($5,false),COALESCE($6,true)) ON CONFLICT (company_id, category) DO UPDATE SET retention_days = $4, legal_hold = COALESCE($5, grc_retention_policies.legal_hold), enabled = COALESCE($6, grc_retention_policies.enabled), updated_at = now()`, [uuidv7(), companyId, category, i.retentionDays, i.legalHold ?? null, i.enabled ?? null]);
    await this.rec(companyId, user, 'grc_retention_policy', category, 'set', i); return (await this.policies(companyId)).find((p) => p.category === category)!;
  }
  /** Purges what is past its retention period. A legal hold, a disabled or a missing policy skips the category; dry-run only counts. */
  async runRetention(companyId: string, user: AuthUser, dryRun: boolean) {
    const out: Row[] = [];
    for (const p of await this.policies(companyId)) {
      let affected = 0; let skipped: string | null = null;
      if (!p.configured) skipped = 'no policy'; else if (!p.enabled) skipped = 'policy disabled'; else if (p.legalHold) skipped = 'legal hold';
      else {
        const days = p.retentionDays as number;
        const sql = p.category === 'audit_log' ? ['audit_log', 'occurred_at < now() - make_interval(days => $2)', 'company_id = $1'] : p.category === 'notifications' ? ['platform_notifications', 'read_at IS NOT NULL AND created_at < now() - make_interval(days => $2)', 'company_id = $1'] : ['md_import_jobs', `status <> 'previewed' AND created_at < now() - make_interval(days => $2)`, 'company_id = $1'];
        affected = await this.tx(async (c) => {
          if (dryRun) return (await c.query(`SELECT count(*)::int AS n FROM ${sql[0]} WHERE ${sql[2]} AND ${sql[1]}`, [companyId, days])).rows[0].n as number;
          if (p.category === 'audit_log') await c.query("SET LOCAL xerp.audit_purge = 'on'");
          return (await c.query(`DELETE FROM ${sql[0]} WHERE ${sql[2]} AND ${sql[1]}`, [companyId, days])).rowCount ?? 0;
        });
      }
      await this.q('INSERT INTO grc_retention_runs (id, company_id, category, dry_run, affected, skipped_reason, run_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [uuidv7(), companyId, p.category, dryRun, affected, skipped, user.id]); out.push({ category: p.category, affected, skipped });
    }
    await this.rec(companyId, user, 'grc_retention_policy', companyId, dryRun ? 'dry_run' : 'run', { results: out }); return { dryRun, results: out };
  }

  // ---- external audit ------------------------------------------------------------------------------------------------------------
  /** Journal-entry testing: unusual manual entries an auditor selects samples from. */
  async jet(companyId: string, from: string, to: string, sample = 25) {
    const rows = (await this.q(`SELECT j.id, j.number, j.entry_date::text AS entry_date, j.posted_at::text AS posted_at, j.total_debit::numeric(24,2)::text AS total, j.source, j.created_by, j.posted_by, j.description, ce.email AS created_email, pe.email AS posted_email
        FROM gl_journals j LEFT JOIN iam_users ce ON ce.id = j.created_by LEFT JOIN iam_users pe ON pe.id = j.posted_by WHERE j.company_id = $1 AND j.status = 'posted' AND j.deleted_at IS NULL AND j.entry_date BETWEEN $2::date AND $3::date ORDER BY j.entry_date, j.number`, [companyId, from, to]));
    const flagged = rows.map((r): Row & { flags: string[] } => ({ ...r, flags: jetFlags({ id: r.id as string, number: r.number as string | null, entryDate: r.entry_date as string, postedAt: r.posted_at as string, total: r.total as string, source: r.source as string, createdBy: r.created_by as string | null, postedBy: r.posted_by as string | null, description: r.description as string } satisfies JeRow) }));
    const kinds = ['weekend', 'late_posting', 'round_amount', 'same_preparer_and_poster', 'manual']; const pick = (f: string) => flagged.filter((r) => r.flags.includes(f));
    return { from, to, journals: rows.length, criteria: kinds.map((k) => ({ criterion: k, count: pick(k).length, sample: pick(k).slice(0, sample).map((r) => ({ number: r.number, entryDate: r.entry_date, total: r.total, source: r.source, createdBy: r.created_email, postedBy: r.posted_email, description: r.description })) })) };
  }
  /** The evidence package an external auditor requests for a year (PBC list). */
  async auditPackage(companyId: string, year: number) {
    const from = `${year}-01-01`; const to = `${year}-12-31`; const sod = await this.violations(companyId); const jet = await this.jet(companyId, from, to, 5);
    const users = await this.q(`SELECT count(*)::int AS n, count(*) FILTER (WHERE status = 'active')::int AS active FROM iam_users WHERE deleted_at IS NULL`, []);
    const access = await this.q(`SELECT action, count(*)::int AS n FROM audit_log WHERE company_id = $1 AND occurred_at BETWEEN $2::date AND ($3::date + 1) AND entity IN ('iam_role', 'iam_user', 'role', 'user') GROUP BY action ORDER BY action`, [companyId, from, to]);
    const periodChanges = await this.q(`SELECT action, count(*)::int AS n FROM audit_log WHERE company_id = $1 AND occurred_at BETWEEN $2::date AND ($3::date + 1) AND entity = 'gl_period' AND action IN ('period_reopen', 'period_close', 'period_lock', 'period_open') GROUP BY action ORDER BY action`, [companyId, from, to]);
    const tests = await this.q(`SELECT c.code, c.name, count(t.id)::int AS tests, count(t.id) FILTER (WHERE t.result = 'fail')::int AS failed, max(t.deficiency) AS worst FROM grc_controls c LEFT JOIN grc_control_tests t ON t.control_id = c.id AND t.tested_on BETWEEN $2::date AND $3::date WHERE c.company_id = $1 AND c.status = 'active' GROUP BY c.code, c.name ORDER BY c.code`, [companyId, from, to]);
    const priv = await this.q(`SELECT kind, status, count(*)::int AS n FROM grc_privacy_requests WHERE company_id = $1 AND received_on BETWEEN $2::date AND $3::date GROUP BY kind, status ORDER BY kind, status`, [companyId, from, to]);
    const runs = await this.q(`SELECT category, run_at, dry_run, affected, skipped_reason FROM grc_retention_runs WHERE company_id = $1 AND run_at BETWEEN $2::date AND ($3::date + 1) ORDER BY run_at DESC LIMIT 50`, [companyId, from, to]);
    return { year, generatedOn: today(), userAccess: { users: users[0]!.n, activeUsers: users[0]!.active, accessChanges: access },
      segregationOfDuties: { rules: sod.rules, ...sod.summary, openViolations: sod.violations.filter((v) => !v.mitigated).slice(0, 100).map((v) => ({ rule: v.ruleCode, user: v.email, severity: v.severity })), exceptions: (await this.exceptions(companyId)).length },
      controls: { tested: tests.filter((t) => (t.tests as number) > 0).length, total: tests.length, failedTests: tests.reduce((a, t) => a + (t.failed as number), 0), detail: tests },
      journalEntryTesting: { journals: jet.journals, flagged: jet.criteria.map((c) => ({ criterion: c.criterion, count: c.count })) }, periodChanges, privacy: priv, retentionRuns: runs };
  }
}
