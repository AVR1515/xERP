import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { ArService } from '../ar/ar.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { dayTotalOk, earnedValue, nextWbs, percentComplete, rollup, timeInvoiceLines, withinContract, wbsDepth, type TaskNode } from './prj-rules';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);
const PROJECT_COLS = `p.id, p.number, p.name, p.status, p.billing_type, p.customer_id, c.legal_name AS customer, p.manager_id, p.start_date::text AS start_date, p.end_date::text AS end_date, p.budget_hours::text AS budget_hours, p.budget_cost::text AS budget_cost, p.contract_value::text AS contract_value, p.revenue_account_id, p.description`;

@Injectable()
export class PrjService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly ar: ArService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }
  private async number(companyId: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'PRJ_PROJECT', today(), c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'PRJ_PROJECT', format: 'PJ-{N:4}', reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'PRJ_PROJECT', today(), c);
    }
  }
  private async project(companyId: string, id: string, c?: PoolClient) { const p = (await this.q(`SELECT * FROM prj_projects WHERE id = $1 AND company_id = $2`, [id, companyId], c))[0]; if (!p) throw new NotFoundException('Project not found'); return p; }
  private async user(id: string | null | undefined) { if (id && !(await this.q('SELECT 1 FROM iam_users WHERE id = $1', [id]))[0]) throw new BadRequestException('Unknown user'); }

  // ---- resources ---------------------------------------------------------------------------------------------------
  resources(companyId: string) { return this.q(`SELECT id, code, name, employee_id, cost_rate::text AS cost_rate, bill_rate::text AS bill_rate, active FROM prj_resources WHERE company_id = $1 ORDER BY code`, [companyId]); }
  async addResource(companyId: string, user: AuthUser, i: { code: string; name: string; employeeId?: string | null; costRate?: string; billRate?: string; active?: boolean }) {
    if (i.employeeId && !(await this.q('SELECT 1 FROM hcm_employees WHERE id = $1 AND company_id = $2', [i.employeeId, companyId]))[0]) throw new BadRequestException('Unknown employee');
    const id = uuidv7();
    try { await this.q('INSERT INTO prj_resources (id, company_id, code, name, employee_id, cost_rate, bill_rate, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, i.code, i.name, i.employeeId ?? null, i.costRate ?? '0', i.billRate ?? '0', i.active ?? true]); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('Resource code already exists'); throw e; }
    await this.audit.record({ entity: 'prj_resource', entityId: id, action: 'create', after: i, companyId, actor: who(user) });
    return (await this.resources(companyId)).find((r) => r.id === id)!;
  }
  /** Rate changes apply to future time only: entries keep the rates they were logged with. */
  async updateResource(companyId: string, user: AuthUser, id: string, i: { name?: string; costRate?: string; billRate?: string; active?: boolean }) {
    const r = await this.q('UPDATE prj_resources SET name = COALESCE($3, name), cost_rate = COALESCE($4, cost_rate), bill_rate = COALESCE($5, bill_rate), active = COALESCE($6, active) WHERE id = $1 AND company_id = $2 RETURNING id', [id, companyId, i.name ?? null, i.costRate ?? null, i.billRate ?? null, i.active ?? null]);
    if (!r[0]) throw new NotFoundException('Resource not found');
    await this.audit.record({ entity: 'prj_resource', entityId: id, action: 'update', after: i, companyId, actor: who(user) });
    return (await this.resources(companyId)).find((x) => x.id === id)!;
  }

  // ---- projects ------------------------------------------------------------------------------------------------------
  projects(companyId: string, status?: string) { return this.q(`SELECT ${PROJECT_COLS} FROM prj_projects p LEFT JOIN md_parties c ON c.id = p.customer_id WHERE p.company_id = $1 AND ($2::text IS NULL OR p.status = $2) ORDER BY p.number DESC LIMIT 500`, [companyId, status ?? null]); }
  async getProject(companyId: string, id: string) { const p = (await this.q(`SELECT ${PROJECT_COLS} FROM prj_projects p LEFT JOIN md_parties c ON c.id = p.customer_id WHERE p.id = $1 AND p.company_id = $2`, [id, companyId]))[0]; if (!p) throw new NotFoundException('Project not found'); return p; }
  private async checkRefs(companyId: string, i: { customerId?: string | null; managerId?: string | null; revenueAccountId?: string | null }) {
    if (i.customerId && !(await this.q('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND is_customer', [i.customerId, companyId]))[0]) throw new BadRequestException('Unknown customer');
    if (i.revenueAccountId && !(await this.q('SELECT 1 FROM gl_accounts WHERE id = $1 AND company_id = $2', [i.revenueAccountId, companyId]))[0]) throw new BadRequestException('Unknown revenue account');
    await this.user(i.managerId);
  }
  async createProject(companyId: string, user: AuthUser, i: { name: string; customerId?: string | null; managerId?: string | null; billingType?: string; startDate?: string | null; endDate?: string | null; budgetHours?: string; budgetCost?: string; contractValue?: string; revenueAccountId?: string | null; description?: string | null }) {
    await this.checkRefs(companyId, i);
    const bt = i.billingType ?? 'time_materials';
    if (bt !== 'non_billable' && !i.customerId) throw new BadRequestException('A billable project needs a customer');
    if (bt === 'fixed' && D(i.contractValue ?? 0).lte(0)) throw new BadRequestException('A fixed-price project needs a contract value');
    if (i.startDate && i.endDate && i.endDate < i.startDate) throw new BadRequestException('endDate is before startDate');
    const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, c);
      await this.q('INSERT INTO prj_projects (id, company_id, number, name, customer_id, manager_id, billing_type, start_date, end_date, budget_hours, budget_cost, contract_value, revenue_account_id, description, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)', [id, companyId, no, i.name, i.customerId ?? null, i.managerId ?? user.id, bt, i.startDate ?? null, i.endDate ?? null, i.budgetHours ?? '0', i.budgetCost ?? '0', i.contractValue ?? '0', i.revenueAccountId ?? null, i.description ?? null, user.id], c);
      await this.audit.record({ entity: 'prj_project', entityId: id, action: 'create', after: { number: no, billingType: bt }, companyId, actor: who(user) }, c);
    });
    return this.getProject(companyId, id);
  }
  async updateProject(companyId: string, user: AuthUser, id: string, i: Record<string, unknown>) {
    const cur = await this.project(companyId, id);
    await this.checkRefs(companyId, i as { customerId?: string | null });
    if (['completed', 'cancelled'].includes(cur.status as string)) throw new ConflictException('A closed project cannot be changed');
    if (i.billingType && i.billingType !== cur.billing_type && (await this.q('SELECT 1 FROM prj_invoices WHERE project_id = $1 LIMIT 1', [id]))[0]) throw new ConflictException('The billing type cannot change once the project was invoiced');
    if (i.status === 'completed' && (await this.q(`SELECT 1 FROM prj_time_entries WHERE project_id = $1 AND status IN ('draft', 'submitted') LIMIT 1`, [id]))[0]) throw new ConflictException('Approve or reject pending time before completing the project');
    const col: Record<string, string> = { name: 'name', customerId: 'customer_id', managerId: 'manager_id', billingType: 'billing_type', startDate: 'start_date', endDate: 'end_date', budgetHours: 'budget_hours', budgetCost: 'budget_cost', contractValue: 'contract_value', revenueAccountId: 'revenue_account_id', description: 'description', status: 'status' };
    const sets: string[] = []; const vals: unknown[] = [id];
    for (const [k, v] of Object.entries(i)) if (col[k] && v !== undefined) { vals.push(v); sets.push(`${col[k]} = $${vals.length}`); }
    if (sets.length) await this.q(`UPDATE prj_projects SET ${sets.join(', ')} WHERE id = $1`, vals);
    await this.audit.record({ entity: 'prj_project', entityId: id, action: 'update', after: i, companyId, actor: who(user) });
    return this.getProject(companyId, id);
  }

  // ---- WBS ------------------------------------------------------------------------------------------------------------------
  private async nodes(projectId: string, c?: PoolClient): Promise<(TaskNode & Row)[]> {
    return (await this.q('SELECT id, parent_id, kind, planned_hours::text AS planned_hours, progress FROM prj_tasks WHERE project_id = $1', [projectId], c)).map((t) => ({ ...t, id: t.id as string, parentId: t.parent_id as string | null, kind: t.kind as 'task' | 'milestone', plannedHours: t.planned_hours as string, progress: t.progress as number }));
  }
  async tasks(companyId: string, projectId: string): Promise<Row[]> {
    await this.project(companyId, projectId);
    const rows = await this.q(`SELECT t.id, t.parent_id, t.wbs, t.name, t.kind, t.status, t.progress, t.planned_hours::text AS planned_hours, t.resource_id, r.code AS resource, t.due_date::text AS due_date, t.billing_amount::text AS billing_amount, t.billed_invoice_id,
        COALESCE((SELECT sum(e.hours) FROM prj_time_entries e WHERE e.task_id = t.id AND e.status IN ('approved', 'invoiced')), 0)::text AS actual_hours FROM prj_tasks t LEFT JOIN prj_resources r ON r.id = t.resource_id WHERE t.project_id = $1`, [projectId]);
    const roll = rollup(await this.nodes(projectId));
    const key = (w: string) => w.split('.').map((n) => n.padStart(6, '0')).join('.');
    return rows.map((t): Row => ({ ...t, depth: wbsDepth(t.wbs as string), rollupHours: roll.get(t.id as string)?.plannedHours ?? '0.00', rollupProgress: roll.get(t.id as string)?.progress ?? 0 })).sort((a, b) => key(a.wbs as string).localeCompare(key(b.wbs as string)));
  }
  async addTask(companyId: string, user: AuthUser, projectId: string, i: { name: string; parentId?: string | null; kind?: string; plannedHours?: string; resourceId?: string | null; dueDate?: string | null; billingAmount?: string | null }) {
    const p = await this.project(companyId, projectId); if (['completed', 'cancelled'].includes(p.status as string)) throw new ConflictException('The project is closed');
    const kind = i.kind ?? 'task';
    if (kind === 'milestone') { if (!i.billingAmount && p.billing_type === 'fixed') throw new BadRequestException('A milestone of a fixed-price project needs a billing amount'); if (D(i.plannedHours ?? 0).gt(0)) throw new BadRequestException('Milestones carry no hours'); }
    else if (i.billingAmount) throw new BadRequestException('Only milestones can have a billing amount');
    if (i.resourceId && !(await this.q('SELECT 1 FROM prj_resources WHERE id = $1 AND company_id = $2', [i.resourceId, companyId]))[0]) throw new BadRequestException('Unknown resource');
    const id = uuidv7();
    await this.tx(async (c) => {
      let parentWbs: string | null = null;
      if (i.parentId) {
        const par = (await this.q('SELECT wbs, kind, project_id FROM prj_tasks WHERE id = $1 AND company_id = $2 FOR UPDATE', [i.parentId, companyId], c))[0];
        if (!par || par.project_id !== projectId) throw new BadRequestException('Unknown parent task'); if (par.kind === 'milestone') throw new BadRequestException('A milestone cannot have children');
        if ((await this.q('SELECT 1 FROM prj_time_entries WHERE task_id = $1 LIMIT 1', [i.parentId], c))[0]) throw new ConflictException('The parent already has time logged; log time on the new sub-task instead');
        parentWbs = par.wbs as string; await this.q('UPDATE prj_tasks SET planned_hours = 0 WHERE id = $1', [i.parentId], c); // hours now live in the leaves
      }
      const sib = (await this.q('SELECT wbs FROM prj_tasks WHERE project_id = $1 AND parent_id IS NOT DISTINCT FROM $2', [projectId, i.parentId ?? null], c)).map((s) => s.wbs as string);
      await this.q('INSERT INTO prj_tasks (id, company_id, project_id, parent_id, wbs, name, kind, planned_hours, resource_id, due_date, billing_amount) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, companyId, projectId, i.parentId ?? null, nextWbs(parentWbs, sib), i.name, kind, i.plannedHours ?? '0', i.resourceId ?? null, i.dueDate ?? null, i.billingAmount ?? null], c);
      await this.audit.record({ entity: 'prj_task', entityId: id, action: 'create', after: { projectId, name: i.name, kind }, companyId, actor: who(user) }, c);
    });
    return (await this.tasks(companyId, projectId)).find((t) => t.id === id)!;
  }
  async updateTask(companyId: string, user: AuthUser, id: string, i: { name?: string; plannedHours?: string; resourceId?: string | null; dueDate?: string | null; billingAmount?: string | null; status?: string; progress?: number }) {
    const t = (await this.q('SELECT * FROM prj_tasks WHERE id = $1 AND company_id = $2', [id, companyId]))[0]; if (!t) throw new NotFoundException('Task not found');
    const hasKids = !!(await this.q('SELECT 1 FROM prj_tasks WHERE parent_id = $1 LIMIT 1', [id]))[0];
    if (hasKids && (i.plannedHours !== undefined || i.progress !== undefined || i.status !== undefined)) throw new ConflictException('Hours, progress and status of a parent come from its sub-tasks');
    if (t.kind === 'milestone' && i.plannedHours && D(i.plannedHours).gt(0)) throw new BadRequestException('Milestones carry no hours');
    if (i.billingAmount !== undefined && t.kind !== 'milestone') throw new BadRequestException('Only milestones can have a billing amount');
    if (t.billed_invoice_id && (i.billingAmount !== undefined)) throw new ConflictException('The milestone is already invoiced');
    if (i.resourceId && !(await this.q('SELECT 1 FROM prj_resources WHERE id = $1 AND company_id = $2', [i.resourceId, companyId]))[0]) throw new BadRequestException('Unknown resource');
    let progress = i.progress; let status = i.status;
    if (status === 'done') progress = 100; else if (progress === 100 && !status) status = 'done'; else if (progress !== undefined && progress > 0 && progress < 100 && !status) status = 'in_progress';
    await this.q(`UPDATE prj_tasks SET name = COALESCE($2, name), planned_hours = COALESCE($3, planned_hours), resource_id = CASE WHEN $4 THEN $5::uuid ELSE resource_id END, due_date = CASE WHEN $6 THEN $7::date ELSE due_date END,
        billing_amount = CASE WHEN $8 THEN $9::numeric ELSE billing_amount END, status = COALESCE($10, status), progress = COALESCE($11, progress) WHERE id = $1`,
    [id, i.name ?? null, i.plannedHours ?? null, 'resourceId' in i, i.resourceId ?? null, 'dueDate' in i, i.dueDate ?? null, 'billingAmount' in i, i.billingAmount ?? null, status ?? null, progress ?? null]);
    await this.audit.record({ entity: 'prj_task', entityId: id, action: 'update', after: i, companyId, actor: who(user) });
    return (await this.tasks(companyId, t.project_id as string)).find((x) => x.id === id)!;
  }
  async removeTask(companyId: string, user: AuthUser, id: string) {
    const t = (await this.q('SELECT project_id, billed_invoice_id FROM prj_tasks WHERE id = $1 AND company_id = $2', [id, companyId]))[0]; if (!t) throw new NotFoundException('Task not found');
    if ((await this.q('SELECT 1 FROM prj_tasks WHERE parent_id = $1 LIMIT 1', [id]))[0]) throw new ConflictException('Remove the sub-tasks first');
    if ((await this.q('SELECT 1 FROM prj_time_entries WHERE task_id = $1 LIMIT 1', [id]))[0] || t.billed_invoice_id) throw new ConflictException('The task has time or billing history');
    await this.q('DELETE FROM prj_tasks WHERE id = $1', [id]);
    await this.audit.record({ entity: 'prj_task', entityId: id, action: 'delete', after: {}, companyId, actor: who(user) });
    return { deleted: true };
  }

  // ---- time -------------------------------------------------------------------------------------------------------------------
  time(companyId: string, f: { projectId?: string; resourceId?: string; status?: string; from?: string; to?: string }) {
    return this.q(`SELECT e.id, e.project_id, pr.number AS project, e.task_id, t.wbs, t.name AS task, e.resource_id, r.code AS resource, e.work_date::text AS work_date, e.hours::text AS hours, e.description, e.billable, e.cost_rate::text AS cost_rate, e.bill_rate::text AS bill_rate, e.status, e.reject_reason
      FROM prj_time_entries e JOIN prj_projects pr ON pr.id = e.project_id JOIN prj_tasks t ON t.id = e.task_id JOIN prj_resources r ON r.id = e.resource_id
      WHERE e.company_id = $1 AND ($2::uuid IS NULL OR e.project_id = $2) AND ($3::uuid IS NULL OR e.resource_id = $3) AND ($4::text IS NULL OR e.status = $4) AND ($5::date IS NULL OR e.work_date >= $5) AND ($6::date IS NULL OR e.work_date <= $6) ORDER BY e.work_date DESC, e.created_at DESC LIMIT 1000`,
    [companyId, f.projectId ?? null, f.resourceId ?? null, f.status ?? null, f.from ?? null, f.to ?? null]);
  }
  async logTime(companyId: string, user: AuthUser, i: { projectId: string; taskId: string; resourceId: string; workDate: string; hours: string; description?: string | null; billable?: boolean }) {
    const p = await this.project(companyId, i.projectId); if (p.status !== 'active') throw new ConflictException('Time can only be logged on an active project');
    const t = (await this.q('SELECT kind, project_id FROM prj_tasks WHERE id = $1 AND company_id = $2', [i.taskId, companyId]))[0]; if (!t || t.project_id !== i.projectId) throw new BadRequestException('Unknown task');
    if (t.kind === 'milestone') throw new BadRequestException('Time cannot be logged on a milestone');
    if ((await this.q('SELECT 1 FROM prj_tasks WHERE parent_id = $1 LIMIT 1', [i.taskId]))[0]) throw new BadRequestException('Log time on a leaf task, not on a parent');
    const r = (await this.q('SELECT cost_rate::text AS cost_rate, bill_rate::text AS bill_rate, active FROM prj_resources WHERE id = $1 AND company_id = $2', [i.resourceId, companyId]))[0]; if (!r) throw new BadRequestException('Unknown resource'); if (!r.active) throw new ConflictException('The resource is inactive');
    const day = (await this.q(`SELECT hours::text AS h FROM prj_time_entries WHERE resource_id = $1 AND work_date = $2 AND status <> 'rejected'`, [i.resourceId, i.workDate])).map((x) => x.h as string);
    if (!dayTotalOk(day, i.hours)) throw new ConflictException('A resource cannot log more than 24 hours in a day');
    const id = uuidv7(); const billable = (i.billable ?? true) && p.billing_type === 'time_materials';
    await this.q('INSERT INTO prj_time_entries (id, company_id, project_id, task_id, resource_id, work_date, hours, description, billable, cost_rate, bill_rate, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [id, companyId, i.projectId, i.taskId, i.resourceId, i.workDate, i.hours, i.description ?? null, billable, r.cost_rate, r.bill_rate, user.id]);
    await this.audit.record({ entity: 'prj_time', entityId: id, action: 'create', after: i, companyId, actor: who(user) });
    return (await this.time(companyId, { projectId: i.projectId })).find((e) => e.id === id)!;
  }
  private async transition(companyId: string, user: AuthUser, ids: string[], from: string[], to: string, extra: { reason?: string } = {}) {
    await this.tx(async (c) => {
      const rows = await this.q('SELECT id, status FROM prj_time_entries WHERE company_id = $1 AND id = ANY($2) FOR UPDATE', [companyId, ids], c);
      if (rows.length !== new Set(ids).size) throw new NotFoundException('Some time entries were not found');
      const bad = rows.filter((r) => !from.includes(r.status as string)); if (bad.length) throw new ConflictException(`${bad.length} entr${bad.length > 1 ? 'ies are' : 'y is'} not ${from.join(' or ')}`);
      await this.q(`UPDATE prj_time_entries SET status = $2, reject_reason = $3, approved_by = CASE WHEN $2 = 'approved' THEN $4::uuid ELSE approved_by END, approved_at = CASE WHEN $2 = 'approved' THEN now() ELSE approved_at END WHERE id = ANY($1)`, [ids, to, to === 'rejected' ? extra.reason ?? null : null, user.id], c);
      await this.audit.record({ entity: 'prj_time', entityId: ids[0]!, action: to, after: { count: ids.length, ...extra }, companyId, actor: who(user) }, c);
    });
    return { updated: ids.length, status: to };
  }
  submit(companyId: string, user: AuthUser, ids: string[]) { return this.transition(companyId, user, ids, ['draft', 'rejected'], 'submitted'); }
  approve(companyId: string, user: AuthUser, ids: string[]) { return this.transition(companyId, user, ids, ['submitted'], 'approved'); }
  reject(companyId: string, user: AuthUser, ids: string[], reason?: string) { if (!reason) throw new BadRequestException('Give a reason to reject time'); return this.transition(companyId, user, ids, ['submitted'], 'rejected', { reason }); }
  async removeTime(companyId: string, user: AuthUser, id: string) {
    const r = await this.q(`DELETE FROM prj_time_entries WHERE id = $1 AND company_id = $2 AND status IN ('draft', 'rejected') RETURNING id`, [id, companyId]);
    if (!r[0]) throw new ConflictException('Only draft or rejected time can be deleted');
    await this.audit.record({ entity: 'prj_time', entityId: id, action: 'delete', after: {}, companyId, actor: who(user) }); return { deleted: true };
  }

  // ---- costs ---------------------------------------------------------------------------------------------------------------------
  costs(companyId: string, projectId: string) { return this.q('SELECT id, cost_date::text AS cost_date, description, amount::text AS amount, billable, invoice_id FROM prj_costs WHERE company_id = $1 AND project_id = $2 ORDER BY cost_date DESC', [companyId, projectId]); }
  async addCost(companyId: string, user: AuthUser, projectId: string, i: { costDate: string; description: string; amount: string; billable?: boolean }) {
    const p = await this.project(companyId, projectId); if (p.status !== 'active') throw new ConflictException('Costs can only be added to an active project');
    const id = uuidv7();
    await this.q('INSERT INTO prj_costs (id, company_id, project_id, cost_date, description, amount, billable, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, projectId, i.costDate, i.description, i.amount, (i.billable ?? false) && p.billing_type === 'time_materials', user.id]);
    await this.audit.record({ entity: 'prj_cost', entityId: id, action: 'create', after: i, companyId, actor: who(user) });
    return (await this.costs(companyId, projectId)).find((c) => c.id === id)!;
  }

  // ---- billing -----------------------------------------------------------------------------------------------------------------------
  private async draftInvoice(companyId: string, user: AuthUser, p: Row, docDate: string, lines: { description: string; quantity: string; unitPrice: string }[], state?: string) {
    if (!p.revenue_account_id) throw new BadRequestException('Set the revenue account of the project before invoicing');
    const doc = await this.ar.create(companyId, user.id, { customerId: p.customer_id as string, kind: 'invoice', docDate, memo: `${p.number as string} ${p.name as string}`, taxMode: state ? 'auto' : 'none', ...(state ? { shipTo: { state } } : {}), lines: lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, accountId: p.revenue_account_id as string })) });
    return doc as unknown as { id: string; subtotal: string };
  }
  /** Time and materials: approved billable time (and billable costs) not yet invoiced become one draft AR invoice. */
  async billTime(companyId: string, user: AuthUser, projectId: string, i: { docDate: string; through?: string; state?: string }) {
    const p = await this.project(companyId, projectId);
    if (p.billing_type !== 'time_materials') throw new ConflictException('Only time-and-materials projects bill time');
    return this.tx(async (c) => {
      const through = i.through ?? i.docDate;
      const entries = await this.q(`SELECT e.id, e.resource_id, r.code AS resource, e.hours::text AS hours, e.bill_rate::text AS bill_rate FROM prj_time_entries e JOIN prj_resources r ON r.id = e.resource_id WHERE e.project_id = $1 AND e.status = 'approved' AND e.billable AND e.work_date <= $2 FOR UPDATE OF e`, [projectId, through], c);
      const costs = await this.q('SELECT id, description, amount::text AS amount FROM prj_costs WHERE project_id = $1 AND billable AND invoice_id IS NULL AND cost_date <= $2 FOR UPDATE', [projectId, through], c);
      if (!entries.length && !costs.length) throw new ConflictException('There is no approved billable time or cost to invoice');
      const calc = timeInvoiceLines(entries.map((e) => ({ resourceId: e.resource_id as string, resource: e.resource as string, hours: e.hours as string, billRate: e.bill_rate as string })), costs.map((x) => ({ description: x.description as string, amount: x.amount as string })));
      const doc = await this.draftInvoice(companyId, user, p, i.docDate, calc.lines, i.state);
      const pid = uuidv7();
      await this.q(`INSERT INTO prj_invoices (id, company_id, project_id, ar_document_id, kind, amount, created_by) VALUES ($1,$2,$3,$4,'time',$5,$6)`, [pid, companyId, projectId, doc.id, calc.total, user.id], c);
      if (entries.length) await this.q(`UPDATE prj_time_entries SET status = 'invoiced', invoice_id = $2 WHERE id = ANY($1)`, [entries.map((e) => e.id), pid], c);
      if (costs.length) await this.q('UPDATE prj_costs SET invoice_id = $2 WHERE id = ANY($1)', [costs.map((x) => x.id), pid], c);
      await this.audit.record({ entity: 'prj_project', entityId: projectId, action: 'bill_time', after: { arDocumentId: doc.id, total: calc.total, entries: entries.length }, companyId, actor: who(user) }, c);
      return { invoiceId: pid, arDocumentId: doc.id, total: calc.total, entries: entries.length, costs: costs.length };
    });
  }
  /** Fixed price: a completed milestone is billed once, never beyond the contract value. */
  async billMilestone(companyId: string, user: AuthUser, taskId: string, i: { docDate: string; state?: string }) {
    const t = (await this.q('SELECT * FROM prj_tasks WHERE id = $1 AND company_id = $2', [taskId, companyId]))[0]; if (!t) throw new NotFoundException('Milestone not found');
    const p = await this.project(companyId, t.project_id as string);
    if (p.billing_type !== 'fixed') throw new ConflictException('Only fixed-price projects bill milestones');
    if (t.kind !== 'milestone') throw new BadRequestException('Only milestones can be billed');
    if (t.status !== 'done') throw new ConflictException('Complete the milestone before billing it');
    if (t.billed_invoice_id) throw new ConflictException('The milestone is already invoiced');
    const billed = (await this.q(`SELECT COALESCE(sum(amount), 0)::text AS s FROM prj_invoices WHERE project_id = $1 AND kind = 'milestone'`, [p.id]))[0]!.s as string;
    if (!withinContract(p.contract_value as string, billed, t.billing_amount as string)) throw new ConflictException('Billing this milestone would exceed the contract value');
    return this.tx(async (c) => {
      const doc = await this.draftInvoice(companyId, user, p, i.docDate, [{ description: `${p.number as string} — milestone ${t.wbs as string} ${t.name as string}`, quantity: '1', unitPrice: t.billing_amount as string }], i.state);
      const pid = uuidv7();
      await this.q(`INSERT INTO prj_invoices (id, company_id, project_id, ar_document_id, kind, amount, created_by) VALUES ($1,$2,$3,$4,'milestone',$5,$6)`, [pid, companyId, p.id, doc.id, t.billing_amount, user.id], c);
      await this.q('UPDATE prj_tasks SET billed_invoice_id = $2 WHERE id = $1', [taskId, pid], c);
      await this.audit.record({ entity: 'prj_task', entityId: taskId, action: 'bill_milestone', after: { arDocumentId: doc.id, amount: t.billing_amount }, companyId, actor: who(user) }, c);
      return { invoiceId: pid, arDocumentId: doc.id, total: t.billing_amount as string };
    });
  }
  invoices(companyId: string, projectId: string) { return this.q('SELECT id, ar_document_id, kind, amount::text AS amount, created_at FROM prj_invoices WHERE company_id = $1 AND project_id = $2 ORDER BY created_at DESC', [companyId, projectId]); }

  /** Budget vs actual, completion, earned value, billing and WIP of one project. */
  async summary(companyId: string, projectId: string) {
    const p = await this.getProject(companyId, projectId);
    const nodes = await this.nodes(projectId); const pct = percentComplete(nodes);
    const leaves = nodes.filter((n) => !nodes.some((m) => m.parentId === n.id) && n.kind === 'task');
    const planned = leaves.reduce((a, n) => a.plus(n.plannedHours), D(0));
    const t = (await this.q(`SELECT COALESCE(sum(hours) FILTER (WHERE status IN ('approved', 'invoiced')), 0)::numeric(12,2)::text AS hours, COALESCE(sum(hours * cost_rate) FILTER (WHERE status IN ('approved', 'invoiced')), 0)::text AS cost, COALESCE(sum(hours) FILTER (WHERE status IN ('draft', 'submitted')), 0)::numeric(12,2)::text AS pending,
        COALESCE(sum(hours * bill_rate) FILTER (WHERE status = 'approved' AND billable), 0)::text AS unbilled FROM prj_time_entries WHERE project_id = $1`, [projectId]))[0]!;
    const costs = (await this.q(`SELECT COALESCE(sum(amount), 0)::text AS total, COALESCE(sum(amount) FILTER (WHERE billable AND invoice_id IS NULL), 0)::text AS unbilled FROM prj_costs WHERE project_id = $1`, [projectId]))[0]!;
    const billed = (await this.q('SELECT COALESCE(sum(amount), 0)::numeric(18,2)::text AS s FROM prj_invoices WHERE project_id = $1', [projectId]))[0]!.s as string;
    const actualCost = D(t.cost as string).plus(costs.total as string).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
    const ev = earnedValue(p.budget_cost as string, pct, actualCost.toFixed(2));
    const fixed = p.billing_type === 'fixed'; const earnedRevenue = fixed ? D(p.contract_value as string).times(pct).div(100).toFixed(2) : null;
    const revenue = fixed ? D(p.contract_value as string) : D(billed).plus(D(t.unbilled as string).toDecimalPlaces(2)).plus(costs.unbilled as string);
    return { project: p, percentComplete: pct, plannedHours: planned.toFixed(2), actualHours: t.hours, pendingHours: t.pending, budgetHours: p.budget_hours, hoursVariance: D(p.budget_hours as string).minus(t.hours as string).toFixed(2),
      budgetCost: p.budget_cost, actualCost: actualCost.toFixed(2), ...ev, billed, unbilledTime: D(t.unbilled as string).toDecimalPlaces(2).plus(costs.unbilled as string).toFixed(2), earnedRevenue, overBilled: fixed ? D(billed).minus(earnedRevenue!).gt(0) : false,
      margin: revenue.minus(actualCost).toFixed(2) };
  }
}
