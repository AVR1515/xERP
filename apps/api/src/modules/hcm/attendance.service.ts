import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { addDays } from './hcm-rules';
import { LeaveService } from './leave.service';
import { minutesBetween, weeklyOvertime, workingDays } from './time-rules';

type Row = Record<string, unknown>;
export interface ShiftInput { code: string; name: string; startTime: string; endTime: string; breakMinutes?: number; days?: number[]; status?: 'active' | 'inactive' }
const GRACE_MIN = 5;
const hhmm = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

@Injectable()
export class AttendanceService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly leave: LeaveService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows as Row[]); }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }
  private async tz(companyId: string) { return ((await this.q('SELECT timezone FROM org_companies WHERE id = $1', [companyId]))[0]?.timezone as string | undefined) ?? 'UTC'; }

  // ---- shifts ---------------------------------------------------------------------------------------------
  shifts(companyId: string) {
    return this.q(`SELECT id, code, name, to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time, break_minutes, days, status, version FROM hcm_shifts WHERE company_id = $1 AND deleted_at IS NULL ORDER BY lower(code)`, [companyId]);
  }
  private checkShift(i: { startTime: string; endTime: string; breakMinutes?: number }) {
    const len = hhmm(i.endTime) - hhmm(i.startTime);
    if (len <= 0) throw new BadRequestException('A shift must end after it starts on the same day (split overnight shifts in two)');
    if ((i.breakMinutes ?? 0) >= len) throw new BadRequestException('The break is longer than the shift');
  }
  async createShift(companyId: string, user: AuthUser, i: ShiftInput) {
    this.checkShift(i); const id = uuidv7();
    try { await this.pool.query('INSERT INTO hcm_shifts (id, company_id, code, name, start_time, end_time, break_minutes, days) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, i.code, i.name, i.startTime, i.endTime, i.breakMinutes ?? 0, [...new Set(i.days ?? [1, 2, 3, 4, 5])].sort()]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A shift with that code already exists'); throw e; }
    await this.audit.record({ entity: 'hcm_shift', entityId: id, action: 'create', after: { code: i.code }, companyId, actor: this.who(user) });
    return (await this.shifts(companyId)).find((s) => s.id === id);
  }
  async updateShift(companyId: string, user: AuthUser, id: string, i: Partial<ShiftInput> & { version: number }) {
    const cur = (await this.shifts(companyId)).find((s) => s.id === id); if (!cur) throw new NotFoundException('Shift not found');
    if (cur.version !== i.version) throw new ConflictException('The shift was changed by someone else; reload and retry');
    const m = { startTime: i.startTime ?? (cur.start_time as string), endTime: i.endTime ?? (cur.end_time as string), breakMinutes: i.breakMinutes ?? (cur.break_minutes as number) }; this.checkShift(m);
    try { await this.pool.query('UPDATE hcm_shifts SET code=$2, name=$3, start_time=$4, end_time=$5, break_minutes=$6, days=$7, status=$8, version=version+1 WHERE id=$1', [id, i.code ?? cur.code, i.name ?? cur.name, m.startTime, m.endTime, m.breakMinutes, i.days ? [...new Set(i.days)].sort() : cur.days, i.status ?? cur.status]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A shift with that code already exists'); throw e; }
    await this.audit.record({ entity: 'hcm_shift', entityId: id, action: 'update', after: { ...i }, companyId, actor: this.who(user) });
    return (await this.shifts(companyId)).find((s) => s.id === id);
  }
  async assign(companyId: string, user: AuthUser, i: { employeeId: string; shiftId: string; fromDate: string }) {
    if (!(await this.q(`SELECT 1 FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND status <> 'terminated'`, [i.employeeId, companyId])).length) throw new BadRequestException('Unknown or terminated employee');
    if (!(await this.q(`SELECT 1 FROM hcm_shifts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND status = 'active'`, [i.shiftId, companyId])).length) throw new BadRequestException('Unknown or inactive shift');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const last = (await c.query(`SELECT id, from_date::text AS from_date FROM hcm_shift_assignments WHERE employee_id = $1 AND to_date IS NULL ORDER BY from_date DESC LIMIT 1 FOR UPDATE`, [i.employeeId])).rows[0];
      if (last && i.fromDate <= last.from_date) throw new BadRequestException(`The new assignment must start after the current one (${last.from_date})`);
      if (last) await c.query('UPDATE hcm_shift_assignments SET to_date = $2 WHERE id = $1', [last.id, addDays(i.fromDate, -1)]);
      const id = uuidv7();
      await c.query('INSERT INTO hcm_shift_assignments (id, company_id, employee_id, shift_id, from_date) VALUES ($1,$2,$3,$4,$5)', [id, companyId, i.employeeId, i.shiftId, i.fromDate]);
      await this.audit.record({ entity: 'hcm_shift_assignment', entityId: id, action: 'assign', after: i, companyId, actor: this.who(user) }, c);
      await c.query('COMMIT'); return { id };
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }
  assignments(companyId: string, employeeId: string) {
    return this.q(`SELECT a.id, a.shift_id, s.code, s.name, a.from_date::text AS from_date, a.to_date::text AS to_date FROM hcm_shift_assignments a JOIN hcm_shifts s ON s.id = a.shift_id WHERE a.company_id = $1 AND a.employee_id = $2 ORDER BY a.from_date DESC`, [companyId, employeeId]);
  }

  // ---- clock and time entries -------------------------------------------------------------------------------
  async clockIn(companyId: string, user: AuthUser, note?: string | null) {
    const me = await this.leave.myEmployee(companyId, user.id);
    if (!me) throw new BadRequestException('Your user is not linked to an employee record');
    if (me.status !== 'active') throw new BadRequestException('Only active employees can clock in');
    const tz = await this.tz(companyId); const id = uuidv7();
    try { await this.pool.query(`INSERT INTO hcm_time_entries (id, company_id, employee_id, work_date, clock_in, note, created_by) VALUES ($1,$2,$3,(now() AT TIME ZONE $4)::date, now(), $5, $6)`, [id, companyId, me.id, tz, note ?? null, user.id]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('You are already clocked in'); throw e; }
    return this.entry(companyId, id);
  }
  async clockOut(companyId: string, user: AuthUser, breakMinutes = 0) {
    const me = await this.leave.myEmployee(companyId, user.id);
    if (!me) throw new BadRequestException('Your user is not linked to an employee record');
    const open = (await this.q('SELECT id, clock_in FROM hcm_time_entries WHERE employee_id = $1 AND clock_out IS NULL AND deleted_at IS NULL', [me.id]))[0];
    if (!open) throw new ConflictException('You are not clocked in');
    const mins = minutesBetween(open.clock_in as Date, new Date());
    if (mins > 24 * 60) throw new BadRequestException('This entry has been open for more than 24 hours: ask an HR manager to correct it');
    if (breakMinutes >= Math.max(mins, 1)) throw new BadRequestException('The break is longer than the time worked');
    await this.pool.query('UPDATE hcm_time_entries SET clock_out = GREATEST(now(), clock_in + interval \'1 second\'), break_minutes = $2 WHERE id = $1', [open.id, breakMinutes]);
    return this.entry(companyId, open.id as string);
  }
  private ENTRY = `t.id, t.employee_id, (e.first_name || ' ' || e.last_name) AS employee_name, t.work_date::text AS work_date, t.clock_in, t.clock_out, t.break_minutes, t.source, t.note,
    CASE WHEN t.clock_out IS NULL THEN NULL ELSE GREATEST(0, (extract(epoch FROM (t.clock_out - t.clock_in)) / 60)::int - t.break_minutes) END AS minutes`;
  async entry(companyId: string, id: string) {
    const r = (await this.q(`SELECT ${this.ENTRY} FROM hcm_time_entries t JOIN hcm_employees e ON e.id = t.employee_id WHERE t.id = $1 AND t.company_id = $2 AND t.deleted_at IS NULL`, [id, companyId]))[0];
    if (!r) throw new NotFoundException('Time entry not found');
    return r;
  }
  async myStatus(companyId: string, user: AuthUser) {
    const me = await this.leave.myEmployee(companyId, user.id);
    if (!me) return { linked: false, open: null };
    const open = (await this.q(`SELECT ${this.ENTRY} FROM hcm_time_entries t JOIN hcm_employees e ON e.id = t.employee_id WHERE t.employee_id = $1 AND t.clock_out IS NULL AND t.deleted_at IS NULL`, [me.id]))[0] ?? null;
    return { linked: true, employeeId: me.id, open };
  }
  /** Who is clocked in right now. */
  now(companyId: string) {
    return this.q(`SELECT ${this.ENTRY} FROM hcm_time_entries t JOIN hcm_employees e ON e.id = t.employee_id WHERE t.company_id = $1 AND t.clock_out IS NULL AND t.deleted_at IS NULL ORDER BY t.clock_in`, [companyId]);
  }
  private async assertNoOverlap(companyId: string, employeeId: string, a: Date, b: Date | null, exceptId?: string) {
    const r = await this.q(`SELECT 1 FROM hcm_time_entries WHERE employee_id = $1 AND company_id = $2 AND deleted_at IS NULL AND ($5::uuid IS NULL OR id <> $5) AND clock_in < COALESCE($4::timestamptz, 'infinity') AND COALESCE(clock_out, 'infinity') > $3::timestamptz`, [employeeId, companyId, a.toISOString(), b?.toISOString() ?? null, exceptId ?? null]);
    if (r.length) throw new ConflictException('The entry overlaps another time entry of this employee');
  }
  async addEntry(companyId: string, user: AuthUser, i: { employeeId: string; clockIn: string; clockOut: string; breakMinutes?: number; note?: string | null }) {
    const a = new Date(i.clockIn); const b = new Date(i.clockOut);
    if (b <= a) throw new BadRequestException('Clock-out must be after clock-in');
    if (minutesBetween(a, b) > 24 * 60) throw new BadRequestException('An entry cannot span more than 24 hours');
    if ((i.breakMinutes ?? 0) >= minutesBetween(a, b) ) throw new BadRequestException('The break is longer than the time worked');
    if (b.getTime() > Date.now() + 60_000) throw new BadRequestException('Time entries cannot be in the future');
    if (!(await this.q(`SELECT 1 FROM hcm_employees WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [i.employeeId, companyId])).length) throw new BadRequestException('Unknown employee');
    await this.assertNoOverlap(companyId, i.employeeId, a, b);
    const tz = await this.tz(companyId); const id = uuidv7();
    await this.pool.query(`INSERT INTO hcm_time_entries (id, company_id, employee_id, work_date, clock_in, clock_out, break_minutes, source, note, created_by) VALUES ($1,$2,$3,($4::timestamptz AT TIME ZONE $5)::date,$4,$6,$7,'manual',$8,$9)`, [id, companyId, i.employeeId, a.toISOString(), tz, b.toISOString(), i.breakMinutes ?? 0, i.note ?? null, user.id]);
    await this.audit.record({ entity: 'hcm_time_entry', entityId: id, action: 'manual_entry', after: { employeeId: i.employeeId, clockIn: i.clockIn, clockOut: i.clockOut, note: i.note ?? null }, companyId, actor: this.who(user) });
    return this.entry(companyId, id);
  }
  async updateEntry(companyId: string, user: AuthUser, id: string, i: { clockIn?: string; clockOut?: string; breakMinutes?: number; note?: string | null }) {
    const cur = await this.entry(companyId, id);
    const a = i.clockIn ? new Date(i.clockIn) : (cur.clock_in as Date); const b = i.clockOut ? new Date(i.clockOut) : (cur.clock_out as Date | null);
    if (b && b <= a) throw new BadRequestException('Clock-out must be after clock-in');
    if (b && minutesBetween(a, b) > 24 * 60) throw new BadRequestException('An entry cannot span more than 24 hours');
    if (b && (i.breakMinutes ?? (cur.break_minutes as number)) >= minutesBetween(a, b)) throw new BadRequestException('The break is longer than the time worked');
    await this.assertNoOverlap(companyId, cur.employee_id as string, a, b, id);
    const tz = await this.tz(companyId);
    await this.pool.query(`UPDATE hcm_time_entries SET clock_in = $2, clock_out = $3, break_minutes = $4, note = $5, work_date = ($2::timestamptz AT TIME ZONE $6)::date WHERE id = $1`, [id, a.toISOString(), b?.toISOString() ?? null, i.breakMinutes ?? cur.break_minutes, i.note !== undefined ? i.note : cur.note, tz]);
    await this.audit.record({ entity: 'hcm_time_entry', entityId: id, action: 'correct', before: { clockIn: cur.clock_in, clockOut: cur.clock_out, breakMinutes: cur.break_minutes }, after: { ...i }, companyId, actor: this.who(user) });
    return this.entry(companyId, id);
  }
  async removeEntry(companyId: string, user: AuthUser, id: string) {
    const r = await this.pool.query('UPDATE hcm_time_entries SET deleted_at = now() WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]);
    if (!r.rowCount) throw new NotFoundException('Time entry not found');
    await this.audit.record({ entity: 'hcm_time_entry', entityId: id, action: 'delete', companyId, actor: this.who(user) });
    return { ok: true };
  }

  // ---- timesheet ---------------------------------------------------------------------------------------------
  /** Daily and weekly hours of one employee: worked, scheduled (shift minus holidays and approved leave), lateness, FLSA overtime for non-exempt staff. */
  async timesheet(companyId: string, user: AuthUser, employeeId: string, from: string, to: string) {
    if (to < from) throw new BadRequestException('The end date cannot be before the start date');
    if (Date.parse(to) - Date.parse(from) > 93 * 86_400_000) throw new BadRequestException('The period cannot exceed 93 days');
    const mine = await this.leave.myEmployee(companyId, user.id);
    if (mine?.id !== employeeId && !user.permissions.has('hcm.attendance.read')) throw new ForbiddenException('You can only view your own timesheet');
    const emp = (await this.q(`SELECT e.id, (e.first_name || ' ' || e.last_name) AS name, e.employee_number, COALESCE((SELECT flsa_exempt FROM hcm_contracts c WHERE c.employee_id = e.id AND c.start_date <= $3::date ORDER BY c.start_date DESC LIMIT 1), false) AS exempt
      FROM hcm_employees e WHERE e.id = $1 AND e.company_id = $2 AND e.deleted_at IS NULL`, [employeeId, companyId, to]))[0];
    if (!emp) throw new NotFoundException('Employee not found');
    const tz = await this.tz(companyId);
    const entries = await this.q(`SELECT ${this.ENTRY}, to_char(t.clock_in AT TIME ZONE $4, 'HH24:MI') AS local_in FROM hcm_time_entries t JOIN hcm_employees e ON e.id = t.employee_id WHERE t.employee_id = $1 AND t.company_id = $2 AND t.deleted_at IS NULL AND t.work_date BETWEEN $3 AND $5 ORDER BY t.clock_in`, [employeeId, companyId, from, tz, to]);
    const assigns = await this.q(`SELECT a.from_date::text AS from_date, a.to_date::text AS to_date, to_char(s.start_time, 'HH24:MI') AS start_time, to_char(s.end_time, 'HH24:MI') AS end_time, s.break_minutes, s.days FROM hcm_shift_assignments a JOIN hcm_shifts s ON s.id = a.shift_id WHERE a.employee_id = $1 AND a.from_date <= $3 AND (a.to_date IS NULL OR a.to_date >= $2)`, [employeeId, from, to]);
    const hol = new Set((await this.leave.holidays(companyId)).map((h) => h.holiday_date as string));
    const leaveReqs = await this.leave.requests(companyId, { status: 'approved', employeeId, from, to });
    const leaveDays = new Map<string, number>(); // date → leave minutes
    for (const r of leaveReqs) { const days = workingDays(r.start_date as string, r.end_date as string, hol); const per = days.length ? new Decimal(r.hours as string).div(days.length).mul(60).round().toNumber() : 0; for (const d of days) leaveDays.set(d, (leaveDays.get(d) ?? 0) + per); }
    const worked: Record<string, number> = {}; const firstIn = new Map<string, string>();
    for (const e of entries) if (e.minutes !== null) { const d = e.work_date as string; worked[d] = (worked[d] ?? 0) + (e.minutes as number); if (!firstIn.has(d)) firstIn.set(d, e.local_in as string); }
    const days: { date: string; scheduledMinutes: number; workedMinutes: number; leaveMinutes: number; holiday: boolean; lateMinutes: number; absent: boolean }[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
      const a = assigns.find((x) => (x.from_date as string) <= d && (!x.to_date || (x.to_date as string) >= d));
      const isHoliday = hol.has(d);
      const scheduled = a && !isHoliday && (a.days as number[]).includes(dow) ? hhmm(a.end_time as string) - hhmm(a.start_time as string) - (a.break_minutes as number) : 0;
      const w = worked[d] ?? 0; const leaveMin = leaveDays.get(d) ?? 0;
      const late = a && scheduled > 0 && firstIn.has(d) ? Math.max(0, hhmm(firstIn.get(d)!) - hhmm(a.start_time as string)) : 0;
      days.push({ date: d, scheduledMinutes: scheduled, workedMinutes: w, leaveMinutes: leaveMin, holiday: isHoliday, lateMinutes: late > GRACE_MIN ? late : 0, absent: scheduled > 0 && w === 0 && leaveMin === 0 && d < new Date().toISOString().slice(0, 10) });
    }
    const weeks = weeklyOvertime(worked, !!emp.exempt);
    const sum = (k: 'scheduledMinutes' | 'workedMinutes' | 'leaveMinutes') => days.reduce((n, x) => n + x[k], 0);
    return { employee: { id: emp.id, name: emp.name, employeeNumber: emp.employee_number, exempt: emp.exempt }, from, to, days, weeks, entries,
      totals: { scheduledMinutes: sum('scheduledMinutes'), workedMinutes: sum('workedMinutes'), leaveMinutes: sum('leaveMinutes'), overtimeMinutes: weeks.reduce((n, w) => n + w.overtime, 0), lateDays: days.filter((x) => x.lateMinutes > 0).length, absentDays: days.filter((x) => x.absent).length } };
  }
}
