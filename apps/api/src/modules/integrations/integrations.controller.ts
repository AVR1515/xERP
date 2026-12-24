import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, Public, RequirePermission } from '../iam/permissions';
import { connectionIn, connectionUpdate, ConnectorsService, importIn, listIn, sendMailIn, uploadIn } from './connectors.service';
import { deliveriesQ, endpointIn, endpointUpdate, WebhooksService } from './webhooks.service';


@ApiTags('integrations')
@ApiBearerAuth()
@Controller('integrations/webhooks')
export class WebhooksController {
  constructor(private readonly s: WebhooksService) {}
  @CompanyScoped() @RequirePermission('int.webhooks.read') @Get() list(@Req() r: AuthedRequest) { return this.s.list(r.companyId!); }
  @CompanyScoped() @RequirePermission('int.webhooks.read') @Get('events') catalog(@Req() r: AuthedRequest) { return this.s.catalog(r.companyId!); }
  @CompanyScoped() @RequirePermission('int.webhooks.read') @Get('deliveries') deliveries(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.deliveries(r.companyId!, parse(deliveriesQ, q)); }
  @CompanyScoped() @RequirePermission('int.webhooks.read') @Get('deliveries/:id') delivery(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.delivery(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('int.webhooks.manage') @Post('deliveries/:id/redeliver') redeliver(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.redeliver(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('int.webhooks.manage') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(endpointIn, b)); }
  @CompanyScoped() @RequirePermission('int.webhooks.manage') @Put(':id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(endpointUpdate, b)); }
  @CompanyScoped() @RequirePermission('int.webhooks.manage') @Post(':id/rotate-secret') rotate(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.rotate(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('int.webhooks.manage') @Post(':id/test') test(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.test(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('int.webhooks.manage') @Delete(':id') remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(r.companyId!, r.user!, id); }
}

@ApiTags('integrations')
@ApiBearerAuth()
@Controller('integrations/connections')
export class ConnectionsController {
  constructor(private readonly s: ConnectorsService) {}
  @CompanyScoped() @RequirePermission('int.connectors.read') @Get() list(@Req() r: AuthedRequest) { return this.s.list(r.companyId!); }
  @CompanyScoped() @RequirePermission('int.connectors.manage') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(connectionIn, b)); }
  @CompanyScoped() @RequirePermission('int.connectors.manage') @Put(':id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(connectionUpdate, b)); }
  @CompanyScoped() @RequirePermission('int.connectors.manage') @Delete(':id') remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('int.connectors.read') @Get(':id/logs') logs(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.logs(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('int.connectors.manage') @Post(':id/test') test(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.test(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('int.connectors.use') @Post(':id/storage/upload') upload(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.upload(r.companyId!, r.user!, id, parse(uploadIn, b)); }
  @CompanyScoped() @RequirePermission('int.connectors.use') @Post(':id/storage/list') list2(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.listObjects(r.companyId!, id, parse(listIn, b ?? {}).prefix); }
  @CompanyScoped() @RequirePermission('int.connectors.use') @Post(':id/email/send') send(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.sendMail(r.companyId!, r.user!, id, parse(sendMailIn, b)); }
  @CompanyScoped() @RequirePermission('int.connectors.use') @Post(':id/orders/import') importOrder(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.importManual(r.companyId!, r.user!, id, parse(importIn, { payload: b }).payload); }
}

@ApiTags('integrations')
@Controller('connectors/inbound')
export class InboundController {
  constructor(private readonly s: ConnectorsService) {}
  /** Shop webhooks (Shopify, WooCommerce). Authenticated by HMAC signature, not by a bearer token. */
  @Public() @HttpCode(200) @Post(':id') inbound(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Headers() headers: Record<string, string>) { return this.s.inbound(id, Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {})), headers); }
}
