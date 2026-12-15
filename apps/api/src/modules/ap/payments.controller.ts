import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { PaymentsService } from './payments.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uuid = z.string().uuid();
const dec = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
const bank = z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/), name: z.string().trim().min(1).max(100), bankName: z.string().trim().min(1).max(100), glAccountId: uuid, currency: z.string().length(3).toUpperCase().optional(), routingNumber: z.string().regex(/^\d{9}$/).optional(), accountNumber: z.string().regex(/^\d{4,17}$/).optional(), achCompanyId: z.string().regex(/^[A-Za-z0-9]{10}$/).optional(), achCompanyName: z.string().trim().min(1).max(16).optional(), nextCheckNumber: z.number().int().min(1).max(999999999).optional() });
const batch = z.object({ bankAccountId: uuid, method: z.enum(['ach', 'check', 'wire', 'other']), payDate: date, dueOnOrBefore: date.optional(), supplierId: uuid.optional(), documents: z.array(z.object({ documentId: uuid, amount: dec.optional() })).max(1000).optional(), memo: z.string().max(500).nullable().optional() });
const voidP = z.object({ date: date.optional(), reason: z.string().trim().min(3).max(200) });
const profile = z.object({ form1099: z.enum(['1099-NEC', '1099-MISC']).nullable().optional(), box1099: z.string().max(20).nullable().optional(), form480: z.enum(['480.6A', '480.6B']).nullable().optional(), concept480: z.string().max(40).nullable().optional() });
const forms = z.object({ year: z.coerce.number().int().min(2000).max(2100), threshold: dec.optional(), format: z.enum(['json', 'csv']).optional(), reveal: z.enum(['1', 'true', '0', 'false']).transform((v) => v === '1' || v === 'true').optional() });

const csv = (rows: Record<string, unknown>[]) => { const keys = Object.keys(rows[0] ?? {}); const q = (v: unknown) => { const s = String(v ?? ''); const safe = /^[=+@\t\r-]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; }; return [keys.join(','), ...rows.map((r) => keys.map((k) => q(r[k])).join(','))].join('\r\n') + '\r\n'; };
const send = (res: Response, type: string, name: string, body: string) => { res.setHeader('Content-Type', `${type}; charset=utf-8`); res.setHeader('Content-Disposition', `attachment; filename="${name}"`); res.setHeader('X-Content-Type-Options', 'nosniff'); res.send(body); };

@ApiTags('ap')
@ApiBearerAuth()
@Controller('ap')
export class PaymentsController {
  constructor(private readonly s: PaymentsService) {}
  @CompanyScoped() @RequirePermission('ap.bank.read') @Get('bank-accounts') banks(@Req() r: AuthedRequest) { return this.s.listBankAccounts(r.companyId!); }
  @CompanyScoped() @RequirePermission('ap.bank.manage') @Post('bank-accounts') createBank(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createBankAccount(r.companyId!, parse(bank, b)); }
  @CompanyScoped() @RequirePermission('ap.documents.read') @Get('suppliers/:id/profile') getProfile(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getProfile(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('ap.taxforms.manage') @Put('suppliers/:id/profile') setProfile(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.setProfile(r.companyId!, id, parse(profile, b)); }

  @CompanyScoped() @RequirePermission('ap.payments.read') @Get('payment-batches') list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(z.object({ status: z.string().max(20).optional() }), q).status); }
  @CompanyScoped() @RequirePermission('ap.payments.read') @Get('payment-batches/:id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('ap.payments.create') @Post('payment-batches') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!.id, parse(batch, b)); }
  @CompanyScoped() @RequirePermission('ap.payments.create') @Delete('payment-batches/:id') remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('ap.payments.create') @Delete('payment-batches/:id/payments/:paymentId') drop(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('paymentId', ParseUUIDPipe) pid: string) { return this.s.dropPayment(r.companyId!, id, pid); }
  @CompanyScoped() @RequirePermission('ap.payments.create') @Post('payment-batches/:id/submit') submit(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.submit(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('ap.payments.release') @Post('payment-batches/:id/release') release(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.release(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('ap.payments.release') @Get('payment-batches/:id/ach-file') async ach(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) { const f = await this.s.achFile(r.companyId!, id); send(res, 'text/plain', f.filename, f.text); }
  @CompanyScoped() @RequirePermission('ap.payments.read') @Get('payment-batches/:id/checks') checks(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.checks(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('ap.payments.release') @Get('payment-batches/:id/positive-pay') async pp(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) { const f = await this.s.positivePay(r.companyId!, id); send(res, 'text/csv', f.filename, f.text); }
  @CompanyScoped() @RequirePermission('ap.payments.void') @Post('payments/:id/void') voidPayment(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.voidPayment(r.companyId!, r.user!, id, parse(voidP, b)); }

  @CompanyScoped() @RequirePermission('ap.taxforms.read') @Get('tax-forms/1099')
  async f1099(@Req() r: AuthedRequest, @Query() q: unknown, @Res() res: Response) {
    const o = parse(forms, q); const csvOut = o.format === 'csv';
    if ((csvOut || o.reveal) && !r.user!.permissions.has('ap.taxforms.export')) { res.status(403).json({ error: { message: 'Exporting tax IDs requires ap.taxforms.export' } }); return; }
    const d = await this.s.form1099(r.companyId!, r.user!.id, o.year, { threshold: o.threshold, reveal: o.reveal || csvOut });
    if (csvOut) send(res, 'text/csv', `1099-${o.year}.csv`, csv(d.rows.map((x) => ({ form: x.form, box: x.box, name: x.name, tax_id_type: x.taxIdType, tax_id: x.taxId, amount: x.amountPaid })))); else res.json(d);
  }
  @CompanyScoped() @RequirePermission('ap.taxforms.read') @Get('tax-forms/480')
  async f480(@Req() r: AuthedRequest, @Query() q: unknown, @Res() res: Response) {
    const o = parse(forms, q); const csvOut = o.format === 'csv';
    if ((csvOut || o.reveal) && !r.user!.permissions.has('ap.taxforms.export')) { res.status(403).json({ error: { message: 'Exporting tax IDs requires ap.taxforms.export' } }); return; }
    const d = await this.s.form480(r.companyId!, r.user!.id, o.year, { threshold: o.threshold, reveal: o.reveal || csvOut });
    if (csvOut) send(res, 'text/csv', `480-${o.year}.csv`, csv(d.rows.map((x) => ({ form: x.form, concept: x.concept, name: x.name, tax_id: x.taxId, gross_amount: x.grossAmount, amount_paid: x.amountPaid, withheld: x.withheld })))); else res.json(d);
  }
}
