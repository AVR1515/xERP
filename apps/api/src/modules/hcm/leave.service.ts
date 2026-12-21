import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { todayIso } from './hcm-rules';
import { holidays as holidayList, lastDay, monthlyAccrual, tenureMonths, workingDays } from './time-rules';

type Row = Record<string, unknown>;
export interface LeaveTypeInput { code: string; name: string; paid?: boolean; accrues?: boolean; maxBalance?: string | null; carryoverMax?: string | null; allowNegative?: boolean; requiresApproval?: boolean; waitingMonths?: number; status?: 'active' | 'inactive'; tiers?: { fromMonths: number; hoursPerMonth: string }[] }
const TYPE_COLS = 'id, code, name, paid, accrues, max_balance, carryover_max, allow_negative, requires_approval, waiting_months, status, version';

@Injectable()
export class LeaveService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}
  private q(sql: string, p: unknown[], db: Pick<Pool, 'query'> = this.pool) { return db.query(sql, p).then((r) => r.rows as Row[]); }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }
  /** The employee record linked to the signed-in user, if any. */
  async myEmployee(companyId: string, userId: string) {
    return (await this.q(`SELECT id, status FROM hcm_employees WHERE company_id = $1 AND user_id = $2 AND deleted_at IS NULL`, [companyId, userId]))[0] as { id: string; status: string } | undefined;
  }

  // ---- leave types and accrual tiers ----------------------------------------------------------------
  async types(companyId: string): Promise<(Row & { id: string; tiers: { from_months: unknown; hours_per_month: unknown }[] })[]> {
    const rows = await this.q(`SELECT ${TYPE_COLS} FROM hcm_leave_types WHERE company_id = $1 AND deleted_at IS NULL ORDER BY lower(code)`, [companyId]);
    const tiers = await this.q(`SELECT t.leave_type_id, t.from_months, t.hours_per_month FROM hcm_leave_tiers t JOIN hcm_leave_types y ON y.id = t.leave_type_id WHERE y.company_id = $1 ORDER BY t.from_months`, [companyId]);
    return rows.map((r) => ({ ...r, id: r.id as string, tiers: tiers.filter((t) => t.leave_type_id === r.id).map((t) => ({ from_months: t.from_months, hours_per_month: t.hours_per_month })) }));
  }
  private checkTiers(i: LeaveTypeInput) {
    const t = i.tiers ?? [];
    if (new Set(t.map((x) => x.fromMonths)).size !== t.length) throw new BadRequestException('Two accrual tiers start at the same month');
    if (i.accrues !== false && i.tiers && !t.some((x) => x.fromMonths === 0)) throw new BadRequestException('An accruing leave type needs a tier that starts at month 0');
    if (i.maxBalance && i.carryoverMax && new Decimal(i.carryoverMax).gt(i.maxBalance)) throw new BadRequestException('The carry-over limit cannot exceed the maximum balance');
  }
  private async saveTiers(c: PoolClient, id: string, tiers: LeaveTypeInput['tiers']) {
    if (!tiers) return;
    await c.query('DELETE FROM hcm_leave_tiers WHERE leave_type_id = $1', [id]);
    for (const t of tiers) await c.query('INSERT INTO hcm_leave_tiers (leave_type_id, from_months, hours_per_month) VALUES ($1,$2,$3)', [id, t.fromMonths, t.hoursPerMonth]);
  }
  async createType(companyId: string, user: AuthUser, i: LeaveTypeInput) {
    this.checkTiers(i); const id = uuidv7();
    await this.tx(async (c) => {
      try { await c.query('INSERT INTO hcm_leave_types (id, company_id, code, name, paid, accrues, max_balance, carryover_max, allow_negative, requires_approval, waiting_months) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, companyId, i.code, i.name, i.paid ?? true, i.accrues ?? true, i.maxBalance ?? null, i.carryoverMax ?? null, i.allowNegative ?? false, i.requiresApproval ?? true, i.waitingMonths ?? 0]); }
      catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A leave type with that code already exists'); throw e; }
      await this.saveTiers(c, id, i.tiers);
      await this.audit.record({ entity: 'hcm_leave_type', entityId: id, action: 'create', after: { code: i.code, name: i.name }, companyId, actor: this.who(user) }, c);
    });
    return (await this.types(companyId)).find((t) => t.id === id);
  }
  async updateType(companyId: string, user: AuthUser, id: string, i: Partial<LeaveTypeInput> & { version: number }) {
    const cur = (await this.q(`SELECT ${TYPE_COLS} FROM hcm_leave_types WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [id, companyId]))[0];
    if (!cur) throw new NotFoundException('Leave type not found');
    if (cur.version !== i.version) throw new ConflictException('The leave type was changed by someone else; reload and retry');
    const merged = { ...i, accrues: i.accrues ?? (cur.accrues as boolean), maxBalance: i.maxBalance !== undefined ? i.maxBalance : (cur.max_balance as string | null), carryoverMax: i.carryoverMax !== undefined ? i.carryoverMax : (cur.carryover_max as string | null) } as LeaveTypeInput;
    this.checkTiers(merged);
    await this.tx(async (c) => {
      try { await c.query(`UPDATE hcm_leave_types SET code=$2, name=$3, paid=$4, accrues=$5, max_balance=$6, carryover_max=$7, allow_negative=$8, requires_approval=$9, waiting_months=$10, status=$11, version=version+1 WHERE id=$1`,
        [id, i.code ?? cur.code, i.name ?? cur.name, i.paid ?? cur.paid, merged.accrues, merged.maxBalance, merged.carryoverMax, i.allowNegative ?? cur.allow_negative, i.requiresApproval ?? cur.requires_approval, i.waitingMonths ?? cur.waiting_months, i.status ?? cur.status]); }
      catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A leave type with that code already exists'); throw e; }
      await this.saveTiers(c, id, i.tiers);
      await this.audit.record({ entity: 'hcm_leave_type', entityId: id, action: 'update', after: { ...i }, companyId, actor: this.who(user) }, c);
    });
    return (await this.types(companyId)).find((t) => t.id === id);
  }
  /** Starter policy to review with counsel: rates and caps are examples, not legal advice. */
  async seedTypes(companyId: string, user: AuthUser) {
    const have = new Set((await this.types(companyId)).map((t) => String(t.code).toLowerCase()));
    const starters: LeaveTypeInput[] = [
      { code: 'VAC', name: 'Vacation', paid: true, maxBalance: '240', carryoverMax: '120', tiers: [{ fromMonths: 0, hoursPerMonth: '6.67' }, { fromMonths: 60, hoursPerMonth: '10' }] },
      { code: 'SICK', name: 'Sick leave', paid: true, maxBalance: '96', carryoverMax: '96', tiers: [{ fromMonths: 0, hoursPerMonth: '8' }] },
      { code: 'UNPAID', name: 'Unpaid leave', paid: false, accrues: false, allowNegative: true },
    ];
    const made = [];
    for (const s of starters) if (!have.has(s.code.toLowerCase())) made.push(await this.createType(companyId, user, s));
    return { created: made.length, types: await this.types(companyId) };
  }

  // ---- balances, ledger, accrual ------------------------------------------------------------------------
  async balances(companyId: string, employeeId: string) {
    if (!(await this.q('SELECT 1 FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [employeeId, companyId])).length) throw new NotFoundException('Employee not found');
    return this.q(`SELECT y.id AS leave_type_id, y.code, y.name, y.paid, y.accrues,
        COALESCE((SELECT sum(hours) FROM hcm_leave_ledger l WHERE l.employee_id = $2 AND l.leave_type_id = y.id), 0) AS balance,
        COALESCE((SELECT sum(hours) FROM hcm_leave_requests r WHERE r.employee_id = $2 AND r.leave_type_id = y.id AND r.status = 'pending'), 0) AS pending
      FROM hcm_leave_types y WHERE y.company_id = $1 AND y.deleted_at IS NULL AND y.status = 'active' ORDER BY lower(y.code)`, [companyId, employeeId])
      .then((rows) => rows.map((r) => ({ ...r, available: new Decimal(r.balance as string).minus(r.pending as string).toFixed(2) })));
  }
  ledger(companyId: string, employeeId: string, typeId?: string) {
    return this.q(`SELECT l.id, l.leave_type_id, y.code, l.entry_date::text AS entry_date, l.hours, l.kind, l.accrual_month, l.request_id, l.note FROM hcm_leave_ledger l JOIN hcm_leave_types y ON y.id = l.leave_type_id
      WHERE l.company_id = $1 AND l.employee_id = $2 AND ($3::uuid IS NULL OR l.leave_type_id = $3) ORDER BY l.entry_date DESC, l.created_at DESC LIMIT 500`, [companyId, employeeId, typeId ?? null]);
  }
  /** Accrues every accruing leave type for every employee for a completed calendar month. Idempotent per employee, type and month. */
  async accrue(companyId: string, user: AuthUser, month: string) {
    if (lastDay(month) > todayIso()) throw new BadRequestException('A month can only be accrued once it has ended');
    const types = (await this.q(`SELECT id, max_balance, waiting_months FROM hcm_leave_types WHERE company_id = $1 AND deleted_at IS NULL AND status = 'active' AND accrues`, [companyId]));
    const tiers = await this.q(`SELECT t.leave_type_id, t.from_months, t.hours_per_month FROM hcm_leave_tiers t JOIN hcm_leave_types y ON y.id = t.leave_type_id WHERE y.company_id = $1`, [companyId]);
    const emps = await this.q(`SELECT e.id, e.hire_date::text AS hire, e.termination_date::text AS term,
        COALESCE((SELECT weekly_hours FROM hcm_contracts c WHERE c.employee_id = e.id AND c.start_date <= $3::date ORDER BY c.start_date DESC LIMIT 1), 40) AS weekly_hours
      FROM hcm_employees e WHERE e.company_id = $1 AND e.deleted_at IS NULL AND e.hire_date <= $3::date AND (e.termination_date IS NULL OR e.termination_date >= $2::date)`, [companyId, `${month}-01`, lastDay(month)]);
    let credited = 0; let total = new Decimal(0);
    await this.tx(async (c) => {
      for (const e of emps) for (const t of types) {
        const bal = (await c.query('SELECT COALESCE(sum(hours), 0) AS b FROM hcm_leave_ledger WHERE employee_id = $1 AND leave_type_id = $2', [e.id, t.id])).rows[0].b as string;
        const h = monthlyAccrual({ month, hire: e.hire as string, termination: e.term as string | null, tiers: tiers.filter((x) => x.leave_type_id === t.id).map((x) => ({ from_months: x.from_months as number, hours_per_month: x.hours_per_month as string })), waitingMonths: t.waiting_months as number, weeklyHours: Number(e.weekly_hours), balance: bal, cap: t.max_balance as string | null });
        if (h.lte(0)) continue;
        const r = await c.query(`INSERT INTO hcm_leave_ledger (id, company_id, employee_id, leave_type_id, entry_date, hours, kind, accrual_month, created_by) VALUES ($1,$2,$3,$4,$5,$6,'accrual',$7,$8) ON CONFLICT DO NOTHING`, [uuidv7(), companyId, e.id, t.id, lastDay(month), h.toFixed(2), month, user.id]);
        if (r.rowCount) { credited++; total = total.plus(h); }
      }
      await this.audit.record({ entity: 'hcm_leave', entityId: companyId, action: 'accrue', after: { month, entries: credited, hours: total.toFixed(2) }, companyId, actor: this.who(user) }, c);
    });
    return { month, employees: emps.length, entries: credited, hours: total.toFixed(2) };
  }
  async adjust(companyId: string, user: AuthUser, i: { employeeId: string; leaveTypeId: string; hours: string; note: string; date?: string }) {
    if (new Decimal(i.hours).isZero()) throw new BadRequestException('The adjustment cannot be zero');
    return this.tx(async (c) => {
      await this.assertEmployeeType(c, companyId, i.employeeId, i.leaveTypeId);
      const type = (await c.query('SELECT allow_negative FROM hcm_leave_types WHERE id = $1', [i.leaveTypeId])).rows[0];
      if (new Decimal(i.hours).isNeg() && !type.allow_negative) {
        const bal = (await c.query('SELECT COALESCE(sum(hours), 0) AS b FROM hcm_leave_ledger WHERE employee_id = $1 AND leave_type_id = $2', [i.employeeId, i.leaveTypeId])).rows[0].b as string;
        if (new Decimal(bal).plus(i.hours).isNeg()) throw new BadRequestException('The adjustment would make the balance negative');
      }
      const id = uuidv7();
      await c.query(`INSERT INTO hcm_leave_ledger (id, company_id, employee_id, leave_type_id, entry_date, hours, kind, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,'adjustment',$7,$8)`, [id, companyId, i.employeeId, i.leaveTypeId, i.date ?? todayIso(), new Decimal(i.hours).toFixed(2), i.note, user.id]);
      await this.audit.record({ entity: 'hcm_leave', entityId: id, action: 'adjust', after: { employeeId: i.employeeId, hours: i.hours, note: i.note }, companyId, actor: this.who(user) }, c);
      return { id };
    });
  }
  private async assertEmployeeType(db: Pick<Pool, 'query'>, companyId: string, employeeId: string, typeId: string) {
    if (!(await db.query('SELECT 1 FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [employeeId, companyId])).rowCount) throw new NotFoundException('Employee not found');
    if (!(await db.query('SELECT 1 FROM hcm_leave_types WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [typeId, companyId])).rowCount) throw new BadRequestException('Unknown leave type');
  }

  // ---- holidays -----------------------------------------------------------------------------------------
  holidays(companyId: string, year?: number) {
    return this.q(`SELECT id, holiday_date::text AS holiday_date, name FROM hcm_holidays WHERE company_id = $1 AND ($2::int IS NULL OR extract(year FROM holiday_date) = $2) ORDER BY holiday_date`, [companyId, year ?? null]);
  }
  async seedHolidays(companyId: string, user: AuthUser, year: number, region: 'US' | 'PR') {
    let n = 0;
    for (const h of holidayList(year, region)) n += (await this.pool.query('INSERT INTO hcm_holidays (id, company_id, holiday_date, name) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [uuidv7(), companyId, h.date, h.name])).rowCount ?? 0;
    await this.audit.record({ entity: 'hcm_holiday', entityId: companyId, action: 'seed', after: { year, region, added: n }, companyId, actor: this.who(user) });
    return { added: n, holidays: await this.holidays(companyId, year) };
  }
  async addHoliday(companyId: string, user: AuthUser, date: string, name: string) {
    try { await this.pool.query('INSERT INTO hcm_holidays (id, company_id, holiday_date, name) VALUES ($1,$2,$3,$4)', [uuidv7(), companyId, date, name]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('That date is already a holiday'); throw e; }
    await this.audit.record({ entity: 'hcm_holiday', entityId: companyId, action: 'create', after: { date, name }, companyId, actor: this.who(user) });
    return this.holidays(companyId, Number(date.slice(0, 4)));
  }
  async removeHoliday(companyId: string, user: AuthUser, id: string) {
    const r = await this.pool.query('DELETE FROM hcm_holidays WHERE id = $1 AND company_id = $2', [id, companyId]);
    if (!r.rowCount) throw new NotFoundException('Holiday not found');
    await this.audit.record({ entity: 'hcm_holiday', entityId: id, action: 'delete', companyId, actor: this.who(user) });
    return { ok: true };
  }

  // ---- requests -----------------------------------------------------------------------------------------
  private async dailyHours(db: Pick<Pool, 'query'>, employeeId: string, onDate: string): Promise<Decimal> {
    const w = (await db.query(`SELECT weekly_hours FROM hcm_contracts WHERE employee_id = $1 AND start_date <= $2::date ORDER BY start_date DESC LIMIT 1`, [employeeId, onDate])).rows[0]?.weekly_hours as string | undefined;
    return new Decimal(w ?? 40).div(5);
  }
  async create(companyId: string, user: AuthUser, i: { employeeId?: string; leaveTypeId: string; startDate: string; endDate: string; hours?: string; reason?: string | null }) {
    const mine = await this.myEmployee(companyId, user.id);
    const employeeId = i.employeeId ?? mine?.id;
    if (!employeeId) throw new BadRequestException('Choose the employee: your user is not linked to an employee record');
    if (employeeId !== mine?.id && !user.permissions.has('hcm.leave.manage')) throw new ForbiddenException('You can only request leave for yourself');
    if (i.endDate < i.startDate) throw new BadRequestException('The end date cannot be before the start date');
    const id = await this.tx(async (c) => {
      const e = (await c.query(`SELECT id, status, hire_date::text AS hire FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE`, [employeeId, companyId])).rows[0];
      if (!e) throw new NotFoundException('Employee not found');
      if (e.status === 'terminated') throw new BadRequestException('A terminated employee cannot request leave');
      const t = (await c.query(`SELECT id, requires_approval, allow_negative, waiting_months, status FROM hcm_leave_types WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [i.leaveTypeId, companyId])).rows[0];
      if (!t || t.status !== 'active') throw new BadRequestException('Unknown or inactive leave type');
      if (i.startDate < e.hire) throw new BadRequestException('Leave cannot start before the hire date');
      if (tenureMonths(e.hire, i.startDate) < t.waiting_months) throw new BadRequestException(`Not eligible yet: this leave type needs ${t.waiting_months} month(s) of service`);
      const hol = new Set((await c.query('SELECT holiday_date::text AS d FROM hcm_holidays WHERE company_id = $1 AND holiday_date BETWEEN $2 AND $3', [companyId, i.startDate, i.endDate])).rows.map((r) => r.d as string));
      const days = workingDays(i.startDate, i.endDate, hol);
      if (!days.length) throw new BadRequestException('The period has no working days (weekends and holidays are excluded)');
      const max = (await this.dailyHours(c, employeeId, i.startDate)).mul(days.length);
      const hours = i.hours ? new Decimal(i.hours) : max;
      if (hours.lte(0) || hours.gt(max)) throw new BadRequestException(`The hours must be between 0 and ${max.toFixed(2)} for this period`);
      if ((await c.query(`SELECT 1 FROM hcm_leave_requests WHERE employee_id = $1 AND status IN ('pending', 'approved') AND start_date <= $3 AND end_date >= $2`, [employeeId, i.startDate, i.endDate])).rowCount) throw new ConflictException('The employee already has leave in that period');
      if (!t.allow_negative) {
        const bal = (await c.query(`SELECT COALESCE(sum(hours), 0) AS b FROM hcm_leave_ledger WHERE employee_id = $1 AND leave_type_id = $2`, [employeeId, i.leaveTypeId])).rows[0].b as string;
        const pend = (await c.query(`SELECT COALESCE(sum(hours), 0) AS p FROM hcm_leave_requests WHERE employee_id = $1 AND leave_type_id = $2 AND status = 'pending'`, [employeeId, i.leaveTypeId])).rows[0].p as string;
        const avail = new Decimal(bal).minus(pend);
        if (avail.lt(hours)) throw new BadRequestException(`Insufficient balance: ${avail.toFixed(2)} hours available, ${hours.toFixed(2)} requested`);
      }
      const rid = uuidv7();
      await c.query(`INSERT INTO hcm_leave_requests (id, company_id, employee_id, leave_type_id, start_date, end_date, hours, reason, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [rid, companyId, employeeId, i.leaveTypeId, i.startDate, i.endDate, hours.toFixed(2), i.reason ?? null, user.id]);
      await this.audit.record({ entity: 'hcm_leave_request', entityId: rid, action: 'create', after: { employeeId, start: i.startDate, end: i.endDate, hours: hours.toFixed(2) }, companyId, actor: this.who(user) }, c);
      if (!t.requires_approval) await this.approveTx(c, companyId, user, rid, 'Approved automatically (no approval required)', true);
      return rid;
    });
    return this.getRequest(companyId, id);
  }
  private async approveTx(c: PoolClient, companyId: string, user: AuthUser, id: string, note: string | null, auto = false) {
    const r = (await c.query(`SELECT r.*, y.allow_negative FROM hcm_leave_requests r JOIN hcm_leave_types y ON y.id = r.leave_type_id WHERE r.id = $1 AND r.company_id = $2 FOR UPDATE OF r`, [id, companyId])).rows[0];
    if (!auto) {
      const mine = await this.myEmployee(companyId, user.id);
      if (mine && mine.id === r.employee_id) throw new ForbiddenException('You cannot approve your own leave');
    }
    if (!r.allow_negative) {
      const bal = (await c.query('SELECT COALESCE(sum(hours), 0) AS b FROM hcm_leave_ledger WHERE employee_id = $1 AND leave_type_id = $2', [r.employee_id, r.leave_type_id])).rows[0].b as string;
      if (new Decimal(bal).lt(r.hours)) throw new BadRequestException(`Insufficient balance: ${new Decimal(bal).toFixed(2)} hours available`);
    }
    await c.query(`UPDATE hcm_leave_requests SET status = 'approved', decided_by = $2, decided_at = now(), decision_note = $3, version = version + 1 WHERE id = $1`, [id, user.id, note]);
    await c.query(`INSERT INTO hcm_leave_ledger (id, company_id, employee_id, leave_type_id, entry_date, hours, kind, request_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,'request',$7,$8,$9)`, [uuidv7(), companyId, r.employee_id, r.leave_type_id, r.start_date, new Decimal(r.hours).neg().toFixed(2), id, note, user.id]);
    await this.audit.record({ entity: 'hcm_leave_request', entityId: id, action: 'approve', after: { hours: r.hours }, companyId, actor: this.who(user) }, c);
  }
  async decide(companyId: string, user: AuthUser, id: string, i: { approve: boolean; note?: string | null; version: number }) {
    await this.tx(async (c) => {
      const r = (await c.query('SELECT status, version FROM hcm_leave_requests WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId])).rows[0];
      if (!r) throw new NotFoundException('Leave request not found');
      if (r.version !== i.version) throw new ConflictException('The request was changed by someone else; reload and retry');
      if (r.status !== 'pending') throw new ConflictException(`The request is already ${r.status}`);
      if (i.approve) return this.approveTx(c, companyId, user, id, i.note ?? null);
      const mine = await this.myEmployee(companyId, user.id);
      const emp = (await c.query('SELECT employee_id FROM hcm_leave_requests WHERE id = $1', [id])).rows[0].employee_id;
      if (mine?.id === emp) throw new ForbiddenException('You cannot decide your own leave; cancel it instead');
      await c.query(`UPDATE hcm_leave_requests SET status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3, version = version + 1 WHERE id = $1`, [id, user.id, i.note ?? null]);
      await this.audit.record({ entity: 'hcm_leave_request', entityId: id, action: 'reject', after: { note: i.note ?? null }, companyId, actor: this.who(user) }, c);
    });
    return this.getRequest(companyId, id);
  }
  async cancel(companyId: string, user: AuthUser, id: string) {
    await this.tx(async (c) => {
      const r = (await c.query('SELECT * FROM hcm_leave_requests WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId])).rows[0];
      if (!r) throw new NotFoundException('Leave request not found');
      const mine = await this.myEmployee(companyId, user.id); const manage = user.permissions.has('hcm.leave.manage');
      if (!manage && mine?.id !== r.employee_id) throw new ForbiddenException('You can only cancel your own requests');
      if (r.status === 'cancelled' || r.status === 'rejected') throw new ConflictException(`The request is already ${r.status}`);
      const start = r.start_date instanceof Date ? r.start_date.toISOString().slice(0, 10) : String(r.start_date).slice(0, 10);
      if (r.status === 'approved') {
        if (start <= todayIso() && !manage) throw new ForbiddenException('Leave that has already started can only be cancelled by an HR manager');
        await c.query(`INSERT INTO hcm_leave_ledger (id, company_id, employee_id, leave_type_id, entry_date, hours, kind, request_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,'reversal',$7,$8,$9)`, [uuidv7(), companyId, r.employee_id, r.leave_type_id, todayIso(), r.hours, id, 'Leave cancelled', user.id]);
      }
      await c.query(`UPDATE hcm_leave_requests SET status = 'cancelled', version = version + 1 WHERE id = $1`, [id]);
      await this.audit.record({ entity: 'hcm_leave_request', entityId: id, action: 'cancel', companyId, actor: this.who(user) }, c);
    });
    return this.getRequest(companyId, id);
  }
  private static readonly REQ_SELECT = `r.id, r.employee_id, (e.first_name || ' ' || e.last_name) AS employee_name, e.employee_number, r.leave_type_id, y.code AS leave_code, y.name AS leave_name, r.start_date::text AS start_date, r.end_date::text AS end_date, r.hours, r.status, r.reason, r.decision_note, r.decided_at, r.version, r.created_at`;
  async getRequest(companyId: string, id: string) {
    const r = (await this.q(`SELECT ${LeaveService.REQ_SELECT} FROM hcm_leave_requests r JOIN hcm_employees e ON e.id = r.employee_id JOIN hcm_leave_types y ON y.id = r.leave_type_id WHERE r.id = $1 AND r.company_id = $2`, [id, companyId]))[0];
    if (!r) throw new NotFoundException('Leave request not found');
    return r;
  }
  requests(companyId: string, f: { status?: string; employeeId?: string; from?: string; to?: string }) {
    return this.q(`SELECT ${LeaveService.REQ_SELECT} FROM hcm_leave_requests r JOIN hcm_employees e ON e.id = r.employee_id JOIN hcm_leave_types y ON y.id = r.leave_type_id
      WHERE r.company_id = $1 AND ($2::text IS NULL OR r.status = $2) AND ($3::uuid IS NULL OR r.employee_id = $3) AND ($4::date IS NULL OR r.end_date >= $4) AND ($5::date IS NULL OR r.start_date <= $5) ORDER BY r.start_date DESC, r.created_at DESC LIMIT 500`,
    [companyId, f.status ?? null, f.employeeId ?? null, f.from ?? null, f.to ?? null]);
  }
  /** Who is away when: approved leave overlapping the window, with the holidays in it. */
  async calendar(companyId: string, from: string, to: string) {
    const leave = await this.requests(companyId, { status: 'approved', from, to });
    return { leave, holidays: (await this.holidays(companyId)).filter((h) => (h.holiday_date as string) >= from && (h.holiday_date as string) <= to) };
  }
}
