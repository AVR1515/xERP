import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { carrierIn, eventIn, freightIn, quoteQ, rateIn, routeIn, shipmentIn } from './tms-rules';
import { TmsService } from './tms.service';

const id = () => new ParseUUIDPipe();

@ApiTags('tms')
@ApiBearerAuth()
@Controller('tms')
export class TmsController {
  constructor(private readonly s: TmsService) {}
  @CompanyScoped() @RequirePermission('tms.setup.read') @Get('carriers') carriers(@Req() r: AuthedRequest) { return this.s.carriers(r.companyId!); }
  @CompanyScoped() @RequirePermission('tms.setup.manage') @Post('carriers') addCarrier(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addCarrier(r.companyId!, r.user!, parse(carrierIn, b)); }
  @CompanyScoped() @RequirePermission('tms.setup.read') @Get('routes') routes(@Req() r: AuthedRequest) { return this.s.routes(r.companyId!); }
  @CompanyScoped() @RequirePermission('tms.setup.manage') @Post('routes') addRoute(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addRoute(r.companyId!, r.user!, parse(routeIn, b)); }
  @CompanyScoped() @RequirePermission('tms.setup.read') @Get('rates') rates(@Req() r: AuthedRequest) { return this.s.rates(r.companyId!); }
  @CompanyScoped() @RequirePermission('tms.setup.manage') @Post('rates') addRate(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addRate(r.companyId!, r.user!, parse(rateIn, b)); }
  @CompanyScoped() @RequirePermission('tms.shipments.read') @Get('quote') quote(@Req() r: AuthedRequest, @Query() q: unknown) { const x = parse(quoteQ, q); return this.s.quote(r.companyId!, x.routeId, x.weightKg, x.date); }
  @CompanyScoped() @RequirePermission('tms.shipments.read') @Get('shipments') shipments(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.shipments(r.companyId!, parse(z.object({ status: z.enum(['planned', 'in_transit', 'delivered', 'exception', 'cancelled']).optional() }), q).status); }
  @CompanyScoped() @RequirePermission('tms.shipments.read') @Get('shipments/:id') shipment(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.shipment(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('tms.shipments.manage') @Post('shipments') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createShipment(r.companyId!, r.user!, parse(shipmentIn, b)); }
  @CompanyScoped() @RequirePermission('tms.shipments.manage') @Post('shipments/:id/track') track(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.track(r.companyId!, r.user!, i, parse(eventIn, b)); }
  @CompanyScoped() @RequirePermission('tms.shipments.manage') @Post('shipments/:id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.cancel(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('tms.shipments.manage') @Put('shipments/:id/freight') freight(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.setFreight(r.companyId!, r.user!, i, parse(freightIn, b).amount); }
  @CompanyScoped() @RequirePermission('tms.shipments.read') @Get('report') report(@Req() r: AuthedRequest) { return this.s.report(r.companyId!); }
}
