import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { amount, contractSchema, isoDate, TERMINATION_TYPES, uuid } from './hcm-rules';
import { AttendanceService } from './attendance.service';
import { HcmService } from './hcm.service';
import { LeaveService } from './leave.service';
import { ExpenseService } from './expense.service';
import { expenseLine } from './expense-rules';
import { PortalService } from './portal.service';
import { TalentService } from './talent.service';
import { templateTasks } from './talent-rules';
import { PayrollAccountingService } from './payroll-accounting.service';
import { PayrollService } from './payroll.service';

const opt = (n: number) => z.string().trim().max(n).nullable().optional();
const email = z.string().trim().toLowerCase().email().max(200).nullable().optional();
const position = z.object({ code: z.string().trim().min(1).max(30), title: z.string().trim().min(1).max(120), departmentId: uuid.nullable().optional(), grade: opt(20), headcount: z.number().int().min(0).max(100000).optional(), minSalary: amount.nullable().optional(), maxSalary: amount.nullable().optional(), status: z.enum(['active', 'inactive']).optional() });
const personal = {
  firstName: z.string().trim().min(1).max(80), middleName: opt(80), lastName: z.string().trim().min(1).max(80), preferredName: opt(80), workEmail: email, personalEmail: email, phone: opt(40), birthDate: isoDate.nullable().optional(), ssn: z.string().max(20).nullable().optional(),
  addressLine1: opt(120), addressLine2: opt(120), city: opt(80), state: opt(40), postalCode: opt(20), country: z.string().regex(/^[A-Z]{2}$/).optional(), legalEntityId: uuid.nullable().optional(), userId: uuid.nullable().optional(),
};
const employee = z.object({ ...personal, hireDate: isoDate, branchId: uuid.nullable().optional(), departmentId: uuid.nullable().optional(), positionId: uuid.nullable().optional(), managerId: uuid.nullable().optional(), contract: contractSchema.optional() });
const change = z.object({ effectiveDate: isoDate, eventType: z.enum(['transfer', 'promotion', 'manager_change', 'status_change']).optional(), departmentId: uuid.nullable().optional(), branchId: uuid.nullable().optional(), positionId: uuid.nullable().optional(), managerId: uuid.nullable().optional(), status: z.enum(['active', 'on_leave']).optional(), reason: opt(500), version: z.number().int() });

@ApiTags('hcm')
@ApiBearerAuth()
@Controller('hcm')
export class HcmController {
  constructor(private readonly s: HcmService) {}
  @CompanyScoped() @RequirePermission('hcm.employees.read') @Get('positions') positions(@Req() r: AuthedRequest) { return this.s.positions(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.employees.manage') @Post('positions') createPosition(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createPosition(r.companyId!, r.user!, parse(position, b)); }
  @CompanyScoped() @RequirePermission('hcm.employees.manage') @Put('positions/:id') updatePosition(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updatePosition(r.companyId!, r.user!, id, parse(position.partial().extend({ version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.employees.manage') @Delete('positions/:id') removePosition(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.removePosition(r.companyId!, r.user!, id); }

  @CompanyScoped() @RequirePermission('hcm.employees.read') @Get('org-chart') orgChart(@Req() r: AuthedRequest) { return this.s.orgChart(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.employees.read') @Get('summary') summary(@Req() r: AuthedRequest) { return this.s.summary(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.employees.read') @Get('employees') list(@Req() r: AuthedRequest, @Query() q: unknown) {
    return this.s.list(r.companyId!, r.user!, parse(z.object({ q: z.string().max(100).optional(), status: z.enum(['active', 'on_leave', 'terminated']).optional(), departmentId: uuid.optional(), managerId: uuid.optional(), limit: z.coerce.number().int().min(1).max(1000).optional() }), q));
  }
  @CompanyScoped() @RequirePermission('hcm.employees.read') @Get('employees/:id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('hcm.employees.manage') @Post('employees') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(employee, b)); }
  @CompanyScoped() @RequirePermission('hcm.employees.manage') @Put('employees/:id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(z.object(personal).partial().extend({ version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.employees.reveal') @Post('employees/:id/reveal-ssn') reveal(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.revealSsn(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('hcm.employees.manage') @Post('employees/:id/changes') change(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.change(r.companyId!, r.user!, id, parse(change, b)); }
  @CompanyScoped() @RequirePermission('hcm.compensation.manage') @Post('employees/:id/contracts') contract(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.addContract(r.companyId!, r.user!, id, parse(contractSchema, b)); }
  @CompanyScoped() @RequirePermission('hcm.employees.manage') @Post('employees/:id/terminate') terminate(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) {
    return this.s.terminate(r.companyId!, r.user!, id, parse(z.object({ terminationDate: isoDate, terminationType: z.enum(TERMINATION_TYPES), reason: opt(500), reassignReportsTo: uuid.nullable().optional() }), b));
  }
  @CompanyScoped() @RequirePermission('hcm.compensation.manage') @Post('employees/:id/rehire') rehire(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) {
    return this.s.rehire(r.companyId!, r.user!, id, parse(z.object({ hireDate: isoDate, departmentId: uuid.nullable().optional(), positionId: uuid.nullable().optional(), managerId: uuid.nullable().optional(), branchId: uuid.nullable().optional(), contract: contractSchema }), b));
  }
}

const tiers = z.array(z.object({ fromMonths: z.number().int().min(0).max(1200), hoursPerMonth: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/) })).max(10);
const hours = z.string().regex(/^\d{1,4}(\.\d{1,2})?$/);
const signedHours = z.string().regex(/^-?\d{1,4}(\.\d{1,2})?$/);
const leaveType = z.object({ code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(80), paid: z.boolean().optional(), accrues: z.boolean().optional(), maxBalance: hours.nullable().optional(), carryoverMax: hours.nullable().optional(), allowNegative: z.boolean().optional(), requiresApproval: z.boolean().optional(), waitingMonths: z.number().int().min(0).max(120).optional(), status: z.enum(['active', 'inactive']).optional(), tiers: tiers.optional() });
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'a month (YYYY-MM)');

@ApiTags('hcm')
@ApiBearerAuth()
@Controller('hcm/leave')
export class HcmLeaveController {
  constructor(private readonly s: LeaveService) {}
  @CompanyScoped() @RequirePermission('hcm.leave.read') @Get('types') types(@Req() r: AuthedRequest) { return this.s.types(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.leave.manage') @Post('types') createType(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createType(r.companyId!, r.user!, parse(leaveType, b)); }
  @CompanyScoped() @RequirePermission('hcm.leave.manage') @Post('types/seed') seed(@Req() r: AuthedRequest) { return this.s.seedTypes(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('hcm.leave.manage') @Put('types/:id') updateType(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateType(r.companyId!, r.user!, id, parse(leaveType.partial().extend({ version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.leave.read') @Get('employees/:id/balances') balances(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.balances(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('hcm.leave.read') @Get('employees/:id/ledger') ledger(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) { return this.s.ledger(r.companyId!, id, parse(z.object({ leaveTypeId: uuid.optional() }), q).leaveTypeId); }
  @CompanyScoped() @RequirePermission('hcm.leave.manage') @Post('accrue') accrue(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.accrue(r.companyId!, r.user!, parse(z.object({ month }), b).month); }
  @CompanyScoped() @RequirePermission('hcm.leave.manage') @Post('adjustments') adjust(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.adjust(r.companyId!, r.user!, parse(z.object({ employeeId: uuid, leaveTypeId: uuid, hours: signedHours, note: z.string().trim().min(1).max(300), date: isoDate.optional() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.leave.read') @Get('holidays') holidays(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.holidays(r.companyId!, parse(z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }), q).year); }
  @CompanyScoped() @RequirePermission('hcm.leave.manage') @Post('holidays/seed') seedHolidays(@Req() r: AuthedRequest, @Body() b: unknown) { const p = parse(z.object({ year: z.number().int().min(2000).max(2100), region: z.enum(['US', 'PR']) }), b); return this.s.seedHolidays(r.companyId!, r.user!, p.year, p.region); }
  @CompanyScoped() @RequirePermission('hcm.leave.manage') @Post('holidays') addHoliday(@Req() r: AuthedRequest, @Body() b: unknown) { const p = parse(z.object({ date: isoDate, name: z.string().trim().min(1).max(80) }), b); return this.s.addHoliday(r.companyId!, r.user!, p.date, p.name); }
  @CompanyScoped() @RequirePermission('hcm.leave.manage') @Delete('holidays/:id') removeHoliday(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.removeHoliday(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('hcm.leave.read') @Get('requests') requests(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.requests(r.companyId!, parse(z.object({ status: z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional(), employeeId: uuid.optional(), from: isoDate.optional(), to: isoDate.optional() }), q)); }
  @CompanyScoped() @RequirePermission('hcm.leave.read') @Get('calendar') calendar(@Req() r: AuthedRequest, @Query() q: unknown) { const p = parse(z.object({ from: isoDate, to: isoDate }), q); return this.s.calendar(r.companyId!, p.from, p.to); }
  @CompanyScoped() @RequirePermission('hcm.leave.request') @Post('requests') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(z.object({ employeeId: uuid.optional(), leaveTypeId: uuid, startDate: isoDate, endDate: isoDate, hours: hours.optional(), reason: opt(500) }), b)); }
  @CompanyScoped() @RequirePermission('hcm.leave.approve') @Post('requests/:id/decision') decide(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.decide(r.companyId!, r.user!, id, parse(z.object({ approve: z.boolean(), note: opt(500), version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.leave.request') @Post('requests/:id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.cancel(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('hcm.leave.request') @Get('me') async me(@Req() r: AuthedRequest) {
    const e = await this.s.myEmployee(r.companyId!, r.user!.id);
    if (!e) return { linked: false, balances: [], requests: [] };
    return { linked: true, employeeId: e.id, balances: await this.s.balances(r.companyId!, e.id), requests: await this.s.requests(r.companyId!, { employeeId: e.id }) };
  }
}

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a time (HH:MM)');
const shift = z.object({ code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(80), startTime: time, endTime: time, breakMinutes: z.number().int().min(0).max(719).optional(), days: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(), status: z.enum(['active', 'inactive']).optional() });
const instant = z.string().datetime({ offset: true });

@ApiTags('hcm')
@ApiBearerAuth()
@Controller('hcm/attendance')
export class HcmAttendanceController {
  constructor(private readonly s: AttendanceService) {}
  @CompanyScoped() @RequirePermission('hcm.attendance.read') @Get('shifts') shifts(@Req() r: AuthedRequest) { return this.s.shifts(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.attendance.manage') @Post('shifts') createShift(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createShift(r.companyId!, r.user!, parse(shift, b)); }
  @CompanyScoped() @RequirePermission('hcm.attendance.manage') @Put('shifts/:id') updateShift(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateShift(r.companyId!, r.user!, id, parse(shift.partial().extend({ version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.attendance.manage') @Post('shifts/assign') assign(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.assign(r.companyId!, r.user!, parse(z.object({ employeeId: uuid, shiftId: uuid, fromDate: isoDate }), b)); }
  @CompanyScoped() @RequirePermission('hcm.attendance.read') @Get('employees/:id/shifts') assignments(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.assignments(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('hcm.attendance.clock') @Get('me') me(@Req() r: AuthedRequest) { return this.s.myStatus(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('hcm.attendance.clock') @Post('clock-in') clockIn(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.clockIn(r.companyId!, r.user!, parse(z.object({ note: opt(200) }), b ?? {}).note); }
  @CompanyScoped() @RequirePermission('hcm.attendance.clock') @Post('clock-out') clockOut(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.clockOut(r.companyId!, r.user!, parse(z.object({ breakMinutes: z.number().int().min(0).max(720).optional() }), b ?? {}).breakMinutes); }
  @CompanyScoped() @RequirePermission('hcm.attendance.read') @Get('now') now(@Req() r: AuthedRequest) { return this.s.now(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.attendance.manage') @Post('entries') addEntry(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addEntry(r.companyId!, r.user!, parse(z.object({ employeeId: uuid, clockIn: instant, clockOut: instant, breakMinutes: z.number().int().min(0).max(720).optional(), note: opt(200) }), b)); }
  @CompanyScoped() @RequirePermission('hcm.attendance.manage') @Put('entries/:id') updateEntry(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateEntry(r.companyId!, r.user!, id, parse(z.object({ clockIn: instant.optional(), clockOut: instant.optional(), breakMinutes: z.number().int().min(0).max(720).optional(), note: opt(200) }), b)); }
  @CompanyScoped() @RequirePermission('hcm.attendance.manage') @Delete('entries/:id') removeEntry(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.removeEntry(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('hcm.attendance.clock') @Get('timesheet') timesheet(@Req() r: AuthedRequest, @Query() q: unknown) { const p = parse(z.object({ employeeId: uuid, from: isoDate, to: isoDate }), q); return this.s.timesheet(r.companyId!, r.user!, p.employeeId, p.from, p.to); }
}

const money = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'an amount with at most two decimals');
const FREQ = z.enum(['weekly', 'biweekly', 'semimonthly', 'monthly']);
const runInput = z.object({ frequency: FREQ, periodStart: isoDate, periodEnd: isoDate, payDate: isoDate, employeeIds: z.array(uuid).max(5000).optional() });
const profileInput = z.object({ filingStatus: z.enum(['single', 'married_joint', 'head_of_household']).optional(), multipleJobs: z.boolean().optional(), dependentsCredit: money.optional(), otherIncome: money.optional(), deductions: money.optional(), extraWithholding: money.optional(), exempt: z.boolean().optional(), stateExtra: money.optional(), prExemption: money.optional(), chauffeur: z.boolean().optional(), version: z.number().int().min(0) });
const yearQ = z.object({ year: z.coerce.number().int().min(2000).max(2100) });
const quarterQ = yearQ.extend({ quarter: z.coerce.number().int().min(1).max(4) });
const rate = z.string().regex(/^\d(\.\d{1,6})?$/);
const bracket = z.object({ upTo: z.string().regex(/^\d{1,12}(\.\d{1,2})?$/).nullable(), rate });
const configPatch = z.object({
  verified: z.boolean().optional(), note: z.string().max(500).optional(),
  fed: z.object({ standardDeduction: z.record(z.string(), z.string()), brackets: z.record(z.string(), z.array(bracket).min(1).max(12)) }).optional(),
  fica: z.object({ ssRate: rate, ssWageBase: money, medicareRate: rate, addMedicareRate: rate, addMedicareThreshold: money }).optional(),
  futa: z.object({ rate, wageBase: money }).optional(),
  stateWithholding: z.record(z.string(), rate).optional(), suta: z.record(z.string(), z.object({ rate, wageBase: money })).optional(),
  pr: z.object({ brackets: z.array(bracket).min(1).max(12), sinotEeRate: rate, sinotErRate: rate, sinotWageBase: money, choferilErRate: rate, choferilWageBase: money, fondoErRate: rate.nullable() }).optional(),
  version: z.number().int().min(1),
});

const acct = uuid.nullable().optional();
const settingsInput = z.object({ salaryExpenseAccountId: acct, employerTaxExpenseAccountId: acct, benefitExpenseAccountId: acct, wagesPayableAccountId: acct, taxPayableAccountId: acct });
const deductionType = z.object({ code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(80), kind: z.enum(['benefit', 'retirement', 'garnishment', 'other']), taxTreatment: z.enum(['pre_tax', 'pre_tax_income', 'post_tax']), calcMethod: z.enum(['fixed', 'percent']), employerMatchPct: z.string().regex(/^\d{1,4}(\.\d{1,4})?$/).optional(), employerFixed: money.optional(), annualLimit: money.nullable().optional(), liabilityAccountId: uuid, expenseAccountId: uuid.nullable().optional(), status: z.enum(['active', 'inactive']).optional() });

@ApiTags('hcm')
@ApiBearerAuth()
@Controller('hcm/payroll')
export class HcmPayrollController {
  constructor(private readonly s: PayrollService, private readonly a: PayrollAccountingService) {}
  @CompanyScoped() @RequirePermission('hcm.payroll.read') @Get('config') config(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.config(r.companyId!, parse(yearQ, q).year); }
  @CompanyScoped() @RequirePermission('hcm.payroll.manage') @Put('config') updateConfig(@Req() r: AuthedRequest, @Query() q: unknown, @Body() b: unknown) { return this.s.updateConfig(r.companyId!, r.user!, parse(yearQ, q).year, parse(configPatch, b) as never); }
  @CompanyScoped() @RequirePermission('hcm.payroll.read') @Get('employees/:id/profile') profile(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.profile(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('hcm.payroll.manage') @Put('employees/:id/profile') saveProfile(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.saveProfile(r.companyId!, r.user!, id, parse(profileInput, b)); }
  @CompanyScoped() @RequirePermission('hcm.payroll.read') @Get('runs') runs(@Req() r: AuthedRequest) { return this.s.runs(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.payroll.manage') @Post('runs') createRun(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createRun(r.companyId!, r.user!, parse(runInput, b)); }
  @CompanyScoped() @RequirePermission('hcm.payroll.read') @Get('runs/:id') run(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getRun(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('hcm.payroll.manage') @Put('runs/:id/lines/:lineId') adjust(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('lineId', ParseUUIDPipe) lineId: string, @Body() b: unknown) { return this.s.adjustLine(r.companyId!, r.user!, id, lineId, parse(z.object({ regularHours: money.optional(), overtimeHours: money.optional(), otherEarnings: money.optional() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.payroll.approve') @Post('runs/:id/approve') approve(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.approve(r.companyId!, r.user!, id, parse(z.object({ version: z.number().int() }), b).version); }
  @CompanyScoped() @RequirePermission('hcm.payroll.approve') @Post('runs/:id/void') voidRun(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.voidRun(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('hcm.payroll.read') @Get('reports/941') f941(@Req() r: AuthedRequest, @Query() q: unknown) { const p = parse(quarterQ.extend({ region: z.enum(['US', 'PR']).default('US') }), q); return this.s.form941(r.companyId!, p.year, p.quarter, p.region); }
  @CompanyScoped() @RequirePermission('hcm.payroll.read') @Get('reports/annual') annual(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.annualStatements(r.companyId!, parse(yearQ, q).year); }
  @CompanyScoped() @RequirePermission('hcm.payroll.read') @Get('reports/pr-quarterly') prQ(@Req() r: AuthedRequest, @Query() q: unknown) { const p = parse(quarterQ, q); return this.s.prQuarterly(r.companyId!, p.year, p.quarter); }
  // ---- accounting, deductions, direct deposit, payment ----
  @CompanyScoped() @RequirePermission('hcm.payroll.read') @Get('settings') settings(@Req() r: AuthedRequest) { return this.a.settings(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.payroll.manage') @Put('settings') setSettings(@Req() r: AuthedRequest, @Body() b: unknown) { return this.a.setSettings(r.companyId!, r.user!, parse(settingsInput, b)); }
  @CompanyScoped() @RequirePermission('hcm.payroll.read') @Get('deduction-types') types(@Req() r: AuthedRequest) { return this.a.types(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.payroll.manage') @Post('deduction-types') createType(@Req() r: AuthedRequest, @Body() b: unknown) { return this.a.createType(r.companyId!, r.user!, parse(deductionType, b)); }
  @CompanyScoped() @RequirePermission('hcm.payroll.manage') @Put('deduction-types/:id') updateType(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.a.updateType(r.companyId!, r.user!, id, parse(deductionType.partial().omit({ code: true, kind: true, taxTreatment: true, calcMethod: true }).extend({ version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.payroll.read') @Get('employees/:id/deductions') empDeductions(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.a.employeeDeductions(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('hcm.payroll.manage') @Post('employees/:id/deductions') addDeduction(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.a.addEmployeeDeduction(r.companyId!, r.user!, id, parse(z.object({ deductionTypeId: uuid, amount: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/), startDate: isoDate, endDate: isoDate.nullable().optional(), note: opt(200) }), b)); }
  @CompanyScoped() @RequirePermission('hcm.payroll.manage') @Post('deductions/:id/end') endDeduction(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.a.endEmployeeDeduction(r.companyId!, r.user!, id, parse(z.object({ endDate: isoDate }), b).endDate); }
  @CompanyScoped() @RequirePermission('hcm.payroll.read') @Get('employees/:id/bank') bank(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.a.bank(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('hcm.payroll.manage') @Put('employees/:id/bank') setBank(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.a.setBank(r.companyId!, r.user!, id, parse(z.object({ routingNumber: z.string().regex(/^\d{9}$/), accountNumber: z.string().regex(/^\d{4,17}$/), accountType: z.enum(['checking', 'savings']) }), b)); }
  @CompanyScoped() @RequirePermission('hcm.payroll.manage') @Delete('employees/:id/bank') removeBank(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.a.removeBank(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('hcm.payroll.pay') @Post('runs/:id/pay') pay(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.a.pay(r.companyId!, r.user!, id, parse(z.object({ bankAccountId: uuid }), b).bankAccountId); }
  @CompanyScoped() @RequirePermission('hcm.payroll.pay') @Get('runs/:id/ach') ach(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) { return this.a.ach(r.companyId!, r.user!, id, parse(z.object({ bankAccountId: uuid.optional() }), q).bankAccountId); }
}

const rating = z.number().int().min(1).max(5);
const person = z.object({ firstName: z.string().trim().min(1).max(80), lastName: z.string().trim().min(1).max(80), email: email, phone: opt(40), source: opt(80), notes: opt(2000) });

@ApiTags('hcm')
@ApiBearerAuth()
@Controller('hcm/talent')
export class HcmTalentController {
  constructor(private readonly s: TalentService) {}
  // recruiting
  @CompanyScoped() @RequirePermission('hcm.recruiting.read') @Get('requisitions') requisitions(@Req() r: AuthedRequest) { return this.s.requisitions(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.recruiting.manage') @Post('requisitions') createReq(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createRequisition(r.companyId!, r.user!, parse(z.object({ title: z.string().trim().min(1).max(160), positionId: uuid.nullable().optional(), departmentId: uuid.nullable().optional(), managerId: uuid.nullable().optional(), openings: z.number().int().min(1).max(500).optional(), description: opt(4000) }), b)); }
  @CompanyScoped() @RequirePermission('hcm.recruiting.manage') @Post('requisitions/:id/status') reqStatus(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.setRequisitionStatus(r.companyId!, r.user!, id, parse(z.object({ status: z.enum(['open', 'closed']) }), b).status); }
  @CompanyScoped() @RequirePermission('hcm.recruiting.read') @Get('requisitions/:id/applications') apps(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.applications(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('hcm.recruiting.manage') @Post('requisitions/:id/applications') apply(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.apply(r.companyId!, r.user!, id, parse(person, b)); }
  @CompanyScoped() @RequirePermission('hcm.recruiting.read') @Get('applications/:id/history') history(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.history(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('hcm.recruiting.manage') @Post('applications/:id/move') move(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { const p = parse(z.object({ stage: z.enum(['screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn']), note: opt(1000), rating: rating.nullable().optional(), version: z.number().int() }), b); return this.s.moveApplication(r.companyId!, r.user!, id, p.stage, p); }
  @CompanyScoped() @RequirePermission('hcm.recruiting.hire') @Post('applications/:id/hire') hire(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.hire(r.companyId!, r.user!, id, parse(z.object({ hireDate: isoDate, contract: contractSchema, managerId: uuid.nullable().optional(), templateId: uuid.nullable().optional(), version: z.number().int() }), b) as never); }
  // onboarding
  @CompanyScoped() @RequirePermission('hcm.onboarding.read') @Get('onboarding/templates') templates(@Req() r: AuthedRequest) { return this.s.templates(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.onboarding.manage') @Post('onboarding/templates') createTemplate(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createTemplate(r.companyId!, r.user!, parse(z.object({ name: z.string().trim().min(1).max(100), tasks: templateTasks }), b)); }
  @CompanyScoped() @RequirePermission('hcm.onboarding.read') @Get('onboarding/summary') onboardingSummary(@Req() r: AuthedRequest) { return this.s.onboardingSummary(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.onboarding.manage') @Post('onboarding/start') startOnboarding(@Req() r: AuthedRequest, @Body() b: unknown) { const p = parse(z.object({ employeeId: uuid, templateId: uuid, startDate: isoDate }), b); return this.s.startOnboarding(r.companyId!, r.user!, p.employeeId, p.templateId, p.startDate); }
  @CompanyScoped() @RequirePermission('hcm.onboarding.read') @Get('onboarding/employees/:id/tasks') tasks(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.tasks(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('hcm.onboarding.self') @Get('onboarding/me') myTasks(@Req() r: AuthedRequest) { return this.s.myTasks(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('hcm.onboarding.self') @Post('onboarding/tasks/:id/complete') complete(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.completeTask(r.companyId!, r.user!, id, parse(z.object({ status: z.enum(['done', 'skipped']).default('done') }), b ?? {}).status); }
  // performance
  @CompanyScoped() @RequirePermission('hcm.performance.self') @Get('performance/cycles') cycles(@Req() r: AuthedRequest) { return this.s.cycles(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.performance.manage') @Post('performance/cycles') createCycle(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createCycle(r.companyId!, r.user!, parse(z.object({ name: z.string().trim().min(1).max(100), startDate: isoDate, endDate: isoDate }), b)); }
  @CompanyScoped() @RequirePermission('hcm.performance.manage') @Post('performance/cycles/:id/open') openCycle(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.openCycle(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('hcm.performance.manage') @Post('performance/cycles/:id/close') closeCycle(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.closeCycle(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('hcm.performance.self') @Get('performance/cycles/:id/reviews') reviews(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.reviews(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('hcm.performance.self') @Post('performance/reviews/:id/self') self(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.selfReview(r.companyId!, r.user!, id, parse(z.object({ rating, comments: opt(4000) }), b)); }
  @CompanyScoped() @RequirePermission('hcm.performance.self') @Post('performance/reviews/:id/manager') manager(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.managerReview(r.companyId!, r.user!, id, parse(z.object({ rating, comments: opt(4000) }), b)); }
  @CompanyScoped() @RequirePermission('hcm.performance.self') @Post('performance/goals') addGoal(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addGoal(r.companyId!, r.user!, parse(z.object({ cycleId: uuid, employeeId: uuid, title: z.string().trim().min(1).max(200), weight: z.number().int().min(1).max(100).optional() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.performance.self') @Put('performance/goals/:id') goal(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.goalProgress(r.companyId!, r.user!, id, parse(z.object({ progress: z.number().int().min(0).max(100) }), b).progress); }
  // training
  @CompanyScoped() @RequirePermission('hcm.training.read') @Get('training/courses') courses(@Req() r: AuthedRequest) { return this.s.courses(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.training.manage') @Post('training/courses') createCourse(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createCourse(r.companyId!, r.user!, parse(z.object({ code: z.string().trim().min(1).max(30), name: z.string().trim().min(1).max(160), hours: z.string().regex(/^\d{1,4}(\.\d{1,2})?$/).optional(), mandatory: z.boolean().optional(), validityMonths: z.number().int().min(1).max(120).nullable().optional() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.training.manage') @Post('training/records') record(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.recordTraining(r.companyId!, r.user!, parse(z.object({ employeeId: uuid, courseId: uuid, completedDate: isoDate, score: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).nullable().optional(), note: opt(500) }), b)); }
  @CompanyScoped() @RequirePermission('hcm.training.read') @Get('training/employees/:id/records') records(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.records(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('hcm.training.read') @Get('training/compliance') compliance(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.compliance(r.companyId!, parse(z.object({ days: z.coerce.number().int().min(1).max(365).default(60) }), q).days); }
}

const reportBody = z.object({ employeeId: uuid.optional(), title: z.string().trim().min(1).max(160), purpose: opt(500), lines: z.array(expenseLine).max(200) });

@ApiTags('hcm')
@ApiBearerAuth()
@Controller('hcm/expenses')
export class HcmExpenseController {
  constructor(private readonly s: ExpenseService) {}
  @CompanyScoped() @RequirePermission('hcm.expenses.submit') @Get('categories') categories(@Req() r: AuthedRequest) { return this.s.categories(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.expenses.admin') @Post('categories') createCategory(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createCategory(r.companyId!, r.user!, parse(z.object({ code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(80), glAccountId: uuid, receiptRequiredOver: money.optional(), perDiemRate: money.nullable().optional() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.expenses.admin') @Put('categories/:id') updateCategory(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateCategory(r.companyId!, r.user!, id, parse(z.object({ name: z.string().trim().min(1).max(80).optional(), glAccountId: uuid.optional(), receiptRequiredOver: money.optional(), perDiemRate: money.nullable().optional(), status: z.enum(['active', 'inactive']).optional(), version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.expenses.admin') @Get('settings') settings(@Req() r: AuthedRequest) { return this.s.settings(r.companyId!); }
  @CompanyScoped() @RequirePermission('hcm.expenses.admin') @Put('settings') setSettings(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.setSettings(r.companyId!, r.user!, parse(z.object({ reimbursablePayableAccountId: uuid.nullable() }), b).reimbursablePayableAccountId); }
  @CompanyScoped() @RequirePermission('hcm.expenses.submit') @Get('reports') list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, r.user!, parse(z.object({ scope: z.enum(['mine', 'review', 'all']).default('mine'), status: z.enum(['draft', 'submitted', 'approved', 'rejected', 'paid']).optional() }), q)); }
  @CompanyScoped() @RequirePermission('hcm.expenses.submit') @Get('reports/:id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('hcm.expenses.submit') @Post('reports') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(reportBody, b)); }
  @CompanyScoped() @RequirePermission('hcm.expenses.submit') @Put('reports/:id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(reportBody.omit({ employeeId: true }).partial().extend({ version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.expenses.submit') @Delete('reports/:id') remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('hcm.expenses.submit') @Post('reports/:id/submit') submit(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.submit(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('hcm.expenses.review') @Post('reports/:id/decision') decide(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.decide(r.companyId!, r.user!, id, parse(z.object({ approve: z.boolean(), note: opt(500), version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.expenses.pay') @Post('reports/:id/pay') pay(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.pay(r.companyId!, r.user!, id, parse(z.object({ bankAccountId: uuid, method: z.enum(['ach', 'check', 'cash']), version: z.number().int() }), b)); }
}

@ApiTags('hcm')
@ApiBearerAuth()
@Controller('hcm/portal')
export class HcmPortalController {
  constructor(private readonly s: PortalService) {}
  @CompanyScoped() @RequirePermission('hcm.portal.self') @Get('me') me(@Req() r: AuthedRequest) { return this.s.overview(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('hcm.portal.self') @Put('contact') contact(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.updateContact(r.companyId!, r.user!, parse(z.object({ phone: opt(40), personalEmail: email, addressLine1: opt(120), addressLine2: opt(120), city: opt(80), state: opt(40), postalCode: opt(20), version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('hcm.portal.self') @Get('paystubs') stubs(@Req() r: AuthedRequest) { return this.s.paystubs(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('hcm.portal.self') @Get('paystubs/:id') stub(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.paystub(r.companyId!, r.user!, id); }
}
