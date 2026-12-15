import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { ArService } from './ar.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uuid = z.string().uuid();
const dec = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a non-negative decimal string');
const kind = z.enum(['invoice', 'debit_note', 'credit_note']);
const line = z.object({ description: z.string().max(500).nullable().optional(), productId: uuid.nullable().optional(), accountId: uuid.nullable().optional(), quantity: dec.optional(), unitPrice: dec.optional(), amount: dec.optional(), taxCode: z.string().max(20).optional(), costCenterId: uuid.nullable().optional(), fundId: uuid.nullable().optional(), dimensions: z.record(z.string(), z.string()).optional() });
const doc = z.object({
  customerId: uuid, kind, poNumber: z.string().max(60).nullable().optional(), docDate: date, glDate: date.optional(), dueDate: date.optional(), paymentTermsId: uuid.nullable().optional(), currency: z.string().length(3).toUpperCase().optional(),
  exchangeRate: z.string().regex(/^\d{1,10}(\.\d{1,10})?$/).optional(), memo: z.string().max(1000).nullable().optional(), taxMode: z.enum(['auto', 'none']).optional(),
  shipTo: z.object({ state: z.string().max(40).optional(), county: z.string().max(60).optional(), city: z.string().max(60).optional() }).optional(), lines: z.array(line).min(1).max(500),
});
const docUpdate = doc.extend({ version: z.number().int().min(1) });
const flag = z.enum(['1', 'true', '0', 'false']).transform((v) => v === '1' || v === 'true');
const filter = z.object({ status: z.enum(['draft', 'pending_approval', 'approved', 'rejected', 'posted', 'void']).optional(), customerId: uuid.optional(), kind: kind.optional(), from: date.optional(), to: date.optional(), q: z.string().max(100).optional(), openOnly: flag.optional() });
const receipt = z.object({ customerId: uuid, receiptDate: date, method: z.enum(['cash', 'check', 'ach', 'wire', 'card', 'other']), reference: z.string().max(60).nullable().optional(), bankAccountId: uuid, amount: dec, currency: z.string().length(3).toUpperCase().optional(), exchangeRate: z.string().regex(/^\d{1,10}(\.\d{1,10})?$/).optional(), memo: z.string().max(500).nullable().optional(), applications: z.array(z.object({ invoiceId: uuid, amount: dec })).max(200).optional() });
const apply = z.object({ sourceType: z.enum(['receipt', 'credit_note']), sourceId: uuid, invoiceId: uuid, amount: dec, date });
const stmt = z.object({ from: date.optional(), to: date.optional() });
const voidBody = z.object({ date: date.optional() });

@ApiTags('ar')
@ApiBearerAuth()
@Controller('ar')
export class ArController {
  constructor(private readonly s: ArService) {}
  @CompanyScoped() @RequirePermission('ar.settings.manage') @Get('settings') getSettings(@Req() r: AuthedRequest) { return this.s.getSettings(r.companyId!); }
  @CompanyScoped() @RequirePermission('ar.settings.manage') @Put('settings') putSettings(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.setSettings(r.companyId!, parse(z.object({ controlAccountId: uuid.nullable().optional() }), b)); }
  @CompanyScoped() @RequirePermission('ar.documents.read') @Get('documents') list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(filter, q)); }
  @CompanyScoped() @RequirePermission('ar.documents.read') @Get('documents/:id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('ar.documents.read') @Get('documents/:id/check') check(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.check(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('ar.documents.create') @Post('documents') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!.id, parse(doc, b)); }
  @CompanyScoped() @RequirePermission('ar.documents.create') @Put('documents/:id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, id, parse(docUpdate, b)); }
  @CompanyScoped() @RequirePermission('ar.documents.create') @Delete('documents/:id') remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('ar.documents.create') @Post('documents/:id/submit') submit(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.submit(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('ar.documents.post') @Post('documents/:id/post') post(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.post(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('ar.documents.void') @Post('documents/:id/void') voidDoc(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.voidDoc(r.companyId!, r.user!, id, parse(voidBody, b ?? {}).date); }

  @CompanyScoped() @RequirePermission('ar.receipts.read') @Get('receipts') receipts(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listReceipts(r.companyId!, parse(z.object({ customerId: uuid.optional(), unappliedOnly: flag.optional() }), q)); }
  @CompanyScoped() @RequirePermission('ar.receipts.read') @Get('receipts/:id') getReceipt(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getReceipt(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('ar.receipts.create') @Post('receipts') createReceipt(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createReceipt(r.companyId!, r.user!, parse(receipt, b)); }
  @CompanyScoped() @RequirePermission('ar.receipts.void') @Post('receipts/:id/void') voidReceipt(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.voidReceipt(r.companyId!, r.user!, id, parse(voidBody, b ?? {}).date); }

  @CompanyScoped() @RequirePermission('ar.documents.read') @Get('applications') applications(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listApplications(r.companyId!, parse(z.object({ documentId: uuid.optional() }), q).documentId); }
  @CompanyScoped() @RequirePermission('ar.applications.manage') @Post('applications') apply(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.apply(r.companyId!, r.user!, parse(apply, b)); }
  @CompanyScoped() @RequirePermission('ar.applications.manage') @Delete('applications/:id') unapply(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.unapply(r.companyId!, id); }

  @CompanyScoped() @RequirePermission('ar.documents.read') @Get('customers/:id/statement')
  statement(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) {
    const o = parse(stmt, q); const today = new Date().toISOString().slice(0, 10);
    return this.s.statement(r.companyId!, id, { from: o.from ?? `${today.slice(0, 4)}-01-01`, to: o.to ?? today });
  }
}
