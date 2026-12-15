import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { RecurringService } from './recurring.service';

const uuid = z.string().uuid();
const amount = z.string().regex(/^\d{1,16}(\.\d{1,6})?$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const line = z.object({ accountId: uuid, description: z.string().max(500).nullable().optional(), debit: amount.optional(), credit: amount.optional(), costCenterId: uuid.nullable().optional(), fundId: uuid.nullable().optional(), dimensions: z.record(z.string().max(30), z.string().max(30)).optional() });
const template = z.object({ name: z.string().trim().min(1).max(200), frequency: z.enum(['weekly', 'monthly', 'quarterly', 'yearly']), startDate: date, endDate: date.nullable().optional(), autoPost: z.boolean().optional(), autoReverse: z.boolean().optional(), description: z.string().trim().min(1).max(500), currency: z.string().length(3).toUpperCase().optional(), lines: z.array(line).min(2).max(200) });

@ApiTags('gl')
@ApiBearerAuth()
@Controller('gl/recurring')
export class RecurringController {
  constructor(private readonly s: RecurringService) {}
  @CompanyScoped() @RequirePermission('gl.recurring.read') @Get() list(@Req() r: AuthedRequest) { return this.s.list(r.companyId!); }
  @CompanyScoped() @RequirePermission('gl.recurring.manage') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!.id, parse(template, b)); }
  @CompanyScoped() @RequirePermission('gl.recurring.manage') @Post('run') run(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.runDue(parse(z.object({ asOf: date.optional() }), b ?? {}).asOf ?? new Date().toISOString().slice(0, 10), r.companyId!); }
  @CompanyScoped() @RequirePermission('gl.recurring.manage') @Post(':id/pause') pause(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.setActive(r.companyId!, id, false); }
  @CompanyScoped() @RequirePermission('gl.recurring.manage') @Post(':id/resume') resume(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.setActive(r.companyId!, id, true); }
  @CompanyScoped() @RequirePermission('gl.recurring.manage') @Delete(':id') async remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { await this.s.remove(r.companyId!, id); return { ok: true }; }
}
