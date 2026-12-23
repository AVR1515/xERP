import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { contractIn, contractUpdateIn, reasonIn, renewIn, runIn } from './ctr-rules';
import { CtrService } from './ctr.service';

const id = () => new ParseUUIDPipe();

@ApiTags('contracts')
@ApiBearerAuth()
@Controller('ctr')
export class CtrController {
  constructor(private readonly s: CtrService) {}
  @CompanyScoped() @RequirePermission('ctr.contracts.read') @Get('summary') summary(@Req() r: AuthedRequest) { return this.s.summary(r.companyId!); }
  @CompanyScoped() @RequirePermission('ctr.contracts.read') @Get('contracts') list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(z.object({ status: z.enum(['draft', 'active', 'suspended', 'cancelled', 'expired']).optional() }), q).status); }
  @CompanyScoped() @RequirePermission('ctr.contracts.read') @Get('contracts/:id') get(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.get(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('ctr.contracts.manage') @Post('contracts') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(contractIn, b)); }
  @CompanyScoped() @RequirePermission('ctr.contracts.manage') @Put('contracts/:id') update(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, i, parse(contractUpdateIn, b)); }
  @CompanyScoped() @RequirePermission('ctr.contracts.manage') @Post('contracts/:id/activate') activate(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.activate(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('ctr.contracts.manage') @Post('contracts/:id/suspend') suspend(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.suspend(r.companyId!, r.user!, i, parse(reasonIn, b).reason); }
  @CompanyScoped() @RequirePermission('ctr.contracts.manage') @Post('contracts/:id/resume') resume(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.resume(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('ctr.contracts.manage') @Post('contracts/:id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.cancel(r.companyId!, r.user!, i, parse(reasonIn, b).reason); }
  @CompanyScoped() @RequirePermission('ctr.contracts.manage') @Post('contracts/:id/renew') renew(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { const x = parse(renewIn, b ?? {}); return this.s.renew(r.companyId!, r.user!, i, x, x.asOf); }
  @CompanyScoped() @RequirePermission('ctr.billing.run') @Post('contracts/:id/bill') bill(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.bill(r.companyId!, r.user!, i, parse(runIn, b).asOf); }
  @CompanyScoped() @RequirePermission('ctr.billing.run') @Post('run') run(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.run(r.companyId!, r.user!, parse(runIn, b).asOf); }
}
