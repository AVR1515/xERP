import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { assetIn, bookIn, classIn, disposeIn, revalueIn, runIn, serviceIn, transferIn } from './fa-rules';
import { FaService } from './fa.service';

const id = () => new ParseUUIDPipe();

@ApiTags('fixed-assets')
@ApiBearerAuth()
@Controller('fa')
export class FaController {
  constructor(private readonly s: FaService) {}
  @CompanyScoped() @RequirePermission('fa.setup.read') @Get('books') books(@Req() r: AuthedRequest) { return this.s.books(r.companyId!); }
  @CompanyScoped() @RequirePermission('fa.setup.manage') @Post('books') addBook(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addBook(r.companyId!, r.user!, parse(bookIn, b)); }
  @CompanyScoped() @RequirePermission('fa.setup.read') @Get('classes') classes(@Req() r: AuthedRequest) { return this.s.classes(r.companyId!); }
  @CompanyScoped() @RequirePermission('fa.setup.manage') @Post('classes') addClass(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addClass(r.companyId!, r.user!, parse(classIn, b)); }
  @CompanyScoped() @RequirePermission('fa.assets.read') @Get('summary') summary(@Req() r: AuthedRequest) { return this.s.summary(r.companyId!); }
  @CompanyScoped() @RequirePermission('fa.assets.read') @Get('assets') list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(z.object({ status: z.enum(['draft', 'in_service', 'disposed']).optional() }), q).status); }
  @CompanyScoped() @RequirePermission('fa.assets.read') @Get('assets/:id') get(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.get(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('fa.assets.manage') @Post('assets') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(assetIn, b)); }
  @CompanyScoped() @RequirePermission('fa.assets.manage') @Post('assets/:id/in-service') inService(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.inService(r.companyId!, r.user!, i, parse(serviceIn, b)); }
  @CompanyScoped() @RequirePermission('fa.assets.manage') @Post('assets/:id/transfer') transfer(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.transfer(r.companyId!, r.user!, i, parse(transferIn, b)); }
  @CompanyScoped() @RequirePermission('fa.assets.revalue') @Post('assets/:id/revalue') revalue(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.revalue(r.companyId!, r.user!, i, parse(revalueIn, b)); }
  @CompanyScoped() @RequirePermission('fa.assets.dispose') @Post('assets/:id/dispose') dispose(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.dispose(r.companyId!, r.user!, i, parse(disposeIn, b)); }
  @CompanyScoped() @RequirePermission('fa.depreciation.run') @Post('depreciation/run') run(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.runDepreciation(r.companyId!, r.user!, parse(runIn, b).period); }
  @CompanyScoped() @RequirePermission('fa.assets.read') @Get('depreciation/runs') runs(@Req() r: AuthedRequest) { return this.s.runs(r.companyId!); }
}
