import { Body, Controller, Delete, Get, Param, ParseIntPipe, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { cashItemIn, forecastQ, hedgeIn, investmentIn, loanIn, matureIn, payIn, settleIn } from './tr-rules';
import { TrService } from './tr.service';

const id = () => new ParseUUIDPipe();

@ApiTags('treasury')
@ApiBearerAuth()
@Controller('tr')
export class TrController {
  constructor(private readonly s: TrService) {}
  @CompanyScoped() @RequirePermission('tr.forecast.read') @Get('forecast') forecast(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.forecast(r.companyId!, parse(forecastQ, q)); }
  @CompanyScoped() @RequirePermission('tr.forecast.read') @Get('cash-items') items(@Req() r: AuthedRequest) { return this.s.cashItems(r.companyId!); }
  @CompanyScoped() @RequirePermission('tr.forecast.manage') @Post('cash-items') addItem(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addCashItem(r.companyId!, r.user!, parse(cashItemIn, b)); }
  @CompanyScoped() @RequirePermission('tr.forecast.manage') @Delete('cash-items/:id') delItem(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.removeCashItem(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('tr.loans.read') @Get('loans') loans(@Req() r: AuthedRequest) { return this.s.loans(r.companyId!); }
  @CompanyScoped() @RequirePermission('tr.loans.read') @Get('loans/:id') loan(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.loan(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('tr.loans.manage') @Post('loans') createLoan(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createLoan(r.companyId!, r.user!, parse(loanIn, b)); }
  @CompanyScoped() @RequirePermission('tr.loans.manage') @Post('loans/:id/activate') activate(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.activateLoan(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('tr.loans.pay') @Post('loans/:id/pay/:no') pay(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Param('no', ParseIntPipe) no: number, @Body() b: unknown) { return this.s.payInstallment(r.companyId!, r.user!, i, no, parse(payIn, b).date); }
  @CompanyScoped() @RequirePermission('tr.investments.read') @Get('investments') invs(@Req() r: AuthedRequest) { return this.s.investments(r.companyId!); }
  @CompanyScoped() @RequirePermission('tr.investments.manage') @Post('investments') createInv(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createInvestment(r.companyId!, r.user!, parse(investmentIn, b)); }
  @CompanyScoped() @RequirePermission('tr.investments.manage') @Post('investments/:id/buy') buy(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.buyInvestment(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('tr.investments.manage') @Post('investments/:id/mature') mature(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.matureInvestment(r.companyId!, r.user!, i, parse(matureIn, b)); }
  @CompanyScoped() @RequirePermission('tr.hedges.read') @Get('hedges') hedges(@Req() r: AuthedRequest) { return this.s.hedges(r.companyId!); }
  @CompanyScoped() @RequirePermission('tr.hedges.read') @Get('exposure') exposure(@Req() r: AuthedRequest) { return this.s.exposure(r.companyId!); }
  @CompanyScoped() @RequirePermission('tr.hedges.manage') @Post('hedges') createHedge(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createHedge(r.companyId!, r.user!, parse(hedgeIn, b)); }
  @CompanyScoped() @RequirePermission('tr.hedges.manage') @Post('hedges/:id/settle') settle(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.settleHedge(r.companyId!, r.user!, i, parse(settleIn, b)); }
  @CompanyScoped() @RequirePermission('tr.hedges.manage') @Post('hedges/:id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.cancelHedge(r.companyId!, r.user!, i); }
}
