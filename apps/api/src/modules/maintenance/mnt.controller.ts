import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { MntService } from './mnt.service';
import { assetIn, completeIn, orderIn, partIn, planIn } from './mnt-rules';

const id = () => new ParseUUIDPipe();

@ApiTags('maintenance')
@ApiBearerAuth()
@Controller('mnt')
export class MntController {
  constructor(private readonly s: MntService) {}
  @CompanyScoped() @RequirePermission('mnt.assets.read') @Get('assets') assets(@Req() r: AuthedRequest) { return this.s.assets(r.companyId!); }
  @CompanyScoped() @RequirePermission('mnt.assets.manage') @Post('assets') createAsset(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createAsset(r.companyId!, r.user!, parse(assetIn, b)); }
  @CompanyScoped() @RequirePermission('mnt.assets.manage') @Delete('assets/:id') retire(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.retireAsset(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('mnt.assets.read') @Get('plans') plans(@Req() r: AuthedRequest) { return this.s.plans(r.companyId!); }
  @CompanyScoped() @RequirePermission('mnt.assets.manage') @Post('plans') createPlan(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createPlan(r.companyId!, r.user!, parse(planIn, b)); }
  @CompanyScoped() @RequirePermission('mnt.assets.manage') @Patch('plans/:id') setActive(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.setPlanActive(r.companyId!, r.user!, i, parse(z.object({ active: z.boolean() }), b).active); }
  @CompanyScoped() @RequirePermission('mnt.orders.manage') @Post('plans/generate') generate(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.generateDue(r.companyId!, r.user!, parse(z.object({ leadDays: z.number().int().min(0).max(365).optional() }), b ?? {}).leadDays); }
  @CompanyScoped() @RequirePermission('mnt.orders.read') @Get('orders') orders(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.orders(r.companyId!, parse(z.object({ status: z.string().max(20).optional() }), q).status); }
  @CompanyScoped() @RequirePermission('mnt.orders.read') @Get('orders/:id') order(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.order(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('mnt.orders.manage') @Post('orders') createOrder(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createOrder(r.companyId!, r.user!, parse(orderIn, b)); }
  @CompanyScoped() @RequirePermission('mnt.orders.execute') @Post('orders/:id/start') start(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.start(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('mnt.orders.execute') @Post('orders/:id/parts') part(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.addPart(r.companyId!, r.user!, i, parse(partIn, b)); }
  @CompanyScoped() @RequirePermission('mnt.orders.execute') @Post('orders/:id/complete') complete(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.complete(r.companyId!, r.user!, i, parse(completeIn, b)); }
  @CompanyScoped() @RequirePermission('mnt.orders.manage') @Post('orders/:id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.cancel(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('mnt.assets.read') @Get('metrics') metrics(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.metrics(r.companyId!, parse(z.object({ days: z.coerce.number().int().min(7).max(730).optional() }), q).days); }
}
