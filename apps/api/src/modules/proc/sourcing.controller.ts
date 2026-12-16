import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { AgreementsService } from './agreements.service';
import { PurchaseOrdersService } from './orders.service';
import { MatchingService } from './matching.service';
import { PortalService } from './portal.service';
import { VendorsService } from './vendors.service';
import { ReceivingService } from './receiving.service';
import { RfqService } from './rfq.service';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const qty = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a positive decimal string').refine((v) => Number(v) > 0, 'must be greater than zero');
const price = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a non-negative decimal string');
const money = z.string().regex(/^\d{1,16}(\.\d{1,2})?$/, 'a decimal amount with at most 2 decimals').refine((v) => Number(v) > 0, 'must be greater than zero');
const note = z.string().max(2000).nullable().optional();
const version = z.number().int();

const rfqLine = z.object({ productId: uuid.nullable().optional(), description: z.string().trim().max(300).optional(), qty, uomId: uuid.nullable().optional(), neededBy: date.nullable().optional(), requisitionLineId: uuid.nullable().optional() });
const rfqBody = { title: z.string().trim().min(1).max(200), requisitionId: uuid.nullable().optional(), dueDate: date.nullable().optional(), notes: note, vendorIds: z.array(uuid).min(1).max(50), lines: z.array(rfqLine).min(1).max(500).optional() };
const quoteBody = z.object({ vendorId: uuid, quoteDate: date.optional(), validUntil: date.nullable().optional(), leadTimeDays: z.number().int().min(0).max(3650).nullable().optional(), paymentTermsId: uuid.nullable().optional(), notes: note, lines: z.array(z.object({ rfqLineId: uuid, unitPrice: price, leadTimeDays: z.number().int().min(0).max(3650).nullable().optional() })).min(1).max(500) });

@ApiTags('procurement')
@ApiBearerAuth()
@Controller('proc/rfqs')
export class RfqController {
  constructor(private readonly s: RfqService) {}
  @CompanyScoped() @RequirePermission('proc.rfqs.read') @Get() list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(z.object({ status: z.string().optional() }), q).status); }
  @CompanyScoped() @RequirePermission('proc.rfqs.read') @Get(':id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('proc.rfqs.read') @Get(':id/comparison') comparison(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.comparison(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('proc.rfqs.manage') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(z.object(rfqBody), b)); }
  @CompanyScoped() @RequirePermission('proc.rfqs.manage') @Patch(':id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(z.object({ title: rfqBody.title.optional(), dueDate: rfqBody.dueDate, notes: note, vendorIds: rfqBody.vendorIds.optional(), lines: rfqBody.lines, version }), b)); }
  @CompanyScoped() @RequirePermission('proc.rfqs.manage') @Post(':id/send') send(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.send(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('proc.rfqs.manage') @Post(':id/quotes') quote(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.quote(r.companyId!, r.user!, id, parse(quoteBody, b)); }
  @CompanyScoped() @RequirePermission('proc.rfqs.award') @Post(':id/award') award(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.award(r.companyId!, r.user!, id, parse(z.object({ awards: z.array(z.object({ rfqLineId: uuid, quoteId: uuid })).min(1).max(500) }), b).awards); }
  @CompanyScoped() @RequirePermission('proc.rfqs.manage') @Post(':id/close') close(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.close(r.companyId!, r.user!, id, false); }
  @CompanyScoped() @RequirePermission('proc.rfqs.manage') @Post(':id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.close(r.companyId!, r.user!, id, true); }
}

const poLine = z.object({ productId: uuid.nullable().optional(), description: z.string().trim().max(300).optional(), qty, uomId: uuid.nullable().optional(), unitPrice: price.optional(), warehouseId: uuid.nullable().optional(), accountId: uuid.nullable().optional(), neededBy: date.nullable().optional(), requisitionLineId: uuid.nullable().optional() });
const poHeader = { orderDate: date.optional(), expectedDate: date.nullable().optional(), warehouseId: uuid.nullable().optional(), paymentTermsId: uuid.nullable().optional(), notes: note };

@ApiTags('procurement')
@ApiBearerAuth()
@Controller('proc/purchase-orders')
export class PurchaseOrdersController {
  constructor(private readonly s: PurchaseOrdersService) {}
  @CompanyScoped() @RequirePermission('proc.orders.read') @Get() list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(z.object({ status: z.string().optional(), vendorId: uuid.optional(), q: z.string().max(100).optional() }), q)); }
  @CompanyScoped() @RequirePermission('proc.orders.read') @Get('open') open(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.open(r.companyId!, parse(z.object({ vendorId: uuid.optional() }), q).vendorId); }
  @CompanyScoped() @RequirePermission('proc.orders.read') @Get(':id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('proc.orders.manage') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(z.object({ vendorId: uuid, agreementId: uuid.nullable().optional(), ...poHeader, lines: z.array(poLine).min(1).max(500) }), b)); }
  @CompanyScoped() @RequirePermission('proc.orders.manage') @Patch(':id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(z.object({ ...poHeader, lines: z.array(poLine).min(1).max(500).optional(), version }), b)); }
  @CompanyScoped() @RequirePermission('proc.orders.manage') @Post(':id/submit') submit(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.submit(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('proc.orders.manage') @Post(':id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.cancel(r.companyId!, r.user!, id, parse(z.object({ reason: z.string().max(300).optional() }), b ?? {}).reason); }
  @CompanyScoped() @RequirePermission('proc.orders.manage') @Post(':id/close') close(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.close(r.companyId!, r.user!, id); }
}

const agrLine = z.object({ productId: uuid, unitPrice: price, maxQty: qty.nullable().optional() });
const agrHeader = { startDate: date, endDate: date, totalLimit: money.nullable().optional(), paymentTermsId: uuid.nullable().optional(), notes: note };

@ApiTags('procurement')
@ApiBearerAuth()
@Controller('proc/agreements')
export class AgreementsController {
  constructor(private readonly s: AgreementsService) {}
  @CompanyScoped() @RequirePermission('proc.agreements.read') @Get() list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(z.object({ status: z.string().optional(), vendorId: uuid.optional() }), q)); }
  @CompanyScoped() @RequirePermission('proc.agreements.read') @Get(':id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('proc.agreements.manage') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(z.object({ vendorId: uuid, ...agrHeader, lines: z.array(agrLine).min(1).max(500) }), b)); }
  @CompanyScoped() @RequirePermission('proc.agreements.manage') @Patch(':id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(z.object({ startDate: date.optional(), endDate: date.optional(), totalLimit: agrHeader.totalLimit, paymentTermsId: agrHeader.paymentTermsId, notes: note, lines: z.array(agrLine).min(1).max(500).optional(), version }), b)); }
  @CompanyScoped() @RequirePermission('proc.agreements.manage') @Post(':id/activate') activate(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.setStatus(r.companyId!, r.user!, id, 'active'); }
  @CompanyScoped() @RequirePermission('proc.agreements.manage') @Post(':id/close') close(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.setStatus(r.companyId!, r.user!, id, 'closed'); }
}

const recLine = z.object({ poLineId: uuid, qty, locationId: uuid.nullable().optional(), lotId: uuid.nullable().optional(), lotNo: z.string().trim().min(1).max(60).nullable().optional(), expiryDate: date.nullable().optional(), mfgDate: date.nullable().optional(), serials: z.array(z.string().trim().min(1).max(80)).max(1000).nullable().optional() });
const retLine = z.object({ receiptLineId: uuid, qty, locationId: uuid.nullable().optional(), serials: z.array(z.string().trim().min(1).max(80)).max(1000).nullable().optional() });

@ApiTags('procurement')
@ApiBearerAuth()
@Controller('proc')
export class ReceivingController {
  constructor(private readonly s: ReceivingService) {}
  @CompanyScoped() @RequirePermission('proc.receipts.read') @Get('receipts') receipts(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listReceipts(r.companyId!, parse(z.object({ poId: uuid.optional(), vendorId: uuid.optional() }), q)); }
  @CompanyScoped() @RequirePermission('proc.receipts.read') @Get('receipts/:id') receipt(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getReceipt(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('proc.receipts.post') @Post('receipts') receive(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.receive(r.companyId!, r.user!, parse(z.object({ poId: uuid, receiptDate: date.optional(), reference: z.string().max(120).nullable().optional(), notes: note, lines: z.array(recLine).min(1).max(500) }), b)); }
  @CompanyScoped() @RequirePermission('proc.receipts.read') @Get('returns') returns(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listReturns(r.companyId!, parse(z.object({ poId: uuid.optional() }), q).poId); }
  @CompanyScoped() @RequirePermission('proc.receipts.read') @Get('returns/:id') ret(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getReturn(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('proc.receipts.post') @Post('returns') returnGoods(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.returnGoods(r.companyId!, r.user!, parse(z.object({ receiptId: uuid, returnDate: date.optional(), reason: z.string().trim().min(1).max(300), notes: note, lines: z.array(retLine).min(1).max(500) }), b)); }
}

const pct = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/, 'a percentage').refine((v) => Number(v) <= 100, 'at most 100');
const amt = z.string().regex(/^\d{1,16}(\.\d{1,2})?$/, 'a decimal amount');

@ApiTags('procurement')
@ApiBearerAuth()
@Controller('proc/matching')
export class MatchingController {
  constructor(private readonly s: MatchingService) {}
  @CompanyScoped() @RequirePermission('proc.matching.read') @Get('settings') settings(@Req() r: AuthedRequest) { return this.s.getSettings(r.companyId!); }
  @CompanyScoped() @RequirePermission('proc.matching.manage') @Put('settings') setSettings(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.setSettings(r.companyId!, parse(z.object({ qtyPct: pct.optional(), pricePct: pct.optional(), amount: amt.optional() }), b)); }
  @CompanyScoped() @RequirePermission('proc.matching.read') @Get('exceptions') exceptions(@Req() r: AuthedRequest) { return this.s.exceptions(r.companyId!); }
  @CompanyScoped() @RequirePermission('proc.matching.read') @Get('invoices/:id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('proc.matching.manage') @Post('invoices/:id') match(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.match(r.companyId!, r.user!, id, parse(z.object({ lines: z.array(z.object({ lineNo: z.number().int().min(1), poLineId: uuid })).min(1).max(500) }), b).lines); }
  @CompanyScoped() @RequirePermission('proc.matching.manage') @Delete('invoices/:id') clear(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.clear(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('proc.matching.override') @Post('invoices/:id/override') override(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.override(r.companyId!, r.user!, id, parse(z.object({ reason: z.string().trim().min(3).max(300) }), b).reason); }
  @CompanyScoped() @RequirePermission('proc.matching.manage') @Post('post-variances') postVariances(@Req() r: AuthedRequest) { return this.s.postPendingVariances(r.companyId!); }
}

const rating = z.object({ quality: z.number().int().min(1).max(5), delivery: z.number().int().min(1).max(5), price: z.number().int().min(1).max(5), service: z.number().int().min(1).max(5), comment: z.string().trim().max(500).nullable().optional(), ratedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
const period = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

@ApiTags('procurement')
@ApiBearerAuth()
@Controller('proc/vendors')
export class VendorsController {
  constructor(private readonly s: VendorsService) {}
  @CompanyScoped() @RequirePermission('proc.vendors.read') @Get('scorecards') ranking(@Req() r: AuthedRequest, @Query() q: unknown) { const p = parse(period, q); return this.s.ranking(r.companyId!, p.from, p.to); }
  @CompanyScoped() @RequirePermission('proc.vendors.read') @Get(':id/scorecard') scorecard(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) { const p = parse(period, q); return this.s.scorecard(r.companyId!, id, p.from, p.to); }
  @CompanyScoped() @RequirePermission('proc.vendors.read') @Get(':id/ratings') ratings(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.ratings(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('proc.vendors.rate') @Post(':id/ratings') rate(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.rate(r.companyId!, r.user!, id, parse(rating, b)); }
}

const portalQuote = z.object({ quoteDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), leadTimeDays: z.number().int().min(0).max(3650).nullable().optional(), notes: z.string().max(1000).nullable().optional(), lines: z.array(z.object({ rfqLineId: uuid, unitPrice: z.string().regex(/^\d{1,16}(\.\d{1,6})?$/), leadTimeDays: z.number().int().min(0).max(3650).nullable().optional() })).min(1).max(500) });

@ApiTags('procurement')
@ApiBearerAuth()
@Controller('proc/portal')
export class PortalController {
  constructor(private readonly s: PortalService) {}
  @CompanyScoped() @RequirePermission('proc.portal.manage') @Get('users') users(@Req() r: AuthedRequest) { return this.s.listUsers(r.companyId!); }
  @CompanyScoped() @RequirePermission('proc.portal.manage') @Post('users') link(@Req() r: AuthedRequest, @Body() b: unknown) { const p = parse(z.object({ userId: uuid, vendorId: uuid }), b); return this.s.link(r.companyId!, r.user!, p.userId, p.vendorId); }
  @CompanyScoped() @RequirePermission('proc.portal.manage') @Delete('users/:userId') unlink(@Req() r: AuthedRequest, @Param('userId', ParseUUIDPipe) id: string) { return this.s.unlink(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('proc.portal.use') @Get('me') me(@Req() r: AuthedRequest) { return this.s.me(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('proc.portal.use') @Get('rfqs') rfqs(@Req() r: AuthedRequest) { return this.s.rfqList(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('proc.portal.use') @Get('rfqs/:id') rfq(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.rfqGet(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('proc.portal.use') @Post('rfqs/:id/quote') quote(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.submitQuote(r.companyId!, r.user!, id, parse(portalQuote, b)); }
  @CompanyScoped() @RequirePermission('proc.portal.use') @Get('orders') orders(@Req() r: AuthedRequest) { return this.s.orderList(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('proc.portal.use') @Get('orders/:id') order(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.orderGet(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('proc.portal.use') @Post('orders/:id/acknowledge') ack(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.acknowledge(r.companyId!, r.user!, id, parse(z.object({ status: z.enum(['accepted', 'rejected']), promisedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), note: z.string().trim().max(500).nullable().optional() }), b)); }
  @CompanyScoped() @RequirePermission('proc.portal.use') @Get('invoices') invoices(@Req() r: AuthedRequest) { return this.s.invoices(r.companyId!, r.user!); }
}
