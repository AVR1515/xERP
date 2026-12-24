import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { EdiService, partnerIn, positivePayQ, receiveIn } from './edi.service';

@ApiTags('edi')
@ApiBearerAuth()
@Controller('edi')
export class EdiController {
  constructor(private readonly s: EdiService) {}
  @CompanyScoped() @RequirePermission('edi.partners.read') @Get('partners') partners(@Req() r: AuthedRequest) { return this.s.partners(r.companyId!); }
  @CompanyScoped() @RequirePermission('edi.partners.manage') @Put('partners') save(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.savePartner(r.companyId!, r.user!, parse(partnerIn, b)); }
  @CompanyScoped() @RequirePermission('edi.messages.send') @Post('purchase-orders/:id/850') po(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.purchaseOrder(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('edi.messages.send') @Post('invoices/:id/810') inv(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.invoice(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('edi.messages.send') @Post('deliveries/:id/856') asn(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.shipNotice(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('edi.messages.receive') @Post('inbound') inbound(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.receive(r.companyId!, r.user!, parse(receiveIn, b).content); }
  @CompanyScoped() @RequirePermission('edi.partners.read') @Get('messages') messages(@Req() r: AuthedRequest) { return this.s.messages(r.companyId!); }
  @CompanyScoped() @RequirePermission('edi.partners.read') @Get('messages/:id') message(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.message(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('edi.bank.export') @Get('bank/positive-pay') async positive(@Req() r: AuthedRequest, @Query() q: unknown, @Res() res: Response) { const f = await this.s.positivePay(r.companyId!, r.user!, parse(positivePayQ, q).batchId); res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="${f.fileName}"`); res.setHeader('X-Check-Count', String(f.checks)); res.send(f.text); }
}
