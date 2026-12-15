import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { TaxService } from './tax.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uuid = z.string().uuid();
const jur = z.object({ code: z.string().regex(/^[A-Za-z0-9-]{2,40}$/), name: z.string().trim().min(1).max(100), level: z.enum(['country', 'state', 'county', 'city', 'district']) });
const code = z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/), name: z.string().trim().min(1).max(100), taxable: z.boolean() });
const rate = z.object({ jurisdictionId: uuid, taxType: z.enum(['sales', 'use', 'ivu']), name: z.string().trim().min(1).max(100), rate: z.string().regex(/^(0(\.\d{1,6})?|1(\.0{1,6})?)$/, 'a fraction between 0 and 1, e.g. 0.0625'), validFrom: date, validTo: date.nullable().optional(), categoryCodes: z.array(z.string().max(20)).max(20).nullable().optional(), liabilityAccountId: uuid.nullable().optional() });
const ratePatch = z.object({ validTo: date.nullable().optional(), name: z.string().trim().min(1).max(100).optional(), liabilityAccountId: uuid.nullable().optional(), active: z.boolean().optional() });
const exemption = z.object({ partyId: uuid, jurisdictionId: uuid.nullable().optional(), kind: z.enum(['resale', 'government', 'nonprofit', 'manufacturing', 'other']), certificateNo: z.string().trim().min(1).max(60), validFrom: date, validTo: date.nullable().optional(), notes: z.string().max(500).nullable().optional() });
const settings = z.object({ provider: z.string().min(1).max(40), fallbackToInternal: z.boolean().optional() });
const amount = z.string().regex(/^-?\d{1,14}(\.\d{1,6})?$/, 'a decimal string');
const calc = z.object({
  date, direction: z.enum(['sale', 'purchase']), partyId: uuid.nullable().optional(), currency: z.string().length(3).toUpperCase().optional(),
  shipTo: z.object({ country: z.string().max(2).optional(), state: z.string().min(2).max(40).optional(), county: z.string().max(60).optional(), city: z.string().max(60).optional() }),
  lines: z.array(z.object({ amount, taxCode: z.string().max(20).optional(), description: z.string().max(200).optional() })).min(1).max(500),
});

@ApiTags('tax')
@ApiBearerAuth()
@Controller('tax')
export class TaxController {
  constructor(private readonly s: TaxService) {}
  @CompanyScoped() @RequirePermission('tax.rates.read') @Get('jurisdictions') jurisdictions(@Req() r: AuthedRequest) { return this.s.listJurisdictions(r.companyId!); }
  @CompanyScoped() @RequirePermission('tax.rates.manage') @Post('jurisdictions') createJur(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createJurisdiction(r.companyId!, parse(jur, b)); }
  @CompanyScoped() @RequirePermission('tax.rates.read') @Get('codes') codes(@Req() r: AuthedRequest) { return this.s.listCodes(r.companyId!); }
  @CompanyScoped() @RequirePermission('tax.rates.manage') @Post('codes') createCode(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createCode(r.companyId!, parse(code, b)); }
  @CompanyScoped() @RequirePermission('tax.rates.read') @Get('rates') rates(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listRates(r.companyId!, parse(z.object({ jurisdictionId: uuid.optional(), activeOn: date.optional() }), q)); }
  @CompanyScoped() @RequirePermission('tax.rates.manage') @Post('rates') createRate(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createRate(r.companyId!, parse(rate, b)); }
  @CompanyScoped() @RequirePermission('tax.rates.manage') @Patch('rates/:id') updateRate(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateRate(r.companyId!, id, parse(ratePatch, b)); }
  @CompanyScoped() @RequirePermission('tax.rates.manage') @Post('seed-standard') seed(@Req() r: AuthedRequest) { return this.s.seedStandard(r.companyId!); }
  @CompanyScoped() @RequirePermission('tax.exemptions.read') @Get('exemptions') exemptions(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listExemptions(r.companyId!, parse(z.object({ partyId: uuid.optional() }), q).partyId); }
  @CompanyScoped() @RequirePermission('tax.exemptions.manage') @Post('exemptions') createEx(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createExemption(r.companyId!, parse(exemption, b)); }
  @CompanyScoped() @RequirePermission('tax.exemptions.manage') @Delete('exemptions/:id') revoke(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.revokeExemption(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('tax.settings.manage') @Get('settings') getSettings(@Req() r: AuthedRequest) { return this.s.getSettings(r.companyId!); }
  @CompanyScoped() @RequirePermission('tax.settings.manage') @Put('settings') putSettings(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.setSettings(r.companyId!, parse(settings, b)); }
  @CompanyScoped() @RequirePermission('tax.calc.run') @Post('calculate') calculate(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.calculate(r.companyId!, parse(calc, b)); }
}
