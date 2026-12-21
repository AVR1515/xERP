import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { amount, contractSchema, isoDate, TERMINATION_TYPES, uuid } from './hcm-rules';
import { HcmService } from './hcm.service';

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
