import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { todayIso } from './hcm-rules';
import { HcmService, type EmployeeInput } from './hcm.service';
import { LeaveService } from './leave.service';
import { canMove, expiryDate, goalScore, scheduleTasks, type Stage } from './talent-rules';

type Row = Record<string, unknown>;
const AUDIT = (companyId: string, user: AuthUser) => ({ companyId, actor: { id: user.id, email: user.email } });

@Injectable()
export class TalentService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly hcm: HcmService, private readonly leave: LeaveService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async exists(table: string, companyId: string, id: string, what: string) {
    const r = (await this.q(`SELECT 1 FROM ${table} WHERE id = $1 AND company_id = $2`, [id, companyId]))[0];
    if (!r) throw new NotFoundException(`${what} not found`);
  }

  // ---- recruiting ---------------------------------------------------------------------------------------------
  requisitions(companyId: string) {
    return this.q(`SELECT r.id, r.number, r.title, r.openings, r.status, r.description, r.version, p.title AS position_title, d.name AS department_name,
      (SELECT count(*)::int FROM hcm_applications a WHERE a.requisition_id = r.id) AS applications, (SELECT count(*)::int FROM hcm_applications a WHERE a.requisition_id = r.id AND a.stage = 'hired') AS hires
      FROM hcm_requisitions r LEFT JOIN hcm_positions p ON p.id = r.position_id LEFT JOIN org_departments d ON d.id = r.department_id WHERE r.company_id = $1 ORDER BY r.created_at DESC LIMIT 300`, [companyId]);
  }
  private async number(companyId: string, c: PoolClient) {
    const date = todayIso();
    try { return await this.numbering.allocate(companyId, 'HCM_REQUISITION', date, c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'HCM_REQUISITION', format: 'REQ-{N:4}', reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'HCM_REQUISITION', date, c);
    }
  }
  async createRequisition(companyId: string, user: AuthUser, i: { title: string; positionId?: string | null; departmentId?: string | null; managerId?: string | null; openings?: number; description?: string | null }) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN'); const id = uuidv7(); const number = await this.number(companyId, c);
      await this.q('INSERT INTO hcm_requisitions (id, company_id, number, title, position_id, department_id, manager_id, openings, description, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, companyId, number, i.title, i.positionId ?? null, i.departmentId ?? null, i.managerId ?? null, i.openings ?? 1, i.description ?? null, user.id], c);
      await this.audit.record({ entity: 'hcm_requisition', entityId: id, action: 'create', after: { number, title: i.title }, ...AUDIT(companyId, user) }, c);
      await c.query('COMMIT'); return (await this.requisitions(companyId)).find((r) => r.id === id);
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }
  async setRequisitionStatus(companyId: string, user: AuthUser, id: string, status: 'open' | 'closed') {
    const r = (await this.q('SELECT status FROM hcm_requisitions WHERE id = $1 AND company_id = $2', [id, companyId]))[0];
    if (!r) throw new NotFoundException('Requisition not found');
    if (status === 'open' && r.status !== 'draft') throw new ConflictException('Only draft requisitions can be opened');
    if (status === 'closed' && !['draft', 'open'].includes(r.status as string)) throw new ConflictException('The requisition is already closed');
    await this.q(`UPDATE hcm_requisitions SET status = $2, ${status === 'open' ? 'opened_at' : 'closed_at'} = now(), version = version + 1 WHERE id = $1`, [id, status]);
    await this.audit.record({ entity: 'hcm_requisition', entityId: id, action: status, after: { status }, ...AUDIT(companyId, user) });
    return (await this.requisitions(companyId)).find((x) => x.id === id);
  }
  applications(companyId: string, requisitionId: string) {
    return this.q(`SELECT a.id, a.stage, a.rating, a.notes, a.version, a.employee_id, c.first_name, c.last_name, c.email, c.phone, c.source, a.created_at FROM hcm_applications a JOIN hcm_candidates c ON c.id = a.candidate_id
      WHERE a.company_id = $1 AND a.requisition_id = $2 ORDER BY a.created_at`, [companyId, requisitionId]);
  }
  async apply(companyId: string, user: AuthUser, requisitionId: string, i: { firstName: string; lastName: string; email?: string | null; phone?: string | null; source?: string | null; notes?: string | null }) {
    const req = (await this.q('SELECT status FROM hcm_requisitions WHERE id = $1 AND company_id = $2', [requisitionId, companyId]))[0];
    if (!req) throw new NotFoundException('Requisition not found');
    if (req.status !== 'open') throw new ConflictException('The requisition is not open');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      let cand = i.email ? (await this.q('SELECT id FROM hcm_candidates WHERE company_id = $1 AND lower(email) = lower($2)', [companyId, i.email], c))[0]?.id as string | undefined : undefined;
      if (!cand) { cand = uuidv7(); await this.q('INSERT INTO hcm_candidates (id, company_id, first_name, last_name, email, phone, source) VALUES ($1,$2,$3,$4,$5,$6,$7)', [cand, companyId, i.firstName, i.lastName, i.email ?? null, i.phone ?? null, i.source ?? null], c); }
      const id = uuidv7();
      try { await this.q('INSERT INTO hcm_applications (id, company_id, requisition_id, candidate_id, notes) VALUES ($1,$2,$3,$4,$5)', [id, companyId, requisitionId, cand, i.notes ?? null], c); }
      catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('The candidate already applied to this requisition'); throw e; }
      await this.q('INSERT INTO hcm_application_events (id, application_id, to_stage, actor) VALUES ($1,$2,$3,$4)', [uuidv7(), id, 'applied', user.id], c);
      await this.audit.record({ entity: 'hcm_application', entityId: id, action: 'create', after: { requisitionId, candidateId: cand }, ...AUDIT(companyId, user) }, c);
      await c.query('COMMIT'); return (await this.applications(companyId, requisitionId)).find((a) => a.id === id);
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }
  private async application(companyId: string, id: string) {
    const a = (await this.q('SELECT a.id, a.stage, a.requisition_id, a.version, a.candidate_id, r.status AS req_status FROM hcm_applications a JOIN hcm_requisitions r ON r.id = a.requisition_id WHERE a.id = $1 AND a.company_id = $2', [id, companyId]))[0];
    if (!a) throw new NotFoundException('Application not found');
    return a;
  }
  async moveApplication(companyId: string, user: AuthUser, id: string, to: Stage, i: { note?: string | null; rating?: number | null; version: number }) {
    const a = await this.application(companyId, id);
    if (a.version !== i.version) throw new ConflictException('The application changed; reload and retry');
    if (to === 'hired') throw new BadRequestException('Use the hire action to convert a candidate into an employee');
    if (!canMove(a.stage as Stage, to)) throw new BadRequestException(`An application in ${a.stage as string} cannot move to ${to}`);
    await this.q('UPDATE hcm_applications SET stage = $2, rating = COALESCE($3, rating), notes = COALESCE($4, notes), version = version + 1 WHERE id = $1', [id, to, i.rating ?? null, i.note ?? null]);
    await this.q('INSERT INTO hcm_application_events (id, application_id, from_stage, to_stage, note, actor) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), id, a.stage, to, i.note ?? null, user.id]);
    await this.audit.record({ entity: 'hcm_application', entityId: id, action: 'move', after: { from: a.stage, to }, ...AUDIT(companyId, user) });
    return (await this.applications(companyId, a.requisition_id as string)).find((x) => x.id === id);
  }
  history(companyId: string, id: string) {
    return this.q('SELECT e.from_stage, e.to_stage, e.note, e.created_at FROM hcm_application_events e JOIN hcm_applications a ON a.id = e.application_id WHERE a.id = $1 AND a.company_id = $2 ORDER BY e.created_at, e.id', [id, companyId]);
  }
  /** Converts an application in the offer stage into an employee, closes the requisition when all openings are filled and optionally starts onboarding. */
  async hire(companyId: string, user: AuthUser, id: string, i: { hireDate: string; contract: EmployeeInput['contract']; managerId?: string | null; templateId?: string | null; version: number }) {
    const a = await this.application(companyId, id);
    if (a.version !== i.version) throw new ConflictException('The application changed; reload and retry');
    if (a.stage !== 'offer') throw new BadRequestException('Only candidates with an offer can be hired');
    const req = (await this.q('SELECT position_id, department_id, manager_id, openings FROM hcm_requisitions WHERE id = $1', [a.requisition_id]))[0]!;
    const cand = (await this.q('SELECT first_name, last_name, email, phone FROM hcm_candidates WHERE id = $1', [a.candidate_id]))[0]!;
    const emp = await this.hcm.create(companyId, user, { firstName: cand.first_name as string, lastName: cand.last_name as string, personalEmail: cand.email as string | null, phone: cand.phone as string | null, hireDate: i.hireDate, positionId: req.position_id as string | null, departmentId: req.department_id as string | null, managerId: i.managerId ?? (req.manager_id as string | null), contract: i.contract }) as unknown as { id: string };
    await this.q(`UPDATE hcm_applications SET stage = 'hired', employee_id = $2, version = version + 1 WHERE id = $1`, [id, emp.id]);
    await this.q('INSERT INTO hcm_application_events (id, application_id, from_stage, to_stage, note, actor) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), id, 'offer', 'hired', null, user.id]);
    const hires = (await this.q(`SELECT count(*)::int AS n FROM hcm_applications WHERE requisition_id = $1 AND stage = 'hired'`, [a.requisition_id]))[0]!.n as number;
    if (hires >= (req.openings as number)) await this.q(`UPDATE hcm_requisitions SET status = 'filled', closed_at = now(), version = version + 1 WHERE id = $1`, [a.requisition_id]);
    await this.audit.record({ entity: 'hcm_application', entityId: id, action: 'hire', after: { employeeId: emp.id }, ...AUDIT(companyId, user) });
    if (i.templateId) await this.startOnboarding(companyId, user, emp.id, i.templateId, i.hireDate);
    return { applicationId: id, employeeId: emp.id, requisitionFilled: hires >= (req.openings as number) };
  }

  // ---- onboarding ---------------------------------------------------------------------------------------------
  templates(companyId: string) { return this.q('SELECT id, name, tasks, status, version FROM hcm_onboarding_templates WHERE company_id = $1 ORDER BY name', [companyId]); }
  async createTemplate(companyId: string, user: AuthUser, i: { name: string; tasks: unknown[] }) {
    const id = uuidv7();
    try { await this.q('INSERT INTO hcm_onboarding_templates (id, company_id, name, tasks) VALUES ($1,$2,$3,$4)', [id, companyId, i.name, JSON.stringify(i.tasks)]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A template with that name already exists'); throw e; }
    await this.audit.record({ entity: 'hcm_onboarding_template', entityId: id, action: 'create', after: { name: i.name }, ...AUDIT(companyId, user) });
    return (await this.templates(companyId)).find((t) => t.id === id);
  }
  async startOnboarding(companyId: string, user: AuthUser, employeeId: string, templateId: string, startDate: string) {
    await this.exists('hcm_employees', companyId, employeeId, 'Employee');
    const t = (await this.q(`SELECT tasks FROM hcm_onboarding_templates WHERE id = $1 AND company_id = $2 AND status = 'active'`, [templateId, companyId]))[0];
    if (!t) throw new NotFoundException('Onboarding template not found');
    if ((await this.q(`SELECT 1 FROM hcm_onboarding_tasks WHERE employee_id = $1 AND status = 'pending' LIMIT 1`, [employeeId]))[0]) throw new ConflictException('The employee already has pending onboarding tasks');
    for (const x of scheduleTasks(t.tasks as never[], startDate)) await this.q('INSERT INTO hcm_onboarding_tasks (id, company_id, employee_id, title, assignee_role, due_date) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), companyId, employeeId, x.title, x.assigneeRole, x.dueDate]);
    await this.audit.record({ entity: 'hcm_onboarding', entityId: employeeId, action: 'start', after: { templateId }, ...AUDIT(companyId, user) });
    return this.tasks(companyId, employeeId);
  }
  tasks(companyId: string, employeeId: string) {
    return this.q(`SELECT id, title, assignee_role, due_date::text AS due_date, status, completed_at, (status = 'pending' AND due_date < current_date) AS overdue FROM hcm_onboarding_tasks WHERE company_id = $1 AND employee_id = $2 ORDER BY due_date, created_at`, [companyId, employeeId]);
  }
  onboardingSummary(companyId: string) {
    return this.q(`SELECT e.id AS employee_id, (e.first_name || ' ' || e.last_name) AS name, count(*)::int AS total, count(*) FILTER (WHERE t.status <> 'pending')::int AS done, count(*) FILTER (WHERE t.status = 'pending' AND t.due_date < current_date)::int AS overdue
      FROM hcm_onboarding_tasks t JOIN hcm_employees e ON e.id = t.employee_id WHERE t.company_id = $1 GROUP BY e.id, e.first_name, e.last_name HAVING count(*) FILTER (WHERE t.status = 'pending') > 0 ORDER BY min(t.due_date)`, [companyId]);
  }
  async completeTask(companyId: string, user: AuthUser, taskId: string, status: 'done' | 'skipped') {
    const t = (await this.q('SELECT id, employee_id, assignee_role, status FROM hcm_onboarding_tasks WHERE id = $1 AND company_id = $2', [taskId, companyId]))[0];
    if (!t) throw new NotFoundException('Task not found');
    if (t.status !== 'pending') throw new ConflictException('The task is already closed');
    const mine = await this.leave.myEmployee(companyId, user.id);
    const own = mine?.id === t.employee_id && t.assignee_role === 'employee';
    if (!own && !user.permissions.has('hcm.onboarding.manage')) throw new ForbiddenException('You can only complete your own tasks');
    if (own && status === 'skipped' && !user.permissions.has('hcm.onboarding.manage')) throw new ForbiddenException('Only HR can skip a task');
    await this.q('UPDATE hcm_onboarding_tasks SET status = $2, completed_by = $3, completed_at = now() WHERE id = $1', [taskId, status, user.id]);
    await this.audit.record({ entity: 'hcm_onboarding_task', entityId: taskId, action: status, after: { employeeId: t.employee_id }, ...AUDIT(companyId, user) });
    return this.tasks(companyId, t.employee_id as string);
  }
  async myTasks(companyId: string, user: AuthUser) {
    const mine = await this.leave.myEmployee(companyId, user.id);
    return mine ? (await this.tasks(companyId, mine.id)).filter((t) => t.assignee_role === 'employee') : [];
  }

  // ---- performance --------------------------------------------------------------------------------------------
  cycles(companyId: string) {
    return this.q(`SELECT c.id, c.name, c.start_date::text AS start_date, c.end_date::text AS end_date, c.status, c.version, (SELECT count(*)::int FROM hcm_reviews r WHERE r.cycle_id = c.id) AS reviews, (SELECT count(*)::int FROM hcm_reviews r WHERE r.cycle_id = c.id AND r.status = 'completed') AS completed
      FROM hcm_review_cycles c WHERE c.company_id = $1 ORDER BY c.start_date DESC`, [companyId]);
  }
  async createCycle(companyId: string, user: AuthUser, i: { name: string; startDate: string; endDate: string }) {
    if (i.endDate < i.startDate) throw new BadRequestException('The end date cannot be before the start date');
    const id = uuidv7();
    try { await this.q('INSERT INTO hcm_review_cycles (id, company_id, name, start_date, end_date) VALUES ($1,$2,$3,$4,$5)', [id, companyId, i.name, i.startDate, i.endDate]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A cycle with that name already exists'); throw e; }
    await this.audit.record({ entity: 'hcm_review_cycle', entityId: id, action: 'create', after: { name: i.name }, ...AUDIT(companyId, user) });
    return (await this.cycles(companyId)).find((c) => c.id === id);
  }
  /** Opens a cycle: one review per active employee hired before the cycle ends; the reviewer is the employee's manager. */
  async openCycle(companyId: string, user: AuthUser, id: string) {
    const c = (await this.q('SELECT status, end_date::text AS end_date FROM hcm_review_cycles WHERE id = $1 AND company_id = $2', [id, companyId]))[0];
    if (!c) throw new NotFoundException('Cycle not found');
    if (c.status !== 'draft') throw new ConflictException('Only draft cycles can be opened');
    return this.finishOpen(companyId, user, id, c.end_date as string);
  }
  private async finishOpen(companyId: string, user: AuthUser, id: string, end: string) {
    const emps = await this.q(`SELECT id, manager_id FROM hcm_employees WHERE company_id = $1 AND deleted_at IS NULL AND status <> 'terminated' AND hire_date <= $2::date`, [companyId, end]);
    for (const e of emps) await this.q('INSERT INTO hcm_reviews (id, company_id, cycle_id, employee_id, reviewer_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (cycle_id, employee_id) DO NOTHING', [uuidv7(), companyId, id, e.id, e.manager_id]);
    await this.q(`UPDATE hcm_review_cycles SET status = 'open', version = version + 1 WHERE id = $1`, [id]);
    await this.audit.record({ entity: 'hcm_review_cycle', entityId: id, action: 'open', after: { reviews: emps.length }, ...AUDIT(companyId, user) });
    return (await this.cycles(companyId)).find((c) => c.id === id);
  }
  async closeCycle(companyId: string, user: AuthUser, id: string) {
    const r = await this.q(`UPDATE hcm_review_cycles SET status = 'closed', version = version + 1 WHERE id = $1 AND company_id = $2 AND status = 'open' RETURNING id`, [id, companyId]);
    if (!r.length) throw new ConflictException('Only open cycles can be closed');
    await this.audit.record({ entity: 'hcm_review_cycle', entityId: id, action: 'close', after: {}, ...AUDIT(companyId, user) });
    return (await this.cycles(companyId)).find((c) => c.id === id);
  }
  async reviews(companyId: string, user: AuthUser, cycleId: string): Promise<Row[]> {
    const mine = await this.leave.myEmployee(companyId, user.id); const all = user.permissions.has('hcm.performance.read');
    const rows = await this.q(`SELECT r.id, r.employee_id, (e.first_name || ' ' || e.last_name) AS employee_name, r.reviewer_id, (m.first_name || ' ' || m.last_name) AS reviewer_name, r.status, r.self_rating, r.self_comments, r.manager_rating, r.manager_comments, r.version,
      (SELECT json_agg(json_build_object('id', g.id, 'title', g.title, 'weight', g.weight, 'progress', g.progress) ORDER BY g.created_at) FROM hcm_goals g WHERE g.cycle_id = r.cycle_id AND g.employee_id = r.employee_id) AS goals
      FROM hcm_reviews r JOIN hcm_employees e ON e.id = r.employee_id LEFT JOIN hcm_employees m ON m.id = r.reviewer_id WHERE r.company_id = $1 AND r.cycle_id = $2 ORDER BY e.last_name, e.first_name`, [companyId, cycleId]);
    return rows.filter((r) => all || r.employee_id === mine?.id || r.reviewer_id === mine?.id).map((r) => ({ ...r, goal_score: goalScore(((r.goals as { weight: number; progress: number }[] | null) ?? [])) }));
  }
  private async review(companyId: string, id: string) {
    const r = (await this.q(`SELECT r.id, r.status, r.employee_id, r.reviewer_id, r.version, r.cycle_id, c.status AS cycle_status FROM hcm_reviews r JOIN hcm_review_cycles c ON c.id = r.cycle_id WHERE r.id = $1 AND r.company_id = $2`, [id, companyId]))[0];
    if (!r) throw new NotFoundException('Review not found');
    if (r.cycle_status !== 'open') throw new ConflictException('The review cycle is not open');
    return r;
  }
  async selfReview(companyId: string, user: AuthUser, id: string, i: { rating: number; comments?: string | null }) {
    const r = await this.review(companyId, id); const mine = await this.leave.myEmployee(companyId, user.id);
    if (mine?.id !== r.employee_id) throw new ForbiddenException('You can only complete your own self-assessment');
    if (r.status !== 'pending') throw new ConflictException('The self-assessment was already submitted');
    await this.q(`UPDATE hcm_reviews SET status = 'self_done', self_rating = $2, self_comments = $3, version = version + 1 WHERE id = $1`, [id, i.rating, i.comments ?? null]);
    await this.audit.record({ entity: 'hcm_review', entityId: id, action: 'self', after: { rating: i.rating }, ...AUDIT(companyId, user) });
    return this.one(companyId, user, r.cycle_id as string, id);
  }
  async managerReview(companyId: string, user: AuthUser, id: string, i: { rating: number; comments?: string | null }) {
    const r = await this.review(companyId, id); const mine = await this.leave.myEmployee(companyId, user.id);
    if (mine?.id === r.employee_id) throw new ForbiddenException('You cannot review yourself');
    if (r.reviewer_id !== mine?.id && !user.permissions.has('hcm.performance.manage')) throw new ForbiddenException('Only the reviewer or HR can complete this review');
    if (r.status !== 'self_done') throw new ConflictException(r.status === 'pending' ? 'The employee has not submitted the self-assessment yet' : 'The review is already completed');
    await this.q(`UPDATE hcm_reviews SET status = 'completed', manager_rating = $2, manager_comments = $3, completed_at = now(), version = version + 1 WHERE id = $1`, [id, i.rating, i.comments ?? null]);
    await this.audit.record({ entity: 'hcm_review', entityId: id, action: 'complete', after: { rating: i.rating }, ...AUDIT(companyId, user) });
    return this.one(companyId, user, r.cycle_id as string, id);
  }
  private async one(companyId: string, user: AuthUser, cycleId: string, id: string) { return (await this.reviews(companyId, user, cycleId)).find((r) => r.id === id); }
  async addGoal(companyId: string, user: AuthUser, i: { cycleId: string; employeeId: string; title: string; weight?: number }) {
    const c = (await this.q('SELECT status FROM hcm_review_cycles WHERE id = $1 AND company_id = $2', [i.cycleId, companyId]))[0];
    if (!c) throw new NotFoundException('Cycle not found');
    if (c.status === 'closed') throw new ConflictException('The cycle is closed');
    await this.exists('hcm_employees', companyId, i.employeeId, 'Employee');
    const mine = await this.leave.myEmployee(companyId, user.id); const mgr = (await this.q('SELECT manager_id FROM hcm_employees WHERE id = $1', [i.employeeId]))[0]!.manager_id;
    if (!user.permissions.has('hcm.performance.manage') && mine?.id !== i.employeeId && mine?.id !== mgr) throw new ForbiddenException('You can only set goals for yourself or your reports');
    const id = uuidv7();
    await this.q('INSERT INTO hcm_goals (id, company_id, cycle_id, employee_id, title, weight) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, i.cycleId, i.employeeId, i.title, i.weight ?? 1]);
    await this.audit.record({ entity: 'hcm_goal', entityId: id, action: 'create', after: { title: i.title }, ...AUDIT(companyId, user) });
    return { id };
  }
  async goalProgress(companyId: string, user: AuthUser, id: string, progress: number) {
    const g = (await this.q(`SELECT g.employee_id, e.manager_id, c.status FROM hcm_goals g JOIN hcm_employees e ON e.id = g.employee_id JOIN hcm_review_cycles c ON c.id = g.cycle_id WHERE g.id = $1 AND g.company_id = $2`, [id, companyId]))[0];
    if (!g) throw new NotFoundException('Goal not found');
    if (g.status === 'closed') throw new ConflictException('The cycle is closed');
    const mine = await this.leave.myEmployee(companyId, user.id);
    if (!user.permissions.has('hcm.performance.manage') && mine?.id !== g.employee_id && mine?.id !== g.manager_id) throw new ForbiddenException('You cannot update this goal');
    await this.q('UPDATE hcm_goals SET progress = $2 WHERE id = $1', [id, progress]);
    return { id, progress };
  }

  // ---- training -----------------------------------------------------------------------------------------------
  courses(companyId: string) { return this.q(`SELECT id, code, name, hours::text AS hours, mandatory, validity_months, status, version FROM hcm_courses WHERE company_id = $1 ORDER BY code`, [companyId]); }
  async createCourse(companyId: string, user: AuthUser, i: { code: string; name: string; hours?: string; mandatory?: boolean; validityMonths?: number | null }) {
    const id = uuidv7();
    try { await this.q('INSERT INTO hcm_courses (id, company_id, code, name, hours, mandatory, validity_months) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, i.code, i.name, i.hours ?? '0', i.mandatory ?? false, i.validityMonths ?? null]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A course with that code already exists'); throw e; }
    await this.audit.record({ entity: 'hcm_course', entityId: id, action: 'create', after: { code: i.code, mandatory: i.mandatory ?? false }, ...AUDIT(companyId, user) });
    return (await this.courses(companyId)).find((c) => c.id === id);
  }
  async recordTraining(companyId: string, user: AuthUser, i: { employeeId: string; courseId: string; completedDate: string; score?: string | null; note?: string | null }) {
    await this.exists('hcm_employees', companyId, i.employeeId, 'Employee');
    const c = (await this.q(`SELECT validity_months, status FROM hcm_courses WHERE id = $1 AND company_id = $2`, [i.courseId, companyId]))[0];
    if (!c || c.status !== 'active') throw new BadRequestException('Unknown or inactive course');
    if (i.completedDate > todayIso()) throw new BadRequestException('The completion date cannot be in the future');
    const id = uuidv7(); const exp = expiryDate(i.completedDate, c.validity_months as number | null);
    await this.q('INSERT INTO hcm_training_records (id, company_id, employee_id, course_id, completed_date, expires_on, score, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, i.employeeId, i.courseId, i.completedDate, exp, i.score ?? null, i.note ?? null, user.id]);
    await this.audit.record({ entity: 'hcm_training_record', entityId: id, action: 'create', after: { employeeId: i.employeeId, courseId: i.courseId }, ...AUDIT(companyId, user) });
    return { id, expiresOn: exp };
  }
  records(companyId: string, employeeId: string) {
    return this.q(`SELECT r.id, c.code, c.name, r.completed_date::text AS completed_date, r.expires_on::text AS expires_on, r.score::text AS score, (r.expires_on < current_date) AS expired FROM hcm_training_records r JOIN hcm_courses c ON c.id = r.course_id WHERE r.company_id = $1 AND r.employee_id = $2 ORDER BY r.completed_date DESC`, [companyId, employeeId]);
  }
  /** Mandatory courses that each active employee lacks (never taken or expired), plus completions that expire within `days`. */
  async compliance(companyId: string, days: number) {
    const missing = await this.q(`SELECT e.id AS employee_id, (e.first_name || ' ' || e.last_name) AS employee_name, c.code, c.name,
      (SELECT max(expires_on)::text FROM hcm_training_records r WHERE r.employee_id = e.id AND r.course_id = c.id) AS last_expiry,
      CASE WHEN EXISTS (SELECT 1 FROM hcm_training_records r WHERE r.employee_id = e.id AND r.course_id = c.id) THEN 'expired' ELSE 'missing' END AS reason
      FROM hcm_employees e CROSS JOIN hcm_courses c WHERE e.company_id = $1 AND c.company_id = $1 AND e.deleted_at IS NULL AND e.status <> 'terminated' AND c.mandatory AND c.status = 'active'
      AND NOT EXISTS (SELECT 1 FROM hcm_training_records r WHERE r.employee_id = e.id AND r.course_id = c.id AND (r.expires_on IS NULL OR r.expires_on >= current_date)) ORDER BY e.last_name, c.code`, [companyId]);
    const expiring = await this.q(`SELECT e.id AS employee_id, (e.first_name || ' ' || e.last_name) AS employee_name, c.code, c.name, r.expires_on::text AS expires_on FROM hcm_training_records r JOIN hcm_employees e ON e.id = r.employee_id JOIN hcm_courses c ON c.id = r.course_id
      WHERE r.company_id = $1 AND e.status <> 'terminated' AND r.expires_on BETWEEN current_date AND current_date + $2::int
      AND NOT EXISTS (SELECT 1 FROM hcm_training_records n WHERE n.employee_id = r.employee_id AND n.course_id = r.course_id AND n.expires_on > r.expires_on) ORDER BY r.expires_on`, [companyId, days]);
    return { missing, expiring };
  }
}
