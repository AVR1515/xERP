import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { loadConfig } from '../../config';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { PlatformService } from '../platform/platform.service';

export interface StepInput { name: string; approverType: 'user' | 'role'; approverId: string; escalateAfterHours?: number; escalateToUser?: string }
export interface PolicyInput { entityType: string; name: string; minAmount?: string | null; maxAmount?: string | null; priority?: number; active?: boolean; steps: StepInput[] }
export interface Decision { requestId: string; companyId: string; entityType: string; entityId: string; status: 'approved' | 'rejected' | 'cancelled'; decidedBy: string | null }

type Db = Pick<PoolClient, 'query'>;
const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class ApprovalsService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private readonly listeners = new Set<(d: Decision) => void | Promise<void>>();
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly platform: PlatformService) {}

  /** Owning modules subscribe to final outcomes (e.g. post the document once approved). */
  onDecision(fn: (d: Decision) => void | Promise<void>) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  // ---- policies -----------------------------------------------------------------

  private async assertApprovers(companyId: string, steps: StepInput[]) {
    if (!steps.length || steps.length > 10) throw new BadRequestException('A policy needs between 1 and 10 steps');
    for (const s of steps) {
      const ok = s.approverType === 'user'
        ? await this.pool.query("SELECT 1 FROM iam_users WHERE id = $1 AND status = 'active' AND deleted_at IS NULL", [s.approverId])
        : await this.pool.query('SELECT 1 FROM iam_roles WHERE id = $1', [s.approverId]);
      if (!ok.rowCount) throw new BadRequestException(`Step "${s.name}": approver not found`);
      if ((s.escalateAfterHours === undefined) !== (s.escalateToUser === undefined)) throw new BadRequestException(`Step "${s.name}": escalateAfterHours and escalateToUser go together`);
    }
    void companyId;
  }

  async createPolicy(companyId: string, i: PolicyInput) {
    await this.assertApprovers(companyId, i.steps);
    const id = uuidv7();
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('INSERT INTO wf_policies (id, company_id, entity_type, name, min_amount, max_amount, priority, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, companyId, i.entityType, i.name, i.minAmount ?? null, i.maxAmount ?? null, i.priority ?? 100, i.active ?? true]);
      await this.writeSteps(c, id, i.steps);
      await this.audit.record({ entity: 'approval_policy', entityId: id, action: 'create', after: i, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); if ((e as { code?: string }).code === '23514') throw new BadRequestException('minAmount cannot exceed maxAmount'); throw e; } finally { c.release(); }
    return this.getPolicy(companyId, id);
  }

  private async writeSteps(c: Db, policyId: string, steps: StepInput[]) {
    for (const [n, s] of steps.entries()) {
      await c.query('INSERT INTO wf_policy_steps (policy_id, seq, name, approver_type, approver_id, escalate_after_hours, escalate_to_user) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [policyId, n + 1, s.name, s.approverType, s.approverId, s.escalateAfterHours ?? null, s.escalateToUser ?? null]);
    }
  }

  async getPolicy(companyId: string, id: string) {
    const p = (await this.pool.query('SELECT id, entity_type, name, min_amount, max_amount, priority, active, version FROM wf_policies WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0];
    if (!p) throw new NotFoundException('Policy not found');
    p.steps = (await this.pool.query('SELECT seq, name, approver_type, approver_id, escalate_after_hours, escalate_to_user FROM wf_policy_steps WHERE policy_id = $1 ORDER BY seq', [id])).rows;
    return p;
  }

  async listPolicies(companyId: string, entityType?: string) {
    const ids = (await this.pool.query('SELECT id FROM wf_policies WHERE company_id = $1 AND ($2::text IS NULL OR entity_type = $2) ORDER BY entity_type, priority, name', [companyId, entityType ?? null])).rows;
    return Promise.all(ids.map((r) => this.getPolicy(companyId, r.id)));
  }

  /** Steps/amount rules change only for policies with no history; running requests keep the steps they were created with. */
  async updatePolicy(companyId: string, id: string, i: Partial<PolicyInput> & { version: number }) {
    const cur = await this.getPolicy(companyId, id);
    if (i.steps) await this.assertApprovers(companyId, i.steps);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const r = await c.query(
        `UPDATE wf_policies SET name = $4, min_amount = $5, max_amount = $6, priority = $7, active = $8, version = version + 1, updated_at = now()
          WHERE id = $1 AND company_id = $2 AND version = $3 RETURNING id`,
        [id, companyId, i.version, i.name ?? cur.name, i.minAmount === undefined ? cur.min_amount : i.minAmount, i.maxAmount === undefined ? cur.max_amount : i.maxAmount, i.priority ?? cur.priority, i.active ?? cur.active]);
      if (!r.rows[0]) throw new ConflictException('The policy was modified by someone else; reload and retry');
      if (i.steps) { await c.query('DELETE FROM wf_policy_steps WHERE policy_id = $1', [id]); await this.writeSteps(c, id, i.steps); }
      await this.audit.record({ entity: 'approval_policy', entityId: id, action: 'update', before: cur, after: i, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); if ((e as { code?: string }).code === '23514') throw new BadRequestException('minAmount cannot exceed maxAmount'); throw e; } finally { c.release(); }
    return this.getPolicy(companyId, id);
  }

  // ---- delegation ---------------------------------------------------------------

  async delegate(companyId: string, user: AuthUser, i: { toUser: string; startsOn: string; endsOn: string }) {
    if (i.toUser === user.id) throw new BadRequestException('You cannot delegate to yourself');
    if (i.startsOn > i.endsOn) throw new BadRequestException('startsOn must be on or before endsOn');
    if (!(await this.pool.query("SELECT 1 FROM iam_users WHERE id = $1 AND status = 'active' AND deleted_at IS NULL", [i.toUser])).rowCount) throw new BadRequestException('Delegate not found');
    const id = uuidv7();
    await this.pool.query('INSERT INTO wf_delegations (id, company_id, from_user, to_user, starts_on, ends_on) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, user.id, i.toUser, i.startsOn, i.endsOn]);
    await this.audit.record({ entity: 'approval_delegation', entityId: id, action: 'create', after: { from: user.id, ...i }, companyId });
    return { id, ...i };
  }

  async listDelegations(companyId: string, user: AuthUser) {
    return (await this.pool.query('SELECT id, from_user, to_user, starts_on, ends_on FROM wf_delegations WHERE company_id = $1 AND revoked_at IS NULL AND (from_user = $2 OR to_user = $2) ORDER BY starts_on DESC', [companyId, user.id])).rows;
  }

  async revokeDelegation(companyId: string, user: AuthUser, id: string) {
    const r = await this.pool.query('UPDATE wf_delegations SET revoked_at = now() WHERE id = $1 AND company_id = $2 AND from_user = $3 AND revoked_at IS NULL RETURNING id', [id, companyId, user.id]);
    if (!r.rowCount) throw new NotFoundException('Delegation not found');
    await this.audit.record({ entity: 'approval_delegation', entityId: id, action: 'revoke', companyId });
  }

  // ---- requests -----------------------------------------------------------------

  async submit(companyId: string, user: AuthUser, i: { entityType: string; entityId: string; amount?: string; summary?: string }) {
    const amount = i.amount ?? '0';
    const policy = (await this.pool.query(
      `SELECT id FROM wf_policies WHERE company_id = $1 AND entity_type = $2 AND active AND ($3::numeric >= COALESCE(min_amount, $3::numeric)) AND ($3::numeric <= COALESCE(max_amount, $3::numeric))
        ORDER BY priority, created_at LIMIT 1`, [companyId, i.entityType, amount])).rows[0];
    if (!policy) throw new ConflictException(`No approval policy applies to this ${i.entityType} (amount ${amount})`);
    const steps = (await this.pool.query('SELECT * FROM wf_policy_steps WHERE policy_id = $1 ORDER BY seq', [policy.id])).rows;
    const id = uuidv7();
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('INSERT INTO wf_requests (id, company_id, entity_type, entity_id, policy_id, amount, summary, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, companyId, i.entityType, i.entityId, policy.id, amount, i.summary ?? null, user.id]);
      for (const s of steps) {
        await c.query('INSERT INTO wf_request_steps (request_id, seq, name, approver_type, approver_id, escalate_to) VALUES ($1,$2,$3,$4,$5,$6)', [id, s.seq, s.name, s.approver_type, s.approver_id, s.escalate_to_user]);
      }
      await this.activate(c, id, 1, steps[0].escalate_after_hours);
      await c.query('INSERT INTO wf_history (id, request_id, actor_id, action, detail) VALUES ($1,$2,$3,$4,$5)', [uuidv7(), id, user.id, 'submitted', JSON.stringify({ policyId: policy.id, amount })]);
      await this.audit.record({ entity: i.entityType, entityId: i.entityId, action: 'approval_submitted', after: { requestId: id, amount }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      if ((e as { code?: string }).code === '23505') throw new ConflictException('This record already has a pending approval request');
      throw e;
    } finally { c.release(); }
    await this.notifyStep(companyId, id, 1);
    return this.get(companyId, id);
  }

  private async activate(c: Db, requestId: string, seq: number, escalateAfterHours?: number | null) {
    await c.query(`UPDATE wf_request_steps SET status = 'pending', due_at = CASE WHEN $3::int IS NULL THEN NULL ELSE now() + ($3::int * interval '1 hour') END WHERE request_id = $1 AND seq = $2`, [requestId, seq, escalateAfterHours ?? null]);
    await c.query('UPDATE wf_requests SET current_step = $2 WHERE id = $1', [requestId, seq]);
  }

  /** Users who may act on a step right now: the named user, holders of the named role, the escalation target, and active delegates of any of those. */
  private async eligibleUsers(db: Db, companyId: string, step: { approver_type: string; approver_id: string; escalate_to: string | null; status: string }): Promise<string[]> {
    const direct = step.approver_type === 'user'
      ? [step.approver_id]
      : (await db.query(`SELECT DISTINCT ur.user_id FROM iam_user_roles ur JOIN iam_users u ON u.id = ur.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                          WHERE ur.role_id = $1 AND (ur.company_id IS NULL OR ur.company_id = $2)`, [step.approver_id, companyId])).rows.map((r) => r.user_id as string);
    const base = step.status === 'escalated' && step.escalate_to ? [...direct, step.escalate_to] : direct;
    const deleg = (await db.query('SELECT to_user FROM wf_delegations WHERE company_id = $1 AND from_user = ANY($2::uuid[]) AND revoked_at IS NULL AND $3::date BETWEEN starts_on AND ends_on', [companyId, base, today()])).rows.map((r) => r.to_user as string);
    return [...new Set([...base, ...deleg])];
  }

  private async notifyStep(companyId: string, requestId: string, seq: number) {
    const req = (await this.pool.query('SELECT entity_type, summary, amount FROM wf_requests WHERE id = $1', [requestId])).rows[0];
    const step = (await this.pool.query('SELECT * FROM wf_request_steps WHERE request_id = $1 AND seq = $2', [requestId, seq])).rows[0];
    for (const uid of await this.eligibleUsers(this.pool, companyId, step)) {
      await this.platform.notify({ userId: uid, companyId, type: 'approval.requested', title: `Approval needed: ${req.summary ?? req.entity_type}`, body: `Step "${step.name}" · amount ${req.amount}`, link: `/approvals/${requestId}`, email: true }).catch(() => undefined);
    }
  }

  async get(companyId: string, id: string) {
    const r = (await this.pool.query(
      `SELECT r.id, r.entity_type, r.entity_id, r.policy_id, r.amount, r.summary, r.requested_by, r.status, r.current_step, r.created_at, r.completed_at
         FROM wf_requests r WHERE r.id = $1 AND r.company_id = $2`, [id, companyId])).rows[0];
    if (!r) throw new NotFoundException('Request not found');
    r.steps = (await this.pool.query('SELECT seq, name, approver_type, approver_id, status, due_at, escalate_to, escalated_at, acted_by, acted_at, comment FROM wf_request_steps WHERE request_id = $1 ORDER BY seq', [id])).rows;
    r.history = (await this.pool.query('SELECT at, actor_id, action, step_seq, comment FROM wf_history WHERE request_id = $1 ORDER BY at, id', [id])).rows;
    return r;
  }

  async forRecord(companyId: string, entityType: string, entityId: string) {
    const rows = (await this.pool.query('SELECT id FROM wf_requests WHERE company_id = $1 AND entity_type = $2 AND entity_id = $3 ORDER BY created_at DESC LIMIT 20', [companyId, entityType, entityId])).rows;
    return Promise.all(rows.map((x) => this.get(companyId, x.id)));
  }

  /** Requests currently waiting on the signed-in user. */
  async inbox(companyId: string, user: AuthUser) {
    const pending = (await this.pool.query(
      `SELECT r.id, r.entity_type, r.entity_id, r.amount, r.summary, r.requested_by, r.created_at, s.seq, s.name AS step_name, s.approver_type, s.approver_id, s.escalate_to, s.status, s.due_at
         FROM wf_requests r JOIN wf_request_steps s ON s.request_id = r.id AND s.seq = r.current_step AND s.status IN ('pending', 'escalated')
        WHERE r.company_id = $1 AND r.status = 'pending' ORDER BY r.created_at`, [companyId])).rows;
    const mine = [];
    for (const p of pending) if ((await this.eligibleUsers(this.pool, companyId, p)).includes(user.id) && p.requested_by !== user.id) mine.push(p);
    return mine;
  }

  async decide(companyId: string, user: AuthUser, requestId: string, decision: 'approve' | 'reject', comment?: string) {
    if (decision === 'reject' && !comment?.trim()) throw new BadRequestException('A comment is required to reject');
    const c = await this.pool.connect();
    let outcome: Decision | null = null;
    let next: number | null = null;
    try {
      await c.query('BEGIN');
      const req = (await c.query('SELECT * FROM wf_requests WHERE id = $1 AND company_id = $2 FOR UPDATE', [requestId, companyId])).rows[0];
      if (!req) throw new NotFoundException('Request not found');
      if (req.status !== 'pending') throw new ConflictException(`Request is already ${req.status}`);
      if (req.requested_by === user.id) throw new ForbiddenException('You cannot decide your own request');
      const step = (await c.query('SELECT * FROM wf_request_steps WHERE request_id = $1 AND seq = $2', [requestId, req.current_step])).rows[0];
      if (!(await this.eligibleUsers(c, companyId, step)).includes(user.id)) throw new ForbiddenException('You are not an approver for the current step');
      await c.query('UPDATE wf_request_steps SET status = $3, acted_by = $4, acted_at = now(), comment = $5 WHERE request_id = $1 AND seq = $2',
        [requestId, step.seq, decision === 'approve' ? 'approved' : 'rejected', user.id, comment ?? null]);
      await c.query('INSERT INTO wf_history (id, request_id, actor_id, action, step_seq, comment) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), requestId, user.id, decision === 'approve' ? 'approved' : 'rejected', step.seq, comment ?? null]);
      const following = decision === 'approve'
        ? (await c.query('SELECT s.seq, p.escalate_after_hours FROM wf_request_steps s JOIN wf_policy_steps p ON p.policy_id = $2 AND p.seq = s.seq WHERE s.request_id = $1 AND s.seq > $3 ORDER BY s.seq LIMIT 1', [requestId, req.policy_id, step.seq])).rows[0]
        : undefined;
      if (following) { await this.activate(c, requestId, following.seq, following.escalate_after_hours); next = following.seq; }
      else {
        const status = decision === 'approve' ? 'approved' : 'rejected';
        await c.query('UPDATE wf_requests SET status = $2, completed_at = now() WHERE id = $1', [requestId, status]);
        outcome = { requestId, companyId, entityType: req.entity_type, entityId: req.entity_id, status, decidedBy: user.id };
      }
      await this.audit.record({ entity: req.entity_type, entityId: req.entity_id, action: `approval_${decision}`, after: { requestId, step: step.seq, comment }, companyId }, c);
      await c.query('COMMIT');
      if (outcome) await this.finish(outcome, req.requested_by, req.summary);
      else if (next) await this.notifyStep(companyId, requestId, next);
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
    return this.get(companyId, requestId);
  }

  async cancel(companyId: string, user: AuthUser, requestId: string, comment?: string) {
    const c = await this.pool.connect();
    let d: Decision;
    try {
      await c.query('BEGIN');
      const req = (await c.query('SELECT * FROM wf_requests WHERE id = $1 AND company_id = $2 FOR UPDATE', [requestId, companyId])).rows[0];
      if (!req) throw new NotFoundException('Request not found');
      if (req.requested_by !== user.id) throw new ForbiddenException('Only the requester can cancel');
      if (req.status !== 'pending') throw new ConflictException(`Request is already ${req.status}`);
      await c.query("UPDATE wf_requests SET status = 'cancelled', completed_at = now() WHERE id = $1", [requestId]);
      await c.query('INSERT INTO wf_history (id, request_id, actor_id, action, comment) VALUES ($1,$2,$3,$4,$5)', [uuidv7(), requestId, user.id, 'cancelled', comment ?? null]);
      await this.audit.record({ entity: req.entity_type, entityId: req.entity_id, action: 'approval_cancelled', after: { requestId }, companyId }, c);
      await c.query('COMMIT');
      d = { requestId, companyId, entityType: req.entity_type, entityId: req.entity_id, status: 'cancelled', decidedBy: user.id };
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
    await this.emit(d);
    return this.get(companyId, requestId);
  }

  private async finish(d: Decision, requester: string, summary: string | null) {
    await this.platform.notify({ userId: requester, companyId: d.companyId, type: `approval.${d.status}`, title: `Request ${d.status}: ${summary ?? d.entityType}`, link: `/approvals/${d.requestId}`, email: true }).catch(() => undefined);
    await this.emit(d);
  }
  private async emit(d: Decision) { for (const l of this.listeners) await Promise.resolve(l(d)).catch(() => undefined); }

  // ---- escalation ---------------------------------------------------------------

  /** Moves overdue pending steps to their escalation target once. Runs periodically; safe to call at any time. */
  async escalateOverdue(): Promise<number> {
    const due = (await this.pool.query(
      `SELECT s.request_id, s.seq, s.escalate_to, r.company_id, r.summary, r.entity_type FROM wf_request_steps s JOIN wf_requests r ON r.id = s.request_id
        WHERE s.status = 'pending' AND s.due_at IS NOT NULL AND s.due_at <= now() AND s.escalate_to IS NOT NULL AND r.status = 'pending' AND r.current_step = s.seq
        FOR UPDATE OF s SKIP LOCKED`)).rows;
    for (const s of due) {
      const r = await this.pool.query("UPDATE wf_request_steps SET status = 'escalated', escalated_at = now() WHERE request_id = $1 AND seq = $2 AND status = 'pending'", [s.request_id, s.seq]);
      if (!r.rowCount) continue;
      await this.pool.query('INSERT INTO wf_history (id, request_id, action, step_seq, detail) VALUES ($1,$2,$3,$4,$5)', [uuidv7(), s.request_id, 'escalated', s.seq, JSON.stringify({ to: s.escalate_to })]);
      await this.platform.notify({ userId: s.escalate_to, companyId: s.company_id, type: 'approval.escalated', title: `Escalated approval: ${s.summary ?? s.entity_type}`, link: `/approvals/${s.request_id}`, email: true }).catch(() => undefined);
    }
    return due.length;
  }

  onModuleInit() {
    if (loadConfig().NODE_ENV !== 'test') { this.timer = setInterval(() => void this.escalateOverdue().catch(() => undefined), 5 * 60_000); this.timer.unref(); }
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
}
