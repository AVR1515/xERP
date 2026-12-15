import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { PostingService } from './posting.service';

const uuid = z.string().uuid();
const path = z.string().regex(/^[A-Za-z_][A-Za-z0-9_.]{0,80}$/);
const cond = z.object({ path, op: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'exists', 'in']), value: z.unknown().optional() });
const ruleLine = z.object({
  side: z.enum(['debit', 'credit']), accountId: uuid.optional(), accountPath: path.optional(), amount: z.string().min(1).max(300), memo: z.string().max(300).optional(),
  costCenterId: uuid.nullable().optional(), costCenterPath: path.optional(), fundId: uuid.nullable().optional(), fundPath: path.optional(), dimensions: z.record(z.string().max(30), path).optional(),
});
const eventType = z.string().regex(/^[a-z][a-z0-9_.]{1,59}$/);
const rule = z.object({ eventType, name: z.string().trim().min(1).max(200), priority: z.number().int().min(0).max(10000).optional(), active: z.boolean().optional(), conditions: z.array(cond).max(20).optional(), description: z.string().max(300).optional(), lines: z.array(ruleLine).min(2).max(50) });
const rulePatch = rule.partial().extend({ version: z.number().int() });
const event = z.object({
  eventType, sourceModule: z.string().regex(/^[a-z][a-z0-9_]{1,19}$/), sourceRef: z.string().trim().min(1).max(200), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  currency: z.string().length(3).toUpperCase().optional(), exchangeRate: z.string().regex(/^\d{1,10}(\.\d{1,10})?$/).optional(), payload: z.record(z.string(), z.unknown()),
});
const evFilter = z.object({ status: z.enum(['received', 'posted', 'failed', 'skipped']).optional(), eventType: eventType.optional() });

@ApiTags('gl')
@ApiBearerAuth()
@Controller('gl')
export class PostingController {
  constructor(private readonly s: PostingService) {}
  @CompanyScoped() @RequirePermission('gl.posting.read') @Get('posting-rules') rules(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listRules(r.companyId!, parse(z.object({ eventType: eventType.optional() }), q).eventType); }
  @CompanyScoped() @RequirePermission('gl.posting.manage') @Post('posting-rules') createRule(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createRule(r.companyId!, parse(rule, b) as never); }
  @CompanyScoped() @RequirePermission('gl.posting.manage') @Patch('posting-rules/:id') updateRule(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateRule(r.companyId!, id, parse(rulePatch, b) as never); }
  @CompanyScoped() @RequirePermission('gl.posting.manage') @Delete('posting-rules/:id') async deleteRule(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { await this.s.deleteRule(r.companyId!, id); return { ok: true }; }

  @CompanyScoped() @RequirePermission('gl.posting.read') @Post('events/preview') preview(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.preview(r.companyId!, parse(event, b) as never); }
  @CompanyScoped() @RequirePermission('gl.events.submit') @Post('events') emit(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.emit(r.companyId!, parse(event, b) as never); }
  @CompanyScoped() @RequirePermission('gl.events.read') @Get('events') events(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listEvents(r.companyId!, parse(evFilter, q)); }
  @CompanyScoped() @RequirePermission('gl.events.read') @Get('events/:id') getEvent(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getEvent(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('gl.events.submit') @Post('events/retry-failed') retryAll(@Req() r: AuthedRequest) { return this.s.retryFailed(r.companyId!); }
  @CompanyScoped() @RequirePermission('gl.events.submit') @Post('events/:id/retry') retry(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.retry(r.companyId!, id); }
}
