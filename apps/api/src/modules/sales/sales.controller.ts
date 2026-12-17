import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { CommissionsService } from './commissions.service';
import { FulfillmentService } from './fulfillment.service';
import { SalesInvoicingService } from './invoicing.service';
import { SalesPortalService } from './portal.service';
import { SalesOrdersService } from './orders.service';
import { SalesPricingService } from './pricing.service';
import { SalesQuotesService } from './quotes.service';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const qty = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a positive decimal string').refine((v) => Number(v) > 0, 'must be greater than zero');
const price = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a non-negative decimal string');
const pct = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/, 'a percentage').refine((v) => Number(v) <= 100, 'at most 100');
const rate = z.string().regex(/^(0(\.\d{1,6})?|1(\.0{1,6})?)$/, 'a fraction between 0 and 1');
const note = z.string().max(2000).nullable().optional();
const line = z.object({ productId: uuid.nullable().optional(), description: z.string().trim().max(300).optional(), qty, uomId: uuid.nullable().optional(), unitPrice: price.optional(), discountPct: pct.optional(), warehouseId: uuid.nullable().optional() });
const lines = z.array(line).min(1).max(500);
const quoteBody = { customerId: uuid, quoteDate: date.optional(), validUntil: date.optional(), warehouseId: uuid.nullable().optional(), salespersonId: uuid.nullable().optional(), notes: note, lines };
const orderBody = { customerId: uuid, orderDate: date.optional(), customerPo: z.string().trim().max(60).nullable().optional(), warehouseId: uuid.nullable().optional(), salespersonId: uuid.nullable().optional(), notes: note, lines };
const filter = z.object({ status: z.string().optional(), customerId: uuid.optional(), q: z.string().max(100).optional() });
const ruleBody = { name: z.string().trim().min(1).max(120), percent: pct.refine((v) => Number(v) > 0, 'must be greater than zero'), productId: uuid.nullable().optional(), customerId: uuid.nullable().optional(), minQty: z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).optional(), validFrom: date.nullable().optional(), validTo: date.nullable().optional(), active: z.boolean().optional() };
const tier = z.object({ upTo: z.string().regex(/^\d{1,16}(\.\d{1,2})?$/).nullable(), rate });
const shipTo = z.object({ state: z.string().max(40).optional(), county: z.string().max(60).optional(), city: z.string().max(60).optional() });
const invoiceBody = z.object({ docDate: date.optional(), shipTo: shipTo.optional(), taxMode: z.enum(['auto', 'none']).optional(), memo: z.string().max(500).nullable().optional(), lines: z.array(z.object({ orderLineId: uuid, qty: z.string().regex(/^\d{1,14}(\.\d{1,6})?$/) })).min(1).max(500).optional() });
const serials = z.array(z.string().trim().min(1).max(100)).max(1000).nullable().optional();
const deliveryBody = z.object({ orderId: uuid, deliveryDate: date.optional(), carrier: z.string().trim().max(100).nullable().optional(), trackingNo: z.string().trim().max(100).nullable().optional(), reference: z.string().trim().max(100).nullable().optional(), notes: note, lines: z.array(z.object({ orderLineId: uuid, qty, locationId: uuid.nullable().optional(), lotId: uuid.nullable().optional(), lotNo: z.string().trim().max(100).nullable().optional(), serials })).min(1).max(500) });
const returnBody = z.object({ deliveryId: uuid, returnDate: date.optional(), reason: z.string().trim().min(1).max(300), restock: z.boolean().optional(), notes: note, lines: z.array(z.object({ deliveryLineId: uuid, qty, locationId: uuid.nullable().optional(), serials })).min(1).max(500) });
const planBody = { name: z.string().trim().min(1).max(120), kind: z.enum(['flat', 'tiered']), rate: rate.optional(), tiers: z.array(tier).max(20).optional(), active: z.boolean().optional() };

@ApiTags('sales')
@ApiBearerAuth()
@Controller('sales/quotes')
export class QuotesController {
  constructor(private readonly s: SalesQuotesService) {}
  @CompanyScoped() @RequirePermission('sales.quotes.read') @Get() list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(filter, q)); }
  @CompanyScoped() @RequirePermission('sales.quotes.read') @Get(':id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('sales.quotes.manage') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(z.object(quoteBody), b)); }
  @CompanyScoped() @RequirePermission('sales.quotes.manage') @Patch(':id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(z.object(quoteBody).omit({ customerId: true }).partial().extend({ version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('sales.quotes.manage') @Post(':id/send') send(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.send(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('sales.quotes.manage') @Post(':id/accept') accept(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.accept(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('sales.quotes.manage') @Post(':id/reject') reject(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.reject(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('sales.quotes.manage') @Post(':id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.cancel(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('sales.quotes.manage', 'sales.orders.manage') @Post(':id/convert') convert(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.convert(r.companyId!, r.user!, id); }
}

@ApiTags('sales')
@ApiBearerAuth()
@Controller('sales/orders')
export class SalesOrdersController {
  constructor(private readonly s: SalesOrdersService, private readonly inv: SalesInvoicingService) {}
  @CompanyScoped() @RequirePermission('sales.orders.read') @Get() list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(filter, q)); }
  @CompanyScoped() @RequirePermission('sales.orders.read') @Get(':id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('sales.orders.manage') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(z.object(orderBody), b)); }
  @CompanyScoped() @RequirePermission('sales.orders.manage') @Patch(':id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(z.object(orderBody).omit({ customerId: true }).partial().extend({ version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('sales.orders.manage') @Post(':id/submit') submit(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.submit(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('sales.orders.manage') @Post(':id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.cancel(r.companyId!, r.user!, id, parse(z.object({ reason: z.string().max(300).optional() }), b ?? {}).reason); }
  @CompanyScoped() @RequirePermission('sales.orders.manage') @Post(':id/close') close(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.close(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('sales.orders.read') @Get(':id/invoices') invoices(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.inv.list(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('sales.orders.invoice') @Post(':id/invoice') invoice(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.inv.invoice(r.companyId!, r.user!, id, parse(invoiceBody, b ?? {})); }
}

@ApiTags('sales')
@ApiBearerAuth()
@Controller('sales')
export class SalesPricingController {
  constructor(private readonly s: SalesPricingService, private readonly c: CommissionsService) {}
  @CompanyScoped() @RequirePermission('sales.pricing.read') @Get('settings') settings(@Req() r: AuthedRequest) { return this.s.getSettings(r.companyId!); }
  @CompanyScoped() @RequirePermission('sales.pricing.manage') @Put('settings') setSettings(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.setSettings(r.companyId!, r.user!, parse(z.object({ maxDiscountPct: pct.optional(), quoteValidityDays: z.number().int().min(1).max(365).optional(), defaultWarehouseId: uuid.nullable().optional(), revenueAccountId: uuid.nullable().optional() }), b)); }
  @CompanyScoped() @RequirePermission('sales.pricing.read') @Get('discount-rules') rules(@Req() r: AuthedRequest) { return this.s.listRules(r.companyId!); }
  @CompanyScoped() @RequirePermission('sales.pricing.manage') @Post('discount-rules') createRule(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createRule(r.companyId!, r.user!, parse(z.object(ruleBody), b)); }
  @CompanyScoped() @RequirePermission('sales.pricing.manage') @Patch('discount-rules/:id') updateRule(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateRule(r.companyId!, r.user!, id, parse(z.object(ruleBody).partial(), b)); }
  @CompanyScoped() @RequirePermission('sales.orders.read') @Post('availability') promise(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.promise(r.companyId!, parse(z.object({ productId: uuid, qty, warehouseId: uuid.nullable().optional() }), b)); }

  @CompanyScoped() @RequirePermission('sales.commissions.read') @Get('commission-plans') plans(@Req() r: AuthedRequest) { return this.c.listPlans(r.companyId!); }
  @CompanyScoped() @RequirePermission('sales.commissions.manage') @Post('commission-plans') createPlan(@Req() r: AuthedRequest, @Body() b: unknown) { return this.c.createPlan(r.companyId!, r.user!, parse(z.object(planBody), b)); }
  @CompanyScoped() @RequirePermission('sales.commissions.manage') @Patch('commission-plans/:id') updatePlan(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.c.updatePlan(r.companyId!, r.user!, id, parse(z.object(planBody).partial(), b)); }
  @CompanyScoped() @RequirePermission('sales.commissions.read') @Get('commission-assignments') assignments(@Req() r: AuthedRequest) { return this.c.assignments(r.companyId!); }
  @CompanyScoped() @RequirePermission('sales.commissions.manage') @Put('commission-assignments/:userId') assign(@Req() r: AuthedRequest, @Param('userId', ParseUUIDPipe) userId: string, @Body() b: unknown) { return this.c.assign(r.companyId!, r.user!, userId, parse(z.object({ planId: uuid.nullable() }), b).planId); }
  @CompanyScoped() @RequirePermission('sales.commissions.read') @Get('commissions') statement(@Req() r: AuthedRequest, @Query() q: unknown) { const p = parse(z.object({ from: date, to: date }), q); return this.c.statement(r.companyId!, p.from, p.to); }
}

@ApiTags('sales')
@ApiBearerAuth()
@Controller('sales/deliveries')
export class DeliveriesController {
  constructor(private readonly s: FulfillmentService) {}
  @CompanyScoped() @RequirePermission('sales.deliveries.read') @Get() list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listDeliveries(r.companyId!, parse(z.object({ orderId: uuid.optional(), customerId: uuid.optional() }), q)); }
  @CompanyScoped() @RequirePermission('sales.deliveries.read') @Get(':id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getDelivery(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('sales.deliveries.post') @Post() deliver(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.deliver(r.companyId!, r.user!, parse(deliveryBody, b)); }
}

@ApiTags('sales')
@ApiBearerAuth()
@Controller('sales/returns')
export class SalesReturnsController {
  constructor(private readonly s: FulfillmentService, private readonly inv: SalesInvoicingService) {}
  @CompanyScoped() @RequirePermission('sales.deliveries.read') @Get() list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listReturns(r.companyId!, parse(z.object({ orderId: uuid.optional() }), q).orderId); }
  @CompanyScoped() @RequirePermission('sales.deliveries.read') @Get(':id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getReturn(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('sales.returns.manage') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.returnGoods(r.companyId!, r.user!, parse(returnBody, b)); }
  @CompanyScoped() @RequirePermission('sales.returns.manage', 'sales.orders.invoice') @Post(':id/credit-note') creditNote(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.inv.creditNote(r.companyId!, r.user!, id, parse(invoiceBody.omit({ lines: true }), b ?? {})); }
}

const portalOrder = z.object({ externalRef: z.string().trim().min(1).max(60).nullable().optional(), customerPo: z.string().trim().max(60).nullable().optional(), notes: z.string().max(1000).nullable().optional(),
  lines: z.array(z.object({ productId: uuid, qty })).min(1).max(200) });

@ApiTags('sales')
@ApiBearerAuth()
@Controller('sales/portal')
export class SalesPortalController {
  constructor(private readonly s: SalesPortalService) {}
  @CompanyScoped() @RequirePermission('sales.portal.manage') @Get('users') users(@Req() r: AuthedRequest) { return this.s.listUsers(r.companyId!); }
  @CompanyScoped() @RequirePermission('sales.portal.manage') @Post('users') link(@Req() r: AuthedRequest, @Body() b: unknown) { const p = parse(z.object({ userId: uuid, customerId: uuid }), b); return this.s.link(r.companyId!, r.user!, p.userId, p.customerId); }
  @CompanyScoped() @RequirePermission('sales.portal.manage') @Delete('users/:userId') unlink(@Req() r: AuthedRequest, @Param('userId', ParseUUIDPipe) id: string) { return this.s.unlink(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('sales.portal.use') @Get('me') me(@Req() r: AuthedRequest) { return this.s.me(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('sales.portal.use') @Get('catalog') catalog(@Req() r: AuthedRequest) { return this.s.catalog(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('sales.portal.use') @Get('orders') orders(@Req() r: AuthedRequest) { return this.s.list(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('sales.portal.use') @Post('orders') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(portalOrder, b)); }
  @CompanyScoped() @RequirePermission('sales.portal.use') @Get('orders/:id') order(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('sales.portal.use') @Post('orders/:id/submit') submit(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.submit(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('sales.portal.use') @Post('orders/:id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.cancel(r.companyId!, r.user!, id, parse(z.object({ reason: z.string().trim().max(300).optional() }), b ?? {}).reason); }
}
