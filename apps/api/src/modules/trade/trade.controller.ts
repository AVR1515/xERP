import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { costIn, docIn, fileIn, importIn, landIn, tariffIn } from './trade-rules';
import { TradeService } from './trade.service';

const id = () => new ParseUUIDPipe();

@ApiTags('trade')
@ApiBearerAuth()
@Controller('trade')
export class TradeController {
  constructor(private readonly s: TradeService) {}
  @CompanyScoped() @RequirePermission('trade.imports.read') @Get('incoterms') incoterms() { return this.s.incoterms(); }
  @CompanyScoped() @RequirePermission('trade.tariffs.read') @Get('tariffs') tariffs(@Req() r: AuthedRequest) { return this.s.tariffs(r.companyId!); }
  @CompanyScoped() @RequirePermission('trade.tariffs.manage') @Post('tariffs') addTariff(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addTariff(r.companyId!, r.user!, parse(tariffIn, b)); }
  @CompanyScoped() @RequirePermission('trade.imports.read') @Get('imports') list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(z.object({ status: z.enum(['draft', 'filed', 'cleared', 'landed', 'cancelled']).optional() }), q).status); }
  @CompanyScoped() @RequirePermission('trade.imports.read') @Get('imports/:id') get(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.get(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('trade.imports.manage') @Post('imports') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(importIn, b)); }
  @CompanyScoped() @RequirePermission('trade.imports.manage') @Post('imports/:id/costs') cost(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.addCost(r.companyId!, r.user!, i, parse(costIn, b)); }
  @CompanyScoped() @RequirePermission('trade.imports.manage') @Put('imports/:id/documents') doc(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.setDoc(r.companyId!, r.user!, i, parse(docIn, b)); }
  @CompanyScoped() @RequirePermission('trade.imports.manage') @Post('imports/:id/file') file(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.file(r.companyId!, r.user!, i, parse(fileIn, b ?? {})); }
  @CompanyScoped() @RequirePermission('trade.imports.manage') @Post('imports/:id/clear') clear(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.clear(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('trade.imports.land') @Post('imports/:id/land') land(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.land(r.companyId!, r.user!, i, parse(landIn, b)); }
  @CompanyScoped() @RequirePermission('trade.imports.manage') @Post('imports/:id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.cancel(r.companyId!, r.user!, i); }
}
