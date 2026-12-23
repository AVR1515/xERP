import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { budgetIn, budgetUpdateIn, checkQ, copyIn, encIn, liquidateIn, linesIn, reportQ, spreadIn } from './bud-rules';
import { BudService } from './bud.service';

const id = () => new ParseUUIDPipe();

@ApiTags('budgets')
@ApiBearerAuth()
@Controller('bud')
export class BudController {
  constructor(private readonly s: BudService) {}
  @CompanyScoped() @RequirePermission('bud.budgets.read') @Get('budgets') list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(z.object({ year: z.coerce.number().int().optional() }), q).year); }
  @CompanyScoped() @RequirePermission('bud.budgets.read') @Get('budgets/:id') get(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.get(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('bud.budgets.manage') @Post('budgets') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(budgetIn, b)); }
  @CompanyScoped() @RequirePermission('bud.budgets.manage') @Put('budgets/:id') update(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, i, parse(budgetUpdateIn, b)); }
  @CompanyScoped() @RequirePermission('bud.budgets.manage') @Put('budgets/:id/lines') lines(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.setLines(r.companyId!, r.user!, i, parse(linesIn, b).lines); }
  @CompanyScoped() @RequirePermission('bud.budgets.manage') @Post('budgets/:id/spread') spread(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.spreadAnnual(r.companyId!, r.user!, i, parse(spreadIn, b)); }
  @CompanyScoped() @RequirePermission('bud.budgets.manage') @Post('budgets/:id/copy') copy(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.copy(r.companyId!, r.user!, i, parse(copyIn, b)); }
  @CompanyScoped() @RequirePermission('bud.budgets.approve') @Post('budgets/:id/approve') approve(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.approve(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('bud.budgets.read') @Get('variance') variance(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.variance(r.companyId!, parse(reportQ, q)); }
  @CompanyScoped() @RequirePermission('bud.budgets.read') @Get('forecast') forecast(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.forecast(r.companyId!, parse(reportQ, q)); }
  @CompanyScoped() @RequirePermission('bud.budgets.read') @Get('check') check(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.check(r.companyId!, parse(checkQ, q)); }
  @CompanyScoped() @RequirePermission('bud.encumbrances.read') @Get('encumbrances') encs(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.encumbrances(r.companyId!, parse(z.object({ status: z.enum(['open', 'closed', 'cancelled']).optional() }), q).status); }
  @CompanyScoped() @RequirePermission('bud.encumbrances.manage') @Post('encumbrances') enc(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.encumber(r.companyId!, r.user!, parse(encIn, b)); }
  @CompanyScoped() @RequirePermission('bud.encumbrances.manage') @Post('encumbrances/sync-pos') syncAll(@Req() r: AuthedRequest) { return this.s.syncAllPos(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('bud.encumbrances.manage') @Post('encumbrances/from-po/:poId') syncPo(@Req() r: AuthedRequest, @Param('poId', id()) i: string) { return this.s.syncPo(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('bud.encumbrances.manage') @Post('encumbrances/:id/liquidate') liquidate(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.liquidate(r.companyId!, r.user!, i, parse(liquidateIn, b).amount); }
  @CompanyScoped() @RequirePermission('bud.encumbrances.manage') @Delete('encumbrances/:id') cancel(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.cancelEnc(r.companyId!, r.user!, i); }
}
