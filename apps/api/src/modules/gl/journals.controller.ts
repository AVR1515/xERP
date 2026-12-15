import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { JournalsService } from './journals.service';

const uuid = z.string().uuid();
const amount = z.string().regex(/^\d{1,16}(\.\d{1,6})?$/, 'must be a non-negative decimal string');
const line = z.object({ accountId: uuid, description: z.string().trim().max(500).nullable().optional(), debit: amount.optional(), credit: amount.optional(), costCenterId: uuid.nullable().optional(), fundId: uuid.nullable().optional(), dimensions: z.record(z.string().max(30), z.string().max(30)).optional() });
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const journal = z.object({ kind: z.enum(['standard', 'adjusting']).optional(), adjustmentPeriod: z.boolean().optional(), autoReverseOn: date.nullable().optional(), bookId: uuid.optional(), entryDate: date, description: z.string().trim().min(1).max(500), currency: z.string().length(3).toUpperCase().optional(), exchangeRate: z.string().regex(/^\d{1,10}(\.\d{1,10})?$/).refine((v) => Number(v) > 0, 'must be greater than 0').optional(), lines: z.array(line).min(1).max(500) });
const side = z.object({ accountId: uuid, costCenterId: uuid.nullable().optional(), fundId: uuid.nullable().optional(), dimensions: z.record(z.string().max(30), z.string().max(30)).optional() });
const reclass = z.object({ date, description: z.string().trim().min(1).max(500), amount: amount.refine((v) => Number(v) > 0, 'must be greater than 0'), currency: z.string().length(3).toUpperCase().optional(), from: side, to: side });
const reverse = z.object({ date, description: z.string().trim().max(500).optional() });
const patch = journal.partial().extend({ version: z.number().int() });
const filter = z.object({ status: z.enum(['draft', 'pending_approval', 'approved', 'rejected', 'posted']).optional(), from: date.optional(), to: date.optional(), q: z.string().max(100).optional() });

@ApiTags('gl')
@ApiBearerAuth()
@Controller('gl/journals')
export class JournalsController {
  constructor(private readonly s: JournalsService) {}
  @CompanyScoped() @RequirePermission('gl.journals.create') @Post('reclass') reclass(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.reclassify(r.companyId!, r.user!.id, parse(reclass, b)); }
  @CompanyScoped() @RequirePermission('gl.journals.reverse') @Post('process-auto-reversals') autoReversals(@Req() r: AuthedRequest) { return this.s.processAutoReversals(new Date().toISOString().slice(0, 10), r.companyId!); }
  @CompanyScoped() @RequirePermission('gl.journals.reverse') @Post(':id/reverse') reverse(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { const i = parse(reverse, b); return this.s.reverse(r.companyId!, r.user!.id, id, i); }
  @CompanyScoped() @RequirePermission('gl.journals.read') @Get() list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(filter, q)); }
  @CompanyScoped() @RequirePermission('gl.journals.read') @Get(':id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('gl.journals.read') @Get(':id/check') check(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.check(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('gl.journals.create') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createDraft(r.companyId!, r.user!.id, parse(journal, b)); }
  @CompanyScoped() @RequirePermission('gl.journals.create') @Patch(':id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateDraft(r.companyId!, id, parse(patch, b)); }
  @CompanyScoped() @RequirePermission('gl.journals.create') @Delete(':id') async remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { await this.s.deleteDraft(r.companyId!, id); return { ok: true }; }
  @CompanyScoped() @RequirePermission('gl.journals.create') @Post(':id/submit') submit(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.submit(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('gl.journals.post') @Post(':id/post') post(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.post(r.companyId!, r.user!, id); }
}
