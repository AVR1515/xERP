import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { GlService } from './gl.service';

const code = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/);
const name = z.string().trim().min(1).max(200);
const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const status = z.enum(['active', 'inactive']);
const type = z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']);
const side = z.enum(['debit', 'credit']);
const book = z.object({ code, name, kind: z.enum(['gaap', 'ifrs', 'fiscal', 'management', 'other']), currency: z.string().length(3).toUpperCase().optional(), isPrimary: z.boolean().optional() });
const bookPatch = z.object({ name: name.optional(), isPrimary: z.literal(true).optional(), status: status.optional() });
const account = z.object({ code, name, parentId: uuid.nullable().optional(), type, normalBalance: side.optional(), isPostable: z.boolean().optional(), isControl: z.boolean().optional(), isFxRevalue: z.boolean().optional(), description: z.string().max(1000).nullable().optional(), status: status.optional() });
const accountPatch = account.partial().extend({ version: z.number().int() });
const dimRules = z.array(z.object({ dimensionId: uuid, requirement: z.enum(['required', 'forbidden']) })).max(50);
const lookup = z.object({ code, name });
const cc = z.object({ code, name, parentId: uuid.nullable().optional() });
const ccPatch = z.object({ name: name.optional(), parentId: uuid.nullable().optional(), status: status.optional() });
const fund = z.object({ code, name, restriction: z.enum(['unrestricted', 'temporarily_restricted', 'permanently_restricted']).optional(), purpose: z.string().max(500).nullable().optional(), validFrom: date.nullable().optional(), validTo: date.nullable().optional() });
const tree = z.object({ tree: z.enum(['1', 'true']).optional() });
const check = z.object({ accountId: uuid, date: date.optional(), costCenterId: uuid.nullable().optional(), fundId: uuid.nullable().optional(), dimensions: z.record(z.string(), z.string()).optional() });

@ApiTags('gl')
@ApiBearerAuth()
@Controller('gl')
export class GlController {
  constructor(private readonly s: GlService) {}
  private c(r: AuthedRequest) { return r.companyId!; }

  @CompanyScoped() @RequirePermission('gl.chart.read') @Get('books') books(@Req() r: AuthedRequest) { return this.s.listBooks(this.c(r)); }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Post('books') createBook(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createBook(this.c(r), parse(book, b)); }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Patch('books/:id') updateBook(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateBook(this.c(r), id, parse(bookPatch, b)); }

  @CompanyScoped() @RequirePermission('gl.chart.read') @Get('accounts') accounts(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listAccounts(this.c(r), !!parse(tree, q).tree); }
  @CompanyScoped() @RequirePermission('gl.chart.read') @Get('accounts/:id') account(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getAccount(this.c(r), id); }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Post('accounts') createAccount(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createAccount(this.c(r), parse(account, b)); }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Patch('accounts/:id') updateAccount(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateAccount(this.c(r), id, parse(accountPatch, b)); }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Delete('accounts/:id') async deleteAccount(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { await this.s.deleteAccount(this.c(r), id); return { ok: true }; }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Put('accounts/:id/dimensions') accountDims(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.setAccountDimensions(this.c(r), id, parse(dimRules, b)); }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Post('accounts/seed-standard') seed(@Req() r: AuthedRequest) { return this.s.seedStandard(this.c(r)); }
  @CompanyScoped() @RequirePermission('gl.chart.read') @Post('check-line') async checkLine(@Req() r: AuthedRequest, @Body() b: unknown) {
    const i = parse(check, b); const errors = await this.s.validateLine(this.c(r), i.accountId, { costCenterId: i.costCenterId, fundId: i.fundId, dimensions: i.dimensions }, i.date);
    return { ok: !errors.length, errors };
  }

  @CompanyScoped() @RequirePermission('gl.chart.read') @Get('dimensions') dimensions(@Req() r: AuthedRequest) { return this.s.listDimensions(this.c(r)); }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Post('dimensions') createDim(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createDimension(this.c(r), parse(lookup, b)); }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Post('dimensions/:id/values') addValue(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.addDimensionValue(this.c(r), id, parse(lookup, b)); }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Patch('dimension-values/:id') valueStatus(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.setDimensionValueStatus(this.c(r), id, parse(z.object({ status }), b).status); }

  @CompanyScoped() @RequirePermission('gl.chart.read') @Get('cost-centers') costCenters(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listCostCenters(this.c(r), !!parse(tree, q).tree); }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Post('cost-centers') createCc(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createCostCenter(this.c(r), parse(cc, b)); }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Patch('cost-centers/:id') updateCc(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateCostCenter(this.c(r), id, parse(ccPatch, b)); }

  @CompanyScoped() @RequirePermission('gl.chart.read') @Get('funds') funds(@Req() r: AuthedRequest) { return this.s.listFunds(this.c(r)); }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Post('funds') createFund(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createFund(this.c(r), parse(fund, b)); }
  @CompanyScoped() @RequirePermission('gl.chart.manage') @Patch('funds/:id') fundStatus(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.setFundStatus(this.c(r), id, parse(z.object({ status }), b).status); }
}
