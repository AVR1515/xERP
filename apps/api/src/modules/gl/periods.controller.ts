import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { PeriodsService } from './periods.service';

const year = z.object({ startYear: z.number().int().min(1990).max(2100), startMonth: z.number().int().min(1).max(12).optional(), adjustmentPeriod: z.boolean().optional() });
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const check = z.object({ date, module: z.string().regex(/^[a-z][a-z0-9_]{1,19}$/).optional(), adjustment: z.enum(['1', 'true']).optional() });
const modStatus = z.object({ status: z.enum(['open', 'closed']) });
const moduleName = z.string().regex(/^[a-z][a-z0-9_]{1,19}$/);

@ApiTags('gl')
@ApiBearerAuth()
@Controller('gl')
export class PeriodsController {
  constructor(private readonly s: PeriodsService) {}
  @CompanyScoped() @RequirePermission('gl.periods.read') @Get('fiscal-years') years(@Req() r: AuthedRequest) { return this.s.listYears(r.companyId!); }
  @CompanyScoped() @RequirePermission('gl.periods.manage') @Post('fiscal-years') createYear(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createYear(r.companyId!, parse(year, b)); }
  @CompanyScoped() @RequirePermission('gl.periods.lock') @Post('fiscal-years/:id/lock') lockYear(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.lockYear(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('gl.periods.manage') @Post('periods/:id/open') open(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.act(r.companyId!, id, 'open'); }
  @CompanyScoped() @RequirePermission('gl.periods.manage') @Post('periods/:id/close') close(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.act(r.companyId!, id, 'close'); }
  @CompanyScoped() @RequirePermission('gl.periods.reopen') @Post('periods/:id/reopen') reopen(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.act(r.companyId!, id, 'reopen'); }
  @CompanyScoped() @RequirePermission('gl.periods.lock') @Post('periods/:id/lock') lock(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.act(r.companyId!, id, 'lock'); }
  @CompanyScoped() @RequirePermission('gl.periods.manage') @Put('periods/:id/modules/:module')
  setModule(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('module') m: string, @Body() b: unknown) { return this.s.setModule(r.companyId!, id, parse(moduleName, m), parse(modStatus, b).status); }
  @CompanyScoped() @RequirePermission('gl.periods.read') @Get('period-check') async checkPeriod(@Req() r: AuthedRequest, @Query() q: unknown) { const i = parse(check, q); return this.s.check(r.companyId!, i.date, i.module, !!i.adjustment); }
}
