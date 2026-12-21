import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { blindIndex, decryptSecret, encryptSecret } from '../iam/crypto-secrets';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { addDays, buildOrgTree, type ContractInput, createsCycle, maskSsn, normalizeSsn, todayIso } from './hcm-rules';

type Row = Record<string, unknown>;
export interface PositionInput { code: string; title: string; departmentId?: string | null; grade?: string | null; headcount?: number; minSalary?: string | null; maxSalary?: string | null; status?: 'active' | 'inactive' }
export interface EmployeeInput {
  firstName: string; middleName?: string | null; lastName: string; preferredName?: string | null; workEmail?: string | null; personalEmail?: string | null; phone?: string | null; birthDate?: string | null; ssn?: string | null;
  addressLine1?: string | null; addressLine2?: string | null; city?: string | null; state?: string | null; postalCode?: string | null; country?: string;
  hireDate: string; legalEntityId?: string | null; branchId?: string | null; departmentId?: string | null; positionId?: string | null; managerId?: string | null; userId?: string | null; contract?: ContractInput;
}
export interface ChangeInput { effectiveDate: string; eventType?: 'transfer' | 'promotion' | 'manager_change' | 'status_change'; departmentId?: string | null; branchId?: string | null; positionId?: string | null; managerId?: string | null; status?: 'active' | 'on_leave'; reason?: string | null; version: number }

const PERSONAL: Record<string, string> = { firstName: 'first_name', middleName: 'middle_name', lastName: 'last_name', preferredName: 'preferred_name', workEmail: 'work_email', personalEmail: 'personal_email', phone: 'phone', birthDate: 'birth_date', addressLine1: 'address_line1', addressLine2: 'address_line2', city: 'city', state: 'state', postalCode: 'postal_code', country: 'country', userId: 'user_id', legalEntityId: 'legal_entity_id' };
const COMP_KEYS = ['baseAmount', 'payType', 'payFrequency', 'employmentType', 'weeklyHours', 'currency', 'contractType'];
const EMP_SELECT = `e.id, e.employee_number, e.first_name, e.middle_name, e.last_name, e.preferred_name, e.work_email, e.personal_email, e.phone, e.birth_date::text AS birth_date, e.ssn_last4, e.address_line1, e.address_line2, e.city, e.state, e.postal_code, e.country,
  e.hire_date::text AS hire_date, e.original_hire_date::text AS original_hire_date, e.termination_date::text AS termination_date, e.termination_type, e.termination_reason, e.status, e.legal_entity_id, e.branch_id, e.department_id, e.position_id, e.manager_id, e.user_id, e.version, e.created_at,
  d.name AS department_name, p.title AS position_title, b.name AS branch_name, (m.first_name || ' ' || m.last_name) AS manager_name`;
const EMP_FROM = `hcm_employees e LEFT JOIN org_departments d ON d.id = e.department_id LEFT JOIN hcm_positions p ON p.id = e.position_id LEFT JOIN org_branches b ON b.id = e.branch_id LEFT JOIN hcm_employees m ON m.id = e.manager_id`;

@Injectable()
export class HcmService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows as Row[]); }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }
  private view(r: Row) { const { ssn_last4, ...rest } = r; return { ...rest, ssn_masked: maskSsn(ssn_last4 as string | null) }; }

  // ---- positions ------------------------------------------------------------------------------
  async positions(companyId: string) {
    return this.q(`SELECT p.id, p.code, p.title, p.department_id, d.name AS department_name, p.grade, p.headcount, p.min_salary, p.max_salary, p.status, p.version,
      (SELECT count(*)::int FROM hcm_employees e WHERE e.position_id = p.id AND e.deleted_at IS NULL AND e.status <> 'terminated') AS filled
      FROM hcm_positions p LEFT JOIN org_departments d ON d.id = p.department_id WHERE p.company_id = $1 AND p.deleted_at IS NULL ORDER BY lower(p.code)`, [companyId]);
  }
  private checkBand(i: PositionInput) {
    if (i.minSalary && i.maxSalary && new Decimal(i.maxSalary).lt(i.minSalary)) throw new BadRequestException('The maximum salary cannot be below the minimum');
  }
  async createPosition(companyId: string, user: AuthUser, i: PositionInput) {
    this.checkBand(i); await this.refs(this.pool, companyId, { departmentId: i.departmentId });
    const id = uuidv7();
    try {
      await this.pool.query('INSERT INTO hcm_positions (id, company_id, code, title, department_id, grade, headcount, min_salary, max_salary) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, i.code, i.title, i.departmentId ?? null, i.grade ?? null, i.headcount ?? 1, i.minSalary ?? null, i.maxSalary ?? null]);
    } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A position with that code already exists'); throw e; }
    await this.audit.record({ entity: 'hcm_position', entityId: id, action: 'create', after: { code: i.code, title: i.title }, companyId, actor: this.who(user) });
    return (await this.positions(companyId)).find((p) => p.id === id);
  }
  async updatePosition(companyId: string, user: AuthUser, id: string, i: Partial<PositionInput> & { version: number }) {
    const cur = (await this.q('SELECT * FROM hcm_positions WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]))[0];
    if (!cur) throw new NotFoundException('Position not found');
    if (cur.version !== i.version) throw new ConflictException('The position was changed by someone else; reload and retry');
    const next = { minSalary: i.minSalary !== undefined ? i.minSalary : (cur.min_salary as string | null), maxSalary: i.maxSalary !== undefined ? i.maxSalary : (cur.max_salary as string | null) };
    this.checkBand(next as PositionInput);
    if (i.departmentId) await this.refs(this.pool, companyId, { departmentId: i.departmentId });
    try {
      await this.pool.query(`UPDATE hcm_positions SET code = $2, title = $3, department_id = $4, grade = $5, headcount = $6, min_salary = $7, max_salary = $8, status = $9, version = version + 1, updated_at = now() WHERE id = $1`,
        [id, i.code ?? cur.code, i.title ?? cur.title, i.departmentId !== undefined ? i.departmentId : cur.department_id, i.grade !== undefined ? i.grade : cur.grade, i.headcount ?? cur.headcount, next.minSalary, next.maxSalary, i.status ?? cur.status]);
    } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A position with that code already exists'); throw e; }
    await this.audit.record({ entity: 'hcm_position', entityId: id, action: 'update', after: { ...i }, companyId, actor: this.who(user) });
    return (await this.positions(companyId)).find((p) => p.id === id);
  }
  async removePosition(companyId: string, user: AuthUser, id: string) {
    const n = (await this.q(`SELECT count(*)::int AS n FROM hcm_employees WHERE position_id = $1 AND company_id = $2 AND deleted_at IS NULL AND status <> 'terminated'`, [id, companyId]))[0]!.n as number;
    if (n) throw new ConflictException(`${n} employee(s) still hold this position`);
    const r = await this.pool.query('UPDATE hcm_positions SET deleted_at = now(), status = $3 WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId, 'inactive']);
    if (!r.rowCount) throw new NotFoundException('Position not found');
    await this.audit.record({ entity: 'hcm_position', entityId: id, action: 'delete', companyId, actor: this.who(user) });
    return { ok: true };
  }

  // ---- reference checks --------------------------------------------------------------------------
  private async refs(db: Pick<Pool, 'query'>, companyId: string, r: { departmentId?: string | null; branchId?: string | null; positionId?: string | null; managerId?: string | null; legalEntityId?: string | null; userId?: string | null }) {
    const chk = async (id: string | null | undefined, sql: string, what: string) => { if (id && !(await db.query(sql, [id, companyId])).rowCount) throw new BadRequestException(`Unknown ${what}`); };
    await chk(r.departmentId, `SELECT 1 FROM org_departments WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND status = 'active'`, 'department');
    await chk(r.branchId, `SELECT 1 FROM org_branches WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND status = 'active'`, 'branch');
    await chk(r.positionId, `SELECT 1 FROM hcm_positions WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND status = 'active'`, 'position');
    await chk(r.legalEntityId, `SELECT 1 FROM org_legal_entities WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, 'legal entity');
    await chk(r.managerId, `SELECT 1 FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND status <> 'terminated'`, 'manager (must be a current employee)');
    if (r.userId && !(await db.query('SELECT 1 FROM iam_users WHERE id = $1 AND deleted_at IS NULL', [r.userId])).rowCount) throw new BadRequestException('Unknown user');
  }
  private async assertNoCycle(db: Pick<Pool, 'query'>, companyId: string, employeeId: string, managerId: string | null) {
    if (!managerId) return;
    if (managerId === employeeId) throw new BadRequestException('An employee cannot manage themselves');
    const rows = (await db.query('SELECT id, manager_id FROM hcm_employees WHERE company_id = $1 AND deleted_at IS NULL', [companyId])).rows as { id: string; manager_id: string | null }[];
    if (createsCycle(employeeId, managerId, new Map(rows.map((r) => [r.id, r.manager_id])))) throw new BadRequestException('That reporting line would create a loop');
  }
  private async labels(db: Pick<Pool, 'query'>, r: { department_id?: unknown; branch_id?: unknown; position_id?: unknown; manager_id?: unknown }) {
    const one = async (sql: string, id: unknown) => (id ? ((await db.query(sql, [id])).rows[0]?.n as string | undefined) ?? null : null);
    return {
      department: await one('SELECT name AS n FROM org_departments WHERE id = $1', r.department_id), branch: await one('SELECT name AS n FROM org_branches WHERE id = $1', r.branch_id),
      position: await one('SELECT title AS n FROM hcm_positions WHERE id = $1', r.position_id), manager: await one(`SELECT first_name || ' ' || last_name AS n FROM hcm_employees WHERE id = $1`, r.manager_id),
    };
  }
  private async lastEffective(db: Pick<Pool, 'query'>, employeeId: string): Promise<string> {
    return ((await db.query(`SELECT max(effective_date)::text AS d FROM hcm_job_history WHERE employee_id = $1`, [employeeId])).rows[0]?.d as string | null) ?? '0000-01-01';
  }
  private checkEffective(date: string, hire: string, last: string) {
    if (date > todayIso()) throw new BadRequestException('Future-dated changes are not supported: use today or an earlier date');
    if (date < hire) throw new BadRequestException('The effective date cannot be before the hire date');
    if (date < last) throw new BadRequestException(`The effective date cannot be before the latest recorded change (${last})`);
  }
  private history(c: Pick<Pool, 'query'>, companyId: string, employeeId: string, date: string, type: string, changes: object, reason: string | null | undefined, userId: string) {
    return c.query('INSERT INTO hcm_job_history (id, company_id, employee_id, effective_date, event_type, changes, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [uuidv7(), companyId, employeeId, date, type, JSON.stringify(changes), reason ?? null, userId]);
  }
  private async insertContract(c: PoolClient, companyId: string, employeeId: string, k: ContractInput, userId: string) {
    const id = uuidv7();
    await c.query(`INSERT INTO hcm_contracts (id, company_id, employee_id, contract_type, employment_type, pay_type, base_amount, currency, pay_frequency, weekly_hours, flsa_exempt, start_date, end_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [id, companyId, employeeId, k.contractType, k.employmentType, k.payType, new Decimal(k.baseAmount).toFixed(6), k.currency, k.payFrequency, k.weeklyHours, k.flsaExempt, k.startDate, k.endDate ?? null, userId]);
    return id;
  }
  private contractSnapshot(k: ContractInput) { return { contractType: k.contractType, employmentType: k.employmentType, payType: k.payType, baseAmount: new Decimal(k.baseAmount).toFixed(2), currency: k.currency, payFrequency: k.payFrequency, weeklyHours: k.weeklyHours }; }

  // ---- employees ----------------------------------------------------------------------------------
  async list(companyId: string, user: AuthUser, f: { q?: string; status?: string; departmentId?: string; managerId?: string; limit?: number }) {
    const comp = user.permissions.has('hcm.compensation.read');
    const rows = await this.q(`SELECT ${EMP_SELECT}${comp ? ', c.pay_type, c.base_amount, c.currency, c.pay_frequency, c.employment_type' : ''} FROM ${EMP_FROM}${comp ? " LEFT JOIN hcm_contracts c ON c.employee_id = e.id AND c.status = 'active'" : ''}
      WHERE e.company_id = $1 AND e.deleted_at IS NULL AND ($2::text IS NULL OR e.status = $2) AND ($3::uuid IS NULL OR e.department_id = $3) AND ($4::uuid IS NULL OR e.manager_id = $4)
      AND ($5::text IS NULL OR (e.first_name || ' ' || e.last_name) ILIKE '%' || $5 || '%' OR e.employee_number ILIKE '%' || $5 || '%' OR e.work_email ILIKE '%' || $5 || '%') ORDER BY lower(e.last_name), lower(e.first_name) LIMIT $6`,
    [companyId, f.status ?? null, f.departmentId ?? null, f.managerId ?? null, f.q?.replace(/[%_\\]/g, '\\$&') ?? null, Math.min(f.limit ?? 500, 1000)]);
    return rows.map((r) => this.view(r));
  }
  async get(companyId: string, user: AuthUser, id: string) {
    const e = (await this.q(`SELECT ${EMP_SELECT} FROM ${EMP_FROM} WHERE e.id = $1 AND e.company_id = $2 AND e.deleted_at IS NULL`, [id, companyId]))[0];
    if (!e) throw new NotFoundException('Employee not found');
    const comp = user.permissions.has('hcm.compensation.read');
    const history = (await this.q('SELECT id, effective_date::text AS effective_date, event_type, changes, reason, created_at FROM hcm_job_history WHERE employee_id = $1 ORDER BY effective_date DESC, created_at DESC', [id]))
      .map((h) => comp ? h : { ...h, changes: Object.fromEntries(Object.entries(h.changes as Record<string, unknown>).filter(([k]) => !COMP_KEYS.includes(k))) });
    const contracts = comp ? await this.q('SELECT id, contract_type, employment_type, pay_type, base_amount, currency, pay_frequency, weekly_hours, flsa_exempt, start_date::text AS start_date, end_date::text AS end_date, status FROM hcm_contracts WHERE employee_id = $1 ORDER BY start_date DESC, created_at DESC', [id]) : null;
    const reports = (await this.q(`SELECT id, employee_number, first_name, last_name FROM hcm_employees WHERE manager_id = $1 AND deleted_at IS NULL AND status <> 'terminated' ORDER BY last_name`, [id]));
    return { ...this.view(e), history, contracts, currentContract: contracts?.find((c) => c.status === 'active') ?? null, directReports: reports };
  }
  async create(companyId: string, user: AuthUser, i: EmployeeInput) {
    if (i.contract && !user.permissions.has('hcm.compensation.manage')) throw new ForbiddenException('Setting compensation requires hcm.compensation.manage');
    const ssn = i.ssn ? normalizeSsn(i.ssn) : null; if (ssn && !ssn.ok) throw new BadRequestException(ssn.error);
    if (i.birthDate && i.birthDate >= i.hireDate) throw new BadRequestException('The birth date must be before the hire date');
    if (i.contract && i.contract.startDate < i.hireDate) throw new BadRequestException('The contract cannot start before the hire date');
    return this.tx(async (c) => {
      await this.refs(c, companyId, i);
      const id = uuidv7(); const number = await this.employeeNumber(companyId, i.hireDate, c);
      try {
        await c.query(`INSERT INTO hcm_employees (id, company_id, employee_number, first_name, middle_name, last_name, preferred_name, work_email, personal_email, phone, birth_date, ssn_enc, ssn_last4, ssn_hash, address_line1, address_line2, city, state, postal_code, country, hire_date, original_hire_date, legal_entity_id, branch_id, department_id, position_id, manager_id, user_id, created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$21,$22,$23,$24,$25,$26,$27,$28)`,
        [id, companyId, number, i.firstName, i.middleName ?? null, i.lastName, i.preferredName ?? null, i.workEmail ?? null, i.personalEmail ?? null, i.phone ?? null, i.birthDate ?? null,
          ssn?.ok ? encryptSecret(ssn.value) : null, ssn?.ok ? ssn.value.slice(-4) : null, ssn?.ok ? blindIndex(`ssn:${ssn.value.replace(/\D/g, '')}`) : null,
          i.addressLine1 ?? null, i.addressLine2 ?? null, i.city ?? null, i.state ?? null, i.postalCode ?? null, i.country ?? 'US', i.hireDate, i.legalEntityId ?? null, i.branchId ?? null, i.departmentId ?? null, i.positionId ?? null, i.managerId ?? null, i.userId ?? null, user.id]);
      } catch (e) {
        const x = e as { code?: string; constraint?: string };
        if (x.code === '23505') throw new ConflictException(x.constraint?.includes('ssn') ? 'An employee with that SSN already exists' : x.constraint?.includes('user') ? 'That user is already linked to another employee' : 'An employee with that number already exists');
        throw e;
      }
      const labels = await this.labels(c, { department_id: i.departmentId, branch_id: i.branchId, position_id: i.positionId, manager_id: i.managerId });
      if (i.contract) await this.insertContract(c, companyId, id, i.contract, user.id);
      await this.history(c, companyId, id, i.hireDate, 'hire', { ...labels, ...(i.contract ? this.contractSnapshot(i.contract) : {}) }, null, user.id);
      await this.audit.record({ entity: 'hcm_employee', entityId: id, action: 'create', after: { number, name: `${i.firstName} ${i.lastName}`, hireDate: i.hireDate, hasSsn: !!ssn }, companyId, actor: this.who(user) }, c);
      return id;
    }).then((id) => this.get(companyId, user, id));
  }
  private async employeeNumber(companyId: string, date: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'HCM_EMPLOYEE', date, c); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'HCM_EMPLOYEE', format: 'EMP-{N:5}', reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'HCM_EMPLOYEE', date, c);
    }
  }
  /** Personal data only. Organisational changes go through `change` so they are dated and recorded. */
  async update(companyId: string, user: AuthUser, id: string, i: Record<string, unknown> & { version: number }) {
    const cur = (await this.q('SELECT * FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]))[0];
    if (!cur) throw new NotFoundException('Employee not found');
    if (cur.version !== i.version) throw new ConflictException('The employee was changed by someone else; reload and retry');
    const sets: string[] = []; const vals: unknown[] = [id]; const changed: string[] = [];
    const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    for (const [k, col] of Object.entries(PERSONAL)) if (i[k] !== undefined && i[k] !== cur[col]) { set(col, i[k]); changed.push(k); }
    if (i.ssn !== undefined) {
      if (i.ssn === null || i.ssn === '') { set('ssn_enc', null); set('ssn_last4', null); set('ssn_hash', null); } else {
        const n = normalizeSsn(String(i.ssn)); if (!n.ok) throw new BadRequestException(n.error);
        set('ssn_enc', encryptSecret(n.value)); set('ssn_last4', n.value.slice(-4)); set('ssn_hash', blindIndex(`ssn:${n.value.replace(/\D/g, '')}`));
      }
      changed.push('ssn');
    }
    if (!sets.length) return this.get(companyId, user, id);
    if (i.userId || i.legalEntityId) await this.refs(this.pool, companyId, { userId: i.userId as string | null, legalEntityId: i.legalEntityId as string | null });
    try { await this.pool.query(`UPDATE hcm_employees SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $1`, vals); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('That SSN or user is already registered to another employee'); throw e; }
    await this.audit.record({ entity: 'hcm_employee', entityId: id, action: 'update', after: { fields: changed }, companyId, actor: this.who(user) });
    return this.get(companyId, user, id);
  }
  async revealSsn(companyId: string, user: AuthUser, id: string) {
    const r = (await this.q('SELECT ssn_enc FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]))[0];
    if (!r) throw new NotFoundException('Employee not found');
    if (!r.ssn_enc) throw new NotFoundException('This employee has no SSN on file');
    await this.audit.record({ entity: 'hcm_employee', entityId: id, action: 'reveal_ssn', companyId, actor: this.who(user) });
    return { ssn: decryptSecret(r.ssn_enc as string) };
  }

  /** Dated organisational change (transfer, promotion, new manager, leave of absence), recorded in the history. */
  async change(companyId: string, user: AuthUser, id: string, i: ChangeInput) {
    await this.tx(async (c) => {
      const cur = (await c.query('SELECT * FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [id, companyId])).rows[0] as Row | undefined;
      if (!cur) throw new NotFoundException('Employee not found');
      if (cur.version !== i.version) throw new ConflictException('The employee was changed by someone else; reload and retry');
      if (cur.status === 'terminated') throw new BadRequestException('A terminated employee cannot be changed; rehire first');
      this.checkEffective(i.effectiveDate, String(cur.hire_date instanceof Date ? cur.hire_date.toISOString().slice(0, 10) : cur.hire_date), await this.lastEffective(c, id));
      const next = { department_id: i.departmentId !== undefined ? i.departmentId : cur.department_id, branch_id: i.branchId !== undefined ? i.branchId : cur.branch_id, position_id: i.positionId !== undefined ? i.positionId : cur.position_id, manager_id: i.managerId !== undefined ? i.managerId : cur.manager_id, status: i.status ?? cur.status };
      const diff = (['department_id', 'branch_id', 'position_id', 'manager_id', 'status'] as const).filter((k) => next[k] !== cur[k]);
      if (!diff.length) throw new BadRequestException('Nothing changes: the employee already has those assignments');
      await this.refs(c, companyId, { departmentId: diff.includes('department_id') ? (next.department_id as string | null) : null, branchId: diff.includes('branch_id') ? (next.branch_id as string | null) : null, positionId: diff.includes('position_id') ? (next.position_id as string | null) : null, managerId: diff.includes('manager_id') ? (next.manager_id as string | null) : null });
      if (diff.includes('manager_id')) await this.assertNoCycle(c, companyId, id, next.manager_id as string | null);
      const before = await this.labels(c, cur); const after = await this.labels(c, next);
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (diff.includes('department_id')) changes.department = { from: before.department, to: after.department };
      if (diff.includes('branch_id')) changes.branch = { from: before.branch, to: after.branch };
      if (diff.includes('position_id')) changes.position = { from: before.position, to: after.position };
      if (diff.includes('manager_id')) changes.manager = { from: before.manager, to: after.manager };
      if (diff.includes('status')) changes.status = { from: cur.status, to: next.status };
      const type = i.eventType ?? (diff.includes('status') ? 'status_change' : diff.length === 1 && diff[0] === 'manager_id' ? 'manager_change' : diff.includes('position_id') ? 'promotion' : 'transfer');
      if (type === 'status_change' && !diff.includes('status')) throw new BadRequestException('A status change needs a new status');
      await c.query('UPDATE hcm_employees SET department_id = $2, branch_id = $3, position_id = $4, manager_id = $5, status = $6, version = version + 1, updated_at = now() WHERE id = $1', [id, next.department_id, next.branch_id, next.position_id, next.manager_id, next.status]);
      await this.history(c, companyId, id, i.effectiveDate, type, changes, i.reason, user.id);
      await this.audit.record({ entity: 'hcm_employee', entityId: id, action: type, after: { effectiveDate: i.effectiveDate, changes }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, user, id);
  }

  /** New contract / pay change: the active contract ends the day before and the new one takes over. */
  async addContract(companyId: string, user: AuthUser, id: string, k: ContractInput) {
    const warnings: string[] = [];
    await this.tx(async (c) => {
      const e = (await c.query('SELECT id, status, hire_date::text AS hire_date, position_id FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [id, companyId])).rows[0];
      if (!e) throw new NotFoundException('Employee not found');
      if (e.status === 'terminated') throw new BadRequestException('A terminated employee cannot receive a new contract; rehire first');
      this.checkEffective(k.startDate, e.hire_date, await this.lastEffective(c, id));
      const old = (await c.query(`SELECT *, start_date::text AS sd FROM hcm_contracts WHERE employee_id = $1 AND status = 'active'`, [id])).rows[0];
      if (old && k.startDate <= old.sd) throw new BadRequestException('The new contract must start after the current one');
      if (old) await c.query(`UPDATE hcm_contracts SET status = 'ended', end_date = $2 WHERE id = $1`, [old.id, addDays(k.startDate, -1)]);
      await this.insertContract(c, companyId, id, k, user.id);
      const band = e.position_id ? (await c.query('SELECT min_salary, max_salary FROM hcm_positions WHERE id = $1', [e.position_id])).rows[0] : null;
      if (band && k.payType === 'salary') {
        if (band.min_salary && new Decimal(k.baseAmount).lt(band.min_salary)) warnings.push('The salary is below the position range');
        if (band.max_salary && new Decimal(k.baseAmount).gt(band.max_salary)) warnings.push('The salary is above the position range');
      }
      const snap = this.contractSnapshot(k); const changes: Record<string, unknown> = { ...snap };
      if (old) for (const [key, nv] of Object.entries({ baseAmount: new Decimal(k.baseAmount).toFixed(2), payType: k.payType, payFrequency: k.payFrequency })) { const ov = key === 'baseAmount' ? new Decimal(old.base_amount).toFixed(2) : old[key === 'payType' ? 'pay_type' : 'pay_frequency']; if (ov !== nv) changes[`${key}Before`] = ov; }
      const type = old && new Decimal(old.base_amount).eq(k.baseAmount) && old.pay_type === k.payType ? 'contract' : 'salary_change';
      await this.history(c, companyId, id, k.startDate, type, changes, null, user.id);
      await this.audit.record({ entity: 'hcm_employee', entityId: id, action: 'contract', after: snap, companyId, actor: this.who(user) }, c);
    });
    return { ...(await this.get(companyId, user, id)), warnings };
  }

  async terminate(companyId: string, user: AuthUser, id: string, i: { terminationDate: string; terminationType: string; reason?: string | null; reassignReportsTo?: string | null }) {
    await this.tx(async (c) => {
      const e = (await c.query('SELECT id, status, hire_date::text AS hire_date, manager_id FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [id, companyId])).rows[0];
      if (!e) throw new NotFoundException('Employee not found');
      if (e.status === 'terminated') throw new ConflictException('The employee is already terminated');
      this.checkEffective(i.terminationDate, e.hire_date, await this.lastEffective(c, id));
      const reports = (await c.query(`SELECT id FROM hcm_employees WHERE manager_id = $1 AND deleted_at IS NULL AND status <> 'terminated'`, [id])).rows as { id: string }[];
      if (reports.length) {
        if (i.reassignReportsTo === undefined) throw new ConflictException(`${reports.length} active employee(s) report to this person: choose who they report to (reassignReportsTo, or null for nobody)`);
        if (i.reassignReportsTo === id) throw new BadRequestException('Reports cannot be reassigned to the same employee');
        await this.refs(c, companyId, { managerId: i.reassignReportsTo });
        for (const r of reports) {
          await this.assertNoCycle(c, companyId, r.id, i.reassignReportsTo);
          const m = await this.labels(c, { manager_id: i.reassignReportsTo });
          await c.query('UPDATE hcm_employees SET manager_id = $2, version = version + 1, updated_at = now() WHERE id = $1', [r.id, i.reassignReportsTo]);
          await this.history(c, companyId, r.id, i.terminationDate, 'manager_change', { manager: { from: 'terminated', to: m.manager } }, `Manager left the company`, user.id);
        }
      }
      await c.query(`UPDATE hcm_contracts SET status = 'ended', end_date = LEAST(COALESCE(end_date, $2::date), $2::date) WHERE employee_id = $1 AND status = 'active'`, [id, i.terminationDate]);
      await c.query(`UPDATE hcm_employees SET status = 'terminated', termination_date = $2, termination_type = $3, termination_reason = $4, version = version + 1, updated_at = now() WHERE id = $1`, [id, i.terminationDate, i.terminationType, i.reason ?? null]);
      await this.history(c, companyId, id, i.terminationDate, 'termination', { terminationType: i.terminationType }, i.reason, user.id);
      await this.audit.record({ entity: 'hcm_employee', entityId: id, action: 'terminate', after: { date: i.terminationDate, type: i.terminationType, reassigned: reports.length }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, user, id);
  }

  async rehire(companyId: string, user: AuthUser, id: string, i: { hireDate: string; departmentId?: string | null; positionId?: string | null; managerId?: string | null; branchId?: string | null; contract: ContractInput }) {
    await this.tx(async (c) => {
      const e = (await c.query('SELECT * FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [id, companyId])).rows[0] as Row | undefined;
      if (!e) throw new NotFoundException('Employee not found');
      if (e.status !== 'terminated') throw new ConflictException('Only a terminated employee can be rehired');
      const tdate = e.termination_date instanceof Date ? e.termination_date.toISOString().slice(0, 10) : String(e.termination_date);
      if (i.hireDate <= tdate) throw new BadRequestException('The new hire date must be after the termination date');
      if (i.hireDate > todayIso()) throw new BadRequestException('Future-dated changes are not supported: use today or an earlier date');
      if (i.contract.startDate < i.hireDate) throw new BadRequestException('The contract cannot start before the hire date');
      await this.refs(c, companyId, i);
      const next = { department_id: i.departmentId !== undefined ? i.departmentId : e.department_id, branch_id: i.branchId !== undefined ? i.branchId : e.branch_id, position_id: i.positionId !== undefined ? i.positionId : e.position_id, manager_id: i.managerId !== undefined ? i.managerId : null };
      await this.assertNoCycle(c, companyId, id, next.manager_id as string | null);
      await c.query(`UPDATE hcm_employees SET status = 'active', hire_date = $2, termination_date = NULL, termination_type = NULL, termination_reason = NULL, department_id = $3, branch_id = $4, position_id = $5, manager_id = $6, version = version + 1, updated_at = now() WHERE id = $1`, [id, i.hireDate, next.department_id, next.branch_id, next.position_id, next.manager_id]);
      await this.insertContract(c, companyId, id, i.contract, user.id);
      await this.history(c, companyId, id, i.hireDate, 'rehire', { ...(await this.labels(c, next)), ...this.contractSnapshot(i.contract), originalHireDate: String(e.original_hire_date instanceof Date ? e.original_hire_date.toISOString().slice(0, 10) : e.original_hire_date) }, null, user.id);
      await this.audit.record({ entity: 'hcm_employee', entityId: id, action: 'rehire', after: { hireDate: i.hireDate }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, user, id);
  }

  async orgChart(companyId: string) {
    const rows = await this.q(`SELECT e.id, (COALESCE(e.preferred_name, e.first_name) || ' ' || e.last_name) AS name, p.title, d.name AS department, e.status, e.manager_id FROM ${EMP_FROM} WHERE e.company_id = $1 AND e.deleted_at IS NULL AND e.status <> 'terminated'`, [companyId]);
    const tree = buildOrgTree(rows as never);
    return { roots: tree, total: rows.length };
  }
  async summary(companyId: string) {
    const [byStatus, byDept] = await Promise.all([
      this.q(`SELECT status, count(*)::int AS n FROM hcm_employees WHERE company_id = $1 AND deleted_at IS NULL GROUP BY status`, [companyId]),
      this.q(`SELECT COALESCE(d.name, '—') AS department, count(*)::int AS n FROM hcm_employees e LEFT JOIN org_departments d ON d.id = e.department_id WHERE e.company_id = $1 AND e.deleted_at IS NULL AND e.status <> 'terminated' GROUP BY 1 ORDER BY 2 DESC`, [companyId]),
    ]);
    return { byStatus, byDepartment: byDept };
  }
}
