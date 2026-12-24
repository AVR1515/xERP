import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { COMPONENT_ORDER } from './pack-types';
import { PackReportsService } from './pack-reports.service';
import { PacksService } from './packs.service';
import { form940Q, taxReturnQ } from './return-rules';

const installIn = z.object({ components: z.array(z.enum(COMPONENT_ORDER as unknown as [string, ...string[]])).optional(), taxYear: z.number().int().min(2000).max(2100).optional() });
const itemsQ = z.object({ kind: z.enum(['report', 'payment_format', 'document', 'setting']).optional() });

@ApiTags('country-packs')
@ApiBearerAuth()
@Controller('cp')
export class PacksController {
  constructor(private readonly s: PacksService, private readonly rep: PackReportsService) {}
  @CompanyScoped() @RequirePermission('cp.packs.read') @Get('packs') catalog(@Req() r: AuthedRequest) { return this.s.catalog(r.companyId!); }
  @CompanyScoped() @RequirePermission('cp.packs.read') @Get('packs/:code') detail(@Param('code') code: string) { return this.s.detail(code); }
  @CompanyScoped() @RequirePermission('cp.packs.install') @Post('packs/:code/install') install(@Req() r: AuthedRequest, @Param('code') code: string, @Body() b: unknown) { const i = parse(installIn, b ?? {}); return this.s.install(r.companyId!, r.user!, code, { components: i.components as never, taxYear: i.taxYear }); }
  @CompanyScoped() @RequirePermission('cp.packs.read') @Get('installs') installs(@Req() r: AuthedRequest) { return this.s.installs(r.companyId!); }
  @CompanyScoped() @RequirePermission('cp.packs.read') @Get('items') items(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.items(r.companyId!, parse(itemsQ, q).kind); }
  @CompanyScoped() @RequirePermission('cp.packs.read') @Get('settings') settings(@Req() r: AuthedRequest) { return this.s.settings(r.companyId!); }
  @CompanyScoped() @RequirePermission('cp.reports.read') @Get('reports/sales-tax-return') salesTax(@Req() r: AuthedRequest, @Query() q: unknown) { return this.rep.salesTaxReturn(r.companyId!, parse(taxReturnQ, q)); }
  @CompanyScoped() @RequirePermission('cp.reports.read') @Get('reports/ivu-return') ivu(@Req() r: AuthedRequest, @Query() q: unknown) { return this.rep.salesTaxReturn(r.companyId!, { ...parse(taxReturnQ, q), region: 'PR' }); }
  @CompanyScoped() @RequirePermission('cp.reports.read') @Get('reports/form-940') f940(@Req() r: AuthedRequest, @Query() q: unknown) { return this.rep.form940(r.companyId!, parse(form940Q, q).year); }
}
