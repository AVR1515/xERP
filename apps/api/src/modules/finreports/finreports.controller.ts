import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { FinReportsService } from './finreports.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uuid = z.string().uuid();
const today = () => new Date().toISOString().slice(0, 10);
const range = z.object({ from: date, to: date }).refine((v) => v.from <= v.to, 'from must not be after to');

@ApiTags('reports')
@ApiBearerAuth()
@Controller('reports')
export class FinReportsController {
  constructor(private readonly s: FinReportsService) {}
  @CompanyScoped() @RequirePermission('reports.finance.read') @Get('sales-tax') salesTax(@Req() r: AuthedRequest, @Query() q: unknown) { const o = parse(range, q); return this.s.salesTax(r.companyId!, o.from, o.to); }
  @CompanyScoped() @RequirePermission('reports.finance.read') @Get('ar-aging') ar(@Req() r: AuthedRequest, @Query() q: unknown) { const o = parse(z.object({ asOf: date.optional(), customerId: uuid.optional() }), q); return this.s.arAging(r.companyId!, o.asOf ?? today(), o.customerId); }
  @CompanyScoped() @RequirePermission('reports.finance.read') @Get('ap-aging') ap(@Req() r: AuthedRequest, @Query() q: unknown) { const o = parse(z.object({ asOf: date.optional(), supplierId: uuid.optional() }), q); return this.s.apAging(r.companyId!, o.asOf ?? today(), o.supplierId); }
  @CompanyScoped() @RequirePermission('reports.finance.read') @Get('cash-flow') cash(@Req() r: AuthedRequest, @Query() q: unknown) { const o = parse(range, q); return this.s.cashFlow(r.companyId!, o.from, o.to); }
}
