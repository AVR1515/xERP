import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { ApService } from './ap.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uuid = z.string().uuid();
const dec = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a non-negative decimal string');
const line = z.object({ description: z.string().max(500).nullable().optional(), accountId: uuid.nullable().optional(), quantity: dec.optional(), unitPrice: dec.optional(), amount: dec.optional(), taxAmount: dec.optional(), taxCode: z.string().max(20).optional(), costCenterId: uuid.nullable().optional(), fundId: uuid.nullable().optional(), dimensions: z.record(z.string(), z.string()).optional() });
const doc = z.object({
  supplierId: uuid, kind: z.enum(['invoice', 'debit_note', 'credit_note', 'prepayment']), supplierRef: z.string().trim().min(1).max(60), docDate: date, glDate: date.optional(), dueDate: date.optional(), paymentTermsId: uuid.nullable().optional(),
  currency: z.string().length(3).toUpperCase().optional(), exchangeRate: z.string().regex(/^\d{1,10}(\.\d{1,10})?$/).optional(), withholdingRate: z.string().regex(/^(0(\.\d{1,6})?|1(\.0{1,6})?)$/, 'a fraction between 0 and 1').optional(), memo: z.string().max(1000).nullable().optional(),
  selfAssessUseTax: z.boolean().optional(), shipTo: z.object({ state: z.string().max(40).optional(), county: z.string().max(60).optional(), city: z.string().max(60).optional() }).optional(), lines: z.array(line).min(1).max(500),
});
const docUpdate = doc.extend({ version: z.number().int().min(1) });
const filter = z.object({ status: z.enum(['draft', 'pending_approval', 'approved', 'rejected', 'posted', 'void']).optional(), supplierId: uuid.optional(), kind: z.enum(['invoice', 'debit_note', 'credit_note', 'prepayment']).optional(), from: date.optional(), to: date.optional(), q: z.string().max(100).optional(), openOnly: z.enum(['1', 'true', '0', 'false']).transform((v) => v === '1' || v === 'true').optional() });
const apply = z.object({ creditId: uuid, invoiceId: uuid, amount: dec, date });
const settings = z.object({ controlAccountId: uuid.nullable().optional(), advancesAccountId: uuid.nullable().optional(), withholdingAccountId: uuid.nullable().optional() });

@ApiTags('ap')
@ApiBearerAuth()
@Controller('ap')
export class ApController {
  constructor(private readonly s: ApService) {}
  @CompanyScoped() @RequirePermission('ap.settings.manage') @Get('settings') getSettings(@Req() r: AuthedRequest) { return this.s.getSettings(r.companyId!); }
  @CompanyScoped() @RequirePermission('ap.settings.manage') @Put('settings') putSettings(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.setSettings(r.companyId!, parse(settings, b)); }
  @CompanyScoped() @RequirePermission('ap.documents.read') @Get('documents') list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(filter, q)); }
  @CompanyScoped() @RequirePermission('ap.documents.read') @Get('documents/:id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('ap.documents.read') @Get('documents/:id/check') check(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.check(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('ap.documents.create') @Post('documents') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!.id, parse(doc, b)); }
  @CompanyScoped() @RequirePermission('ap.documents.create') @Put('documents/:id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, id, parse(docUpdate, b)); }
  @CompanyScoped() @RequirePermission('ap.documents.create') @Delete('documents/:id') remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('ap.documents.create') @Post('documents/:id/submit') submit(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.submit(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('ap.documents.post') @Post('documents/:id/post') post(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.post(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('ap.documents.void') @Post('documents/:id/void') voidDoc(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.voidDoc(r.companyId!, r.user!, id, parse(z.object({ date: date.optional() }), b ?? {}).date); }
  @CompanyScoped() @RequirePermission('ap.documents.read') @Get('applications') applications(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listApplications(r.companyId!, parse(z.object({ documentId: uuid.optional() }), q).documentId); }
  @CompanyScoped() @RequirePermission('ap.applications.manage') @Post('applications') apply(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.apply(r.companyId!, r.user!, parse(apply, b)); }
  @CompanyScoped() @RequirePermission('ap.documents.read') @Get('suppliers/:id/open-items') openItems(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.openItems(r.companyId!, id); }
}
