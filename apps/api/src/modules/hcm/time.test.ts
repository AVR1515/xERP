import type { INestApplication } from '@nestjs/common';
import Decimal from 'decimal.js';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { easter, holidays, monthlyAccrual, rateFor, tenureMonths, weekStart, weeklyOvertime, workingDays } from './time-rules';

const tiers = [{ from_months: 0, hours_per_month: '6.67' }, { from_months: 60, hours_per_month: '10' }];

describe('time rules', () => {
  it('counts completed months of service', () => {
    expect(tenureMonths('2026-01-15', '2026-03-14')).toBe(1); expect(tenureMonths('2026-01-15', '2026-03-15')).toBe(2);
    expect(tenureMonths('2026-01-31', '2026-02-28')).toBe(1); expect(tenureMonths('2026-01-31', '2026-02-27')).toBe(0); expect(tenureMonths('2026-05-01', '2026-04-01')).toBe(0);
  });
  it('picks the accrual tier by tenure', () => {
    expect(rateFor(tiers, 0).toString()).toBe('6.67'); expect(rateFor(tiers, 59).toString()).toBe('6.67'); expect(rateFor(tiers, 60).toString()).toBe('10'); expect(rateFor([], 12).toString()).toBe('0');
  });
  it('accrues monthly hours: prorated, part-time, waiting period, cap, termination', () => {
    const base = { month: '2026-01', hire: '2025-01-01', tiers, waitingMonths: 0, weeklyHours: 40, balance: 0 };
    expect(monthlyAccrual(base).toString()).toBe('6.67');
    expect(monthlyAccrual({ ...base, hire: '2026-01-16' }).toString()).toBe('3.44'); // 16 of 31 days: 3.4426 → 3.44
    expect(monthlyAccrual({ ...base, weeklyHours: 20 }).toString()).toBe('3.34'); // 3.335 → half-even 3.34
    expect(monthlyAccrual({ ...base, hire: '2026-02-01' }).toString()).toBe('0');
    expect(monthlyAccrual({ ...base, hire: '2025-12-15', waitingMonths: 3 }).toString()).toBe('0');
    expect(monthlyAccrual({ ...base, balance: 85, cap: 90 }).toString()).toBe('5'); expect(monthlyAccrual({ ...base, balance: 90, cap: 90 }).toString()).toBe('0'); expect(monthlyAccrual({ ...base, balance: 120, cap: 90 }).toString()).toBe('0');
    expect(monthlyAccrual({ ...base, termination: '2026-01-10' }).toString()).toBe('2.15'); // 10 of 31 days
    expect(monthlyAccrual({ ...base, termination: '2025-12-31' }).toString()).toBe('0');
    expect(monthlyAccrual({ ...base, weeklyHours: 60 }).toString()).toBe('6.67'); // never above a full-time week
  });
  it('counts working days, skipping weekends and holidays', () => {
    expect(workingDays('2026-03-02', '2026-03-08', new Set())).toHaveLength(5);
    expect(workingDays('2026-03-02', '2026-03-08', new Set(['2026-03-04']))).toEqual(['2026-03-02', '2026-03-03', '2026-03-05', '2026-03-06']);
    expect(workingDays('2026-03-07', '2026-03-08', new Set())).toEqual([]);
  });
  it('computes holidays, including Easter-based ones', () => {
    expect(easter(2026)).toBe('2026-04-05'); expect(easter(2024)).toBe('2024-03-31'); expect(easter(2025)).toBe('2025-04-20');
    const us = Object.fromEntries(holidays(2026, 'US').map((h) => [h.name, h.date]));
    expect(us['Martin Luther King Jr. Day']).toBe('2026-01-19'); expect(us['Memorial Day']).toBe('2026-05-25'); expect(us['Labor Day']).toBe('2026-09-07'); expect(us.Thanksgiving).toBe('2026-11-26'); expect(us['Christmas Day']).toBe('2026-12-25');
    expect(holidays(2026, 'US')).toHaveLength(11);
    const pr = Object.fromEntries(holidays(2026, 'PR').map((h) => [h.name, h.date]));
    expect(pr['Good Friday']).toBe('2026-04-03'); expect(pr['Three Kings Day']).toBe('2026-01-06'); expect(holidays(2026, 'PR')).toHaveLength(16);
  });
  it('splits weekly overtime at 40 hours for non-exempt staff only', () => {
    const days = { '2026-06-01': 600, '2026-06-02': 600, '2026-06-03': 600, '2026-06-04': 600, '2026-06-08': 480 };
    expect(weeklyOvertime(days, false)).toEqual([{ week: '2026-06-01', worked: 2400, regular: 2400, overtime: 0 }, { week: '2026-06-08', worked: 480, regular: 480, overtime: 0 }]);
    expect(weeklyOvertime({ ...days, '2026-06-05': 60 }, false)[0]).toMatchObject({ regular: 2400, overtime: 60 });
    expect(weeklyOvertime({ ...days, '2026-06-05': 60 }, true)[0]).toMatchObject({ overtime: 0 });
    expect(weekStart('2026-06-07')).toBe('2026-06-01'); expect(weekStart('2026-06-08')).toBe('2026-06-08');
  });
});

const iso = (d: Date) => d.toISOString().slice(0, 10);
const nextMonday = (afterDays: number) => { const d = new Date(Date.now() + afterDays * 86_400_000); d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7 || 7)); return iso(d); };
const plus = (d: string, n: number) => iso(new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000));

describe('leave and attendance API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, empTok: string, apprTok: string, c1: string, c2: string, empId: string, apprEmpId: string, newEmpId: string, vac: string, sick: string, unpaid: string, auto: string, wait: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const monthsFrom = (from: string, n: number) => Array.from({ length: n }, (_, i) => { const d = new Date(`${from}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + i); return d.toISOString().slice(0, 7); });
  const bal = async (id: string, code: string) => Number(((await api('get', `hcm/leave/employees/${id}/balances`).expect(200)).body.find((b: { code: string }) => b.code === code)).balance);

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await ctx.pool.query(`UPDATE org_companies SET timezone = 'UTC'`);
    const mkRole = async (code: string, perms: string[]) => { const r = (await http().post('/api/v1/iam/roles').set(h).send({ code, name: code }).expect(201)).body.id; await http().put(`/api/v1/iam/roles/${r}/permissions`).set(h).send({ permissions: perms }).expect(200); return r as string; };
    const mkUser = async (email: string, role: string) => { const u = (await http().post('/api/v1/iam/users').set(h).send({ email, fullName: email, password: 'Time-Pass-123456' }).expect(201)).body.id; await http().put(`/api/v1/iam/users/${u}/roles`).set(h).send({ roleIds: [role] }).expect(200); const t = (await http().post('/api/v1/auth/login').send({ email, password: 'Time-Pass-123456' }).expect(201)).body.accessToken; return { id: u as string, token: t as string }; };
    const empRole = await mkRole('emp_self', ['hcm.leave.read', 'hcm.leave.request', 'hcm.attendance.clock']);
    const apprRole = await mkRole('approver', ['hcm.leave.read', 'hcm.leave.request', 'hcm.leave.approve', 'hcm.attendance.clock', 'hcm.attendance.read']);
    const eu = await mkUser('emp@x.local', empRole); const au = await mkUser('appr@x.local', apprRole); empTok = eu.token; apprTok = au.token;
    const hire = (firstName: string, hireDate: string, userId: string | null, exempt = false) => api('post', 'hcm/employees', { firstName, lastName: 'Test', hireDate, ...(userId ? { userId } : {}), contract: { payType: 'hourly', baseAmount: '20', payFrequency: 'weekly', startDate: hireDate, flsaExempt: exempt } }).expect(201).then((r) => r.body.id as string);
    empId = await hire('Eva', '2025-01-01', eu.id); apprEmpId = await hire('Max', '2025-01-01', au.id); newEmpId = await hire('Newbie', iso(new Date()), null);
  });
  afterAll(async () => { await ctx.close(); });

  it('seeds a starter policy and keeps types and tiers consistent', async () => {
    const s = (await api('post', 'hcm/leave/types/seed').expect(201)).body; expect(s.created).toBe(3);
    expect((await api('post', 'hcm/leave/types/seed').expect(201)).body.created).toBe(0);
    const t = s.types as { id: string; code: string; tiers: unknown[]; version: number }[]; vac = t.find((x) => x.code === 'VAC')!.id; sick = t.find((x) => x.code === 'SICK')!.id; unpaid = t.find((x) => x.code === 'UNPAID')!.id;
    expect(t.find((x) => x.code === 'VAC')!.tiers).toHaveLength(2);
    await api('post', 'hcm/leave/types', { code: 'bad', name: 'Bad', tiers: [{ fromMonths: 3, hoursPerMonth: '5' }] }).expect(400); // no tier at month 0
    await api('post', 'hcm/leave/types', { code: 'vac', name: 'Dup' }).expect(409);
    await api('post', 'hcm/leave/types', { code: 'bad2', name: 'Bad', maxBalance: '10', carryoverMax: '20', tiers: [{ fromMonths: 0, hoursPerMonth: '1' }] }).expect(400);
    auto = (await api('post', 'hcm/leave/types', { code: 'BDAY', name: 'Birthday', accrues: false, requiresApproval: false, allowNegative: true }).expect(201)).body.id;
    wait = (await api('post', 'hcm/leave/types', { code: 'SAB', name: 'Sabbatical', accrues: false, allowNegative: true, waitingMonths: 6 }).expect(201)).body.id;
    const v = t.find((x) => x.code === 'VAC')!; await api('put', `hcm/leave/types/${vac}`, { name: 'Vacation days', version: v.version }).expect(200); await api('put', `hcm/leave/types/${vac}`, { name: 'Stale', version: v.version }).expect(409);
  });

  it('accrues once per month, prorates, caps, and refuses unfinished months', async () => {
    await api('post', 'hcm/leave/accrue', { month: iso(new Date()).slice(0, 7) }).expect(400);
    await api('post', 'hcm/leave/accrue', { month: '2025-13' }).expect(400);
    const first = (await api('post', 'hcm/leave/accrue', { month: '2025-01' }).expect(201)).body; expect(first).toMatchObject({ employees: 2, entries: 4 }); // 2 employees × (VAC, SICK)
    expect((await api('post', 'hcm/leave/accrue', { month: '2025-01' }).expect(201)).body.entries).toBe(0); // idempotent
    for (const m of monthsFrom('2025-02', 12)) await api('post', 'hcm/leave/accrue', { month: m }).expect(201); // through 2026-01
    expect(await bal(empId, 'VAC')).toBeCloseTo(13 * 6.67, 2); expect(await bal(empId, 'SICK')).toBe(96); // 13 × 8 = 104, capped at 96
    expect(await bal(newEmpId, 'VAC')).toBe(0);
    const ledger = (await api('get', `hcm/leave/employees/${empId}/ledger?leaveTypeId=${sick}`).expect(200)).body;
    expect(ledger[0]).toMatchObject({ kind: 'accrual', accrual_month: '2025-12', hours: '8.00' }); // January found the balance at the cap: nothing to credit, no entry
    await expect(ctx.pool.query(`UPDATE hcm_leave_ledger SET hours = 1`)).rejects.toThrow(/append-only/);
    await expect(ctx.pool.query(`DELETE FROM hcm_leave_ledger`)).rejects.toThrow(/append-only/);
  });

  it('adjusts balances without going negative on types that forbid it', async () => {
    await api('post', 'hcm/leave/adjustments', { employeeId: empId, leaveTypeId: sick, hours: '-500', note: 'Too much' }).expect(400);
    await api('post', 'hcm/leave/adjustments', { employeeId: empId, leaveTypeId: sick, hours: '0', note: 'Nothing' }).expect(400);
    await api('post', 'hcm/leave/adjustments', { employeeId: empId, leaveTypeId: sick, hours: '-6', note: 'Correction' }).expect(201);
    expect(await bal(empId, 'SICK')).toBe(90);
    await api('post', 'hcm/leave/adjustments', { employeeId: empId, leaveTypeId: sick, hours: '-6', note: 'x' }, empTok).expect(403);
  });

  it('requests leave: working days, holidays, eligibility, overlaps and balance', async () => {
    const mon = nextMonday(30); const wed = plus(mon, 2); const fri = plus(mon, 4);
    await api('post', 'hcm/leave/holidays', { date: wed, name: 'Company day' }).expect(201); await api('post', 'hcm/leave/holidays', { date: wed, name: 'Dup' }).expect(409);
    const r = (await api('post', 'hcm/leave/requests', { leaveTypeId: vac, startDate: mon, endDate: fri, reason: 'Trip' }, empTok).expect(201)).body;
    expect(r).toMatchObject({ status: 'pending', hours: '32.00', employee_name: 'Eva Test' }); // Wednesday is a holiday: 4 days × 8h
    const b = (await api('get', `hcm/leave/employees/${empId}/balances`).expect(200)).body.find((x: { code: string }) => x.code === 'VAC'); expect(Number(b.pending)).toBe(32); expect(Number(b.available)).toBeCloseTo(13 * 6.67 - 32, 2);
    await api('post', 'hcm/leave/requests', { leaveTypeId: vac, startDate: plus(mon, 1), endDate: plus(mon, 1) }, empTok).expect(409); // overlap
    await api('post', 'hcm/leave/requests', { leaveTypeId: vac, startDate: plus(mon, 5), endDate: plus(mon, 6) }, empTok).expect(400); // weekend only
    await api('post', 'hcm/leave/requests', { leaveTypeId: vac, startDate: plus(mon, 14), endDate: plus(mon, 90) }, empTok).expect(400); // more than the balance
    await api('post', 'hcm/leave/requests', { leaveTypeId: vac, startDate: plus(mon, 14), endDate: plus(mon, 14), hours: '9' }, empTok).expect(400); // more than a day
    await api('post', 'hcm/leave/requests', { leaveTypeId: vac, startDate: '2024-06-03', endDate: '2024-06-03' }, empTok).expect(400); // before hire
    await api('post', 'hcm/leave/requests', { employeeId: apprEmpId, leaveTypeId: vac, startDate: plus(mon, 14), endDate: plus(mon, 14) }, empTok).expect(403); // for somebody else
    await api('post', 'hcm/leave/requests', { employeeId: newEmpId, leaveTypeId: wait, startDate: plus(mon, 14), endDate: plus(mon, 14) }).expect(400); // waiting period
    // half day
    const half = (await api('post', 'hcm/leave/requests', { leaveTypeId: vac, startDate: plus(mon, 14), endDate: plus(mon, 14), hours: '4' }, empTok).expect(201)).body; expect(half.hours).toBe('4.00');
    // decisions
    await api('post', `hcm/leave/requests/${r.id}/decision`, { approve: true, version: r.version }, empTok).expect(403); // no approve permission
    expect((await api('post', `hcm/leave/requests/${r.id}/decision`, { approve: true, note: 'Enjoy', version: r.version }, apprTok).expect(201)).body).toMatchObject({ status: 'approved', decision_note: 'Enjoy' });
    expect(await bal(empId, 'VAC')).toBeCloseTo(13 * 6.67 - 32, 2);
    await api('post', `hcm/leave/requests/${r.id}/decision`, { approve: true, version: r.version }, apprTok).expect(409);
    await api('post', `hcm/leave/requests/${half.id}/decision`, { approve: false, note: 'Busy', version: half.version }, apprTok).expect(201);
    // approved future leave can be cancelled by the employee: the hours come back
    const back = (await api('post', `hcm/leave/requests/${r.id}/cancel`, undefined, empTok).expect(201)).body; expect(back.status).toBe('cancelled');
    expect(await bal(empId, 'VAC')).toBeCloseTo(13 * 6.67, 2);
    expect((await api('get', `hcm/leave/employees/${empId}/ledger?leaveTypeId=${vac}`).expect(200)).body.slice(0, 2).map((l: { kind: string }) => l.kind)).toEqual(expect.arrayContaining(['reversal', 'request']));
    await api('post', `hcm/leave/requests/${r.id}/cancel`, undefined, empTok).expect(409);
    await api('post', `hcm/leave/requests/${half.id}/cancel`, undefined, apprTok).expect(403); // someone else's request, no manage permission
  });

  it('never lets anyone approve their own leave; no-approval and negative-allowed types work', async () => {
    const mon = nextMonday(60);
    const mine = (await api('post', 'hcm/leave/requests', { leaveTypeId: vac, startDate: mon, endDate: mon }, apprTok).expect(201)).body;
    await api('post', `hcm/leave/requests/${mine.id}/decision`, { approve: true, version: mine.version }, apprTok).expect(403);
    await api('post', `hcm/leave/requests/${mine.id}/decision`, { approve: false, version: mine.version }, apprTok).expect(403);
    expect((await api('post', `hcm/leave/requests/${mine.id}/decision`, { approve: true, version: mine.version }).expect(201)).body.status).toBe('approved'); // admin is not that employee
    const b = (await api('post', 'hcm/leave/requests', { leaveTypeId: auto, startDate: plus(mon, 7), endDate: plus(mon, 7) }, empTok).expect(201)).body; expect(b.status).toBe('approved'); // no approval needed
    expect(await bal(empId, 'BDAY')).toBe(-8); // negative allowed
    const u = (await api('post', 'hcm/leave/requests', { leaveTypeId: unpaid, startDate: plus(mon, 14), endDate: plus(mon, 15) }, empTok).expect(201)).body; expect(u.hours).toBe('16.00');
    const cal = (await api('get', `hcm/leave/calendar?from=${mon}&to=${plus(mon, 30)}`).expect(200)).body; expect(cal.leave.map((l: { leave_code: string }) => l.leave_code).sort()).toEqual(['BDAY', 'VAC']);
    expect((await api('get', 'hcm/leave/requests?status=pending').expect(200)).body.map((x: { id: string }) => x.id)).toContain(u.id);
    const me = (await api('get', 'hcm/leave/me', undefined, empTok).expect(200)).body; expect(me).toMatchObject({ linked: true, employeeId: empId }); expect(me.requests.length).toBeGreaterThan(3);
    expect((await api('get', 'hcm/leave/me', undefined, admin).expect(200)).body.linked).toBe(false);
  });

  it('seeds holidays by region, idempotently', async () => {
    const r = (await api('post', 'hcm/leave/holidays/seed', { year: 2027, region: 'PR' }).expect(201)).body; expect(r.added).toBe(16);
    expect((await api('post', 'hcm/leave/holidays/seed', { year: 2027, region: 'PR' }).expect(201)).body.added).toBe(0);
    expect((await api('get', 'hcm/leave/holidays?year=2027').expect(200)).body.map((h: { name: string }) => h.name)).toContain('Good Friday');
  });

  it('manages shifts, clock in/out and manual entries', async () => {
    await api('post', 'hcm/attendance/shifts', { code: 'BAD', name: 'Bad', startTime: '17:00', endTime: '09:00' }).expect(400);
    await api('post', 'hcm/attendance/shifts', { code: 'BAD', name: 'Bad', startTime: '09:00', endTime: '10:00', breakMinutes: 60 }).expect(400);
    const s = (await api('post', 'hcm/attendance/shifts', { code: 'DAY', name: 'Day', startTime: '09:00', endTime: '17:30', breakMinutes: 30 }).expect(201)).body; expect(s).toMatchObject({ start_time: '09:00', days: [1, 2, 3, 4, 5] });
    await api('post', 'hcm/attendance/shifts', { code: 'day', name: 'Dup', startTime: '09:00', endTime: '10:00' }).expect(409);
    await api('post', 'hcm/attendance/shifts/assign', { employeeId: empId, shiftId: s.id, fromDate: '2026-01-05' }).expect(201);
    await api('post', 'hcm/attendance/shifts/assign', { employeeId: empId, shiftId: s.id, fromDate: '2026-01-05' }).expect(400); // must start after the current one
    await api('post', 'hcm/attendance/shifts/assign', { employeeId: empId, shiftId: s.id, fromDate: '2026-02-02' }).expect(201);
    expect((await api('get', `hcm/attendance/employees/${empId}/shifts`).expect(200)).body.map((a: { to_date: string | null }) => a.to_date)).toEqual([null, '2026-02-01']);
    await api('post', 'hcm/attendance/clock-in', {}, admin).expect(400); // admin has no employee record
    const inn = (await api('post', 'hcm/attendance/clock-in', { note: 'Morning' }, empTok).expect(201)).body; expect(inn).toMatchObject({ employee_name: 'Eva Test', minutes: null });
    await api('post', 'hcm/attendance/clock-in', {}, empTok).expect(409);
    expect((await api('get', 'hcm/attendance/now', undefined, apprTok).expect(200)).body.map((e: { employee_name: string }) => e.employee_name)).toEqual(['Eva Test']);
    expect((await api('get', 'hcm/attendance/me', undefined, empTok).expect(200)).body.open.id).toBe(inn.id);
    await api('post', 'hcm/attendance/clock-out', { breakMinutes: 600 }, empTok).expect(400); // break longer than the time worked
    const out = (await api('post', 'hcm/attendance/clock-out', {}, empTok).expect(201)).body; expect(out.clock_out).toBeTruthy();
    await api('post', 'hcm/attendance/clock-out', {}, empTok).expect(409);
    // manual entries (HR): Monday 2026-06-01 … Friday, 09:30–19:30 with a 30 minute break
    const days = ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04', '2026-06-05'];
    for (const [i, d] of days.entries()) await api('post', 'hcm/attendance/entries', { employeeId: empId, clockIn: `${d}T${i === 0 ? '09:30' : '09:00'}:00Z`, clockOut: `${d}T19:00:00Z`, breakMinutes: 30, note: 'Imported' }).expect(201);
    await api('post', 'hcm/attendance/entries', { employeeId: empId, clockIn: '2026-06-01T10:00:00Z', clockOut: '2026-06-01T11:00:00Z' }).expect(409); // overlaps
    await api('post', 'hcm/attendance/entries', { employeeId: empId, clockIn: '2026-06-06T10:00:00Z', clockOut: '2026-06-08T11:00:00Z' }).expect(400); // > 24 h
    await api('post', 'hcm/attendance/entries', { employeeId: empId, clockIn: '2099-06-06T10:00:00Z', clockOut: '2099-06-06T11:00:00Z' }).expect(400); // future
    await api('post', 'hcm/attendance/entries', { employeeId: empId, clockIn: '2026-06-06T10:00:00Z', clockOut: '2026-06-06T11:00:00Z' }, empTok).expect(403);
  });

  it('builds timesheets: scheduled vs worked, lateness, overtime, leave and absences', async () => {
    const ts = (await api('get', `hcm/attendance/timesheet?employeeId=${empId}&from=2026-06-01&to=2026-06-07`, undefined, empTok).expect(200)).body;
    const mon = ts.days[0]; expect(mon).toMatchObject({ date: '2026-06-01', scheduledMinutes: 480, workedMinutes: 540, lateMinutes: 30, absent: false });
    expect(ts.days[1]).toMatchObject({ workedMinutes: 570, lateMinutes: 0 }); expect(ts.days[5]).toMatchObject({ scheduledMinutes: 0, workedMinutes: 0, absent: false }); // Saturday
    expect(ts.weeks).toEqual([{ week: '2026-06-01', worked: 540 + 570 * 4, regular: 2400, overtime: 540 + 570 * 4 - 2400 }]);
    expect(ts.totals).toMatchObject({ scheduledMinutes: 2400, workedMinutes: 2820, overtimeMinutes: 420, lateDays: 1, absentDays: 0 }); expect(ts.employee.exempt).toBe(false);
    await api('get', `hcm/attendance/timesheet?employeeId=${apprEmpId}&from=2026-06-01&to=2026-06-07`, undefined, empTok).expect(403); // somebody else's
    expect((await api('get', `hcm/attendance/timesheet?employeeId=${empId}&from=2026-06-01&to=2026-06-07`, undefined, apprTok).expect(200)).body.totals.workedMinutes).toBe(2820); // with attendance.read
    await api('get', `hcm/attendance/timesheet?employeeId=${empId}&from=2026-06-07&to=2026-06-01`, undefined, empTok).expect(400);
    await api('get', `hcm/attendance/timesheet?employeeId=${empId}&from=2026-01-01&to=2026-12-31`, undefined, empTok).expect(400);
    // approved past leave covers a missed day; the remaining scheduled days without entries count as absences
    const lv = (await api('post', 'hcm/leave/requests', { leaveTypeId: unpaid, startDate: '2026-06-15', endDate: '2026-06-15' }, empTok).expect(201)).body;
    await api('post', `hcm/leave/requests/${lv.id}/decision`, { approve: true, version: lv.version }, apprTok).expect(201);
    const t2 = (await api('get', `hcm/attendance/timesheet?employeeId=${empId}&from=2026-06-15&to=2026-06-21`, undefined, empTok).expect(200)).body;
    expect(t2.days[0]).toMatchObject({ leaveMinutes: 480, absent: false }); expect(t2.totals).toMatchObject({ absentDays: 4, leaveMinutes: 480 });
    // corrections are audited, deletions are soft
    const e = (await api('get', `hcm/attendance/timesheet?employeeId=${empId}&from=2026-06-02&to=2026-06-02`).expect(200)).body.entries[0];
    const fixed = (await api('put', `hcm/attendance/entries/${e.id}`, { clockOut: '2026-06-02T17:00:00Z', note: 'Left early' }).expect(200)).body; expect(fixed.minutes).toBe(450);
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity = 'hcm_time_entry' AND action = 'correct'`)).rows[0].n).toBe(1);
    await api('delete', `hcm/attendance/entries/${e.id}`).expect(200); await api('get', `hcm/attendance/timesheet?employeeId=${empId}&from=2026-06-02&to=2026-06-02`).then((r) => expect(r.body.entries).toHaveLength(0));
  });

  it('isolates companies', async () => {
    expect((await api('get', 'hcm/leave/requests', undefined, admin, c2).expect(200)).body).toHaveLength(0);
    expect((await api('get', 'hcm/leave/types', undefined, admin, c2).expect(200)).body).toHaveLength(0);
    await api('get', `hcm/leave/employees/${empId}/balances`, undefined, admin, c2).expect(404);
    await api('post', 'hcm/leave/requests', { employeeId: empId, leaveTypeId: vac, startDate: nextMonday(90), endDate: nextMonday(90) }, admin, c2).expect(404);
    expect(new Decimal(0).isZero()).toBe(true);
  });
});
