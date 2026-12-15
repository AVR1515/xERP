import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { CollectionsService } from './collections.service';
import { CreditService } from './credit.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uuid = z.string().uuid();
const dec = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a non-negative decimal string');
const today = () => new Date().toISOString().slice(0, 10);
const settings = z.object({
  reminderSchedule: z.array(z.object({ level: z.number().int().min(1).max(10), days: z.number().int().min(1).max(3650) })).min(1).max(10).optional(),
  creditEnforcement: z.boolean().optional(), lateFeeEnabled: z.boolean().optional(), lateFeePercent: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/).optional(), lateFeeFlat: dec.optional(),
  lateFeeMax: dec.nullable().optional(), graceDays: z.number().int().min(0).max(365).optional(), lateFeeAccountId: uuid.nullable().optional(),
});
const run = z.object({ asOf: date.optional(), dryRun: z.boolean().optional(), locale: z.enum(['en', 'es']).optional() });
const limit = z.object({ creditLimit: dec.nullable().optional(), onHold: z.boolean().optional(), holdReason: z.string().max(200).nullable().optional() });

@ApiTags('ar')
@ApiBearerAuth()
@Controller('ar')
export class CollectionsController {
  constructor(private readonly s: CollectionsService, private readonly credit: CreditService) {}
  @CompanyScoped() @RequirePermission('ar.collections.read') @Get('collections/settings') getSettings(@Req() r: AuthedRequest) { return this.s.getSettings(r.companyId!); }
  @CompanyScoped() @RequirePermission('ar.collections.manage') @Put('collections/settings') putSettings(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.setSettings(r.companyId!, parse(settings, b)); }
  @CompanyScoped() @RequirePermission('ar.collections.read') @Get('aging') aging(@Req() r: AuthedRequest, @Query() q: unknown) { const o = parse(z.object({ asOf: date.optional(), customerId: uuid.optional() }), q); return this.s.agingReport(r.companyId!, o.asOf ?? today(), o.customerId); }
  @CompanyScoped() @RequirePermission('ar.collections.read') @Get('collections/worklist') worklist(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.worklist(r.companyId!, parse(z.object({ asOf: date.optional() }), q).asOf ?? today()); }
  @CompanyScoped() @RequirePermission('ar.collections.manage') @Post('collections/reminders/run') runReminders(@Req() r: AuthedRequest, @Body() b: unknown) { const o = parse(run, b ?? {}); return this.s.runReminders(r.companyId!, r.user!.id, { ...o, asOf: o.asOf ?? today() }); }
  @CompanyScoped() @RequirePermission('ar.collections.read') @Get('collections/reminders') reminders(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listReminders(r.companyId!, parse(z.object({ status: z.enum(['queued', 'sent', 'cancelled']).optional(), customerId: uuid.optional() }), q)); }
  @CompanyScoped() @RequirePermission('ar.collections.manage') @Post('collections/reminders/:id/sent') sent(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.markReminder(r.companyId!, id, 'sent'); }
  @CompanyScoped() @RequirePermission('ar.collections.manage') @Post('collections/reminders/:id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.markReminder(r.companyId!, id, 'cancelled'); }
  @CompanyScoped() @RequirePermission('ar.collections.manage') @Post('collections/late-fees/run') lateFees(@Req() r: AuthedRequest, @Body() b: unknown) { const o = parse(run, b ?? {}); return this.s.runLateFees(r.companyId!, r.user!, { asOf: o.asOf ?? today(), dryRun: o.dryRun }); }
  @CompanyScoped() @RequirePermission('ar.collections.read') @Get('customers/:id/credit') getCredit(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.credit.check(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('ar.collections.manage') @Put('customers/:id/credit') setCredit(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.credit.set(r.companyId!, r.user!.id, id, parse(limit, b)).then(() => this.credit.check(r.companyId!, id)); }
}
