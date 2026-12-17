import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { DOC_TYPES } from './default-templates';
import { PrintService } from './print.service';

const docType = z.enum(DOC_TYPES as [string, ...string[]]);
const locale = z.enum(['en', 'es']);
const tpl = z.object({ docType, name: z.string().trim().min(1).max(100), locale: locale.optional(), source: z.string().min(1).max(200_000).optional(), css: z.string().max(50_000).optional(), design: z.unknown().optional(), isDefault: z.boolean().optional() });
const opts = z.object({ locale: locale.optional(), templateId: z.string().uuid().optional() });

@ApiTags('print')
@ApiBearerAuth()
@Controller('print')
export class PrintController {
  constructor(private readonly s: PrintService) {}
  private html(res: Response, body: string) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"); res.send(body);
  }
  @CompanyScoped() @RequirePermission('print.templates.read') @Get('templates') list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(z.object({ docType: docType.optional() }), q).docType); }
  @CompanyScoped() @RequirePermission('print.templates.read') @Get('templates/builtin/:docType') builtin(@Param('docType') t: string, @Query() q: unknown) { return this.s.builtin(parse(docType, t) as never, parse(z.object({ locale: locale.optional() }), q).locale ?? 'en'); }
  @CompanyScoped() @RequirePermission('print.templates.read') @Get('templates/design/:docType') designInfo(@Param('docType') t: string) { return this.s.designInfo(parse(docType, t) as never); }
  @CompanyScoped() @RequirePermission('print.templates.manage') @Post('templates') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.save(r.companyId!, r.user!.id, null, parse(tpl, b) as never); }
  @CompanyScoped() @RequirePermission('print.templates.manage') @Put('templates/:id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.save(r.companyId!, r.user!.id, id, parse(tpl.extend({ version: z.number().int().min(1) }), b) as never); }
  @CompanyScoped() @RequirePermission('print.templates.manage') @Delete('templates/:id') remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('print.templates.read') @Post('templates/preview') preview(@Body() b: unknown) { return this.s.preview(parse(z.object({ docType, locale: locale.optional(), source: z.string().min(1).max(200_000).optional(), design: z.unknown().optional(), css: z.string().max(50_000).optional() }), b) as never); }

  @CompanyScoped() @RequirePermission('ar.documents.read') @Get('ar-documents/:id') async invoice(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown, @Res() res: Response) { this.html(res, await this.s.invoice(r.companyId!, id, parse(opts, q))); }
  @CompanyScoped() @RequirePermission('ar.receipts.read') @Get('ar-receipts/:id') async receipt(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown, @Res() res: Response) { this.html(res, await this.s.receipt(r.companyId!, id, parse(opts, q))); }
  @CompanyScoped() @RequirePermission('ap.payments.read') @Get('ap-payments/:id/check') async check(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown, @Res() res: Response) { this.html(res, await this.s.check(r.companyId!, id, parse(opts, q))); }
}
