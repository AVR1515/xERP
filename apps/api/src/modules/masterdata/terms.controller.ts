import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { TermsService } from './terms.service';

const code = z.string().regex(/^[A-Za-z0-9_./-]{1,20}$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'must be a non-negative decimal string');
const qty = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).refine((v) => Number(v) > 0, 'must be greater than 0');
const terms = z.object({ code, name: z.string().trim().min(1).max(100), dueDays: z.number().int().min(0).max(730), endOfMonth: z.boolean().optional(), discountPercent: z.string().regex(/^\d{1,2}(\.\d{1,4})?$/).optional(), discountDays: z.number().int().min(0).max(730).optional() });
const method = z.object({ code, name: z.string().trim().min(1).max(100), type: z.enum(['cash', 'check', 'ach', 'wire', 'card', 'other']) });
const delivery = z.object({ code, name: z.string().trim().min(1).max(100), description: z.string().max(500).nullable().optional() });
const list = z.object({ code, name: z.string().trim().min(1).max(100), kind: z.enum(['sales', 'purchase']), currency: z.string().length(3).toUpperCase().optional(), validFrom: date.nullable().optional(), validTo: date.nullable().optional(), isDefault: z.boolean().optional() });
const item = z.object({ productId: z.string().uuid(), variantId: z.string().uuid().nullable().optional(), uomId: z.string().uuid().optional(), minQty: qty.optional(), price: money });
const price = z.object({ productId: z.string().uuid(), variantId: z.string().uuid().optional(), uomId: z.string().uuid().optional(), qty: qty.optional(), date: date.optional(), priceListId: z.string().uuid().optional(), partyId: z.string().uuid().optional(), kind: z.enum(['sales', 'purchase']).optional() });
const defaults = z.object({ paymentTermsId: z.string().uuid().nullable().optional(), paymentMethodId: z.string().uuid().nullable().optional(), deliveryTermsId: z.string().uuid().nullable().optional(), salesPriceListId: z.string().uuid().nullable().optional(), purchasePriceListId: z.string().uuid().nullable().optional() });

@ApiTags('masterdata')
@ApiBearerAuth()
@Controller('commercial')
export class TermsController {
  constructor(private readonly s: TermsService) {}
  @CompanyScoped() @RequirePermission('md.commercial.read') @Get('payment-terms') terms(@Req() r: AuthedRequest) { return this.s.listPaymentTerms(r.companyId!); }
  @CompanyScoped() @RequirePermission('md.commercial.manage') @Post('payment-terms') createTerms(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createPaymentTerms(r.companyId!, parse(terms, b)); }
  @CompanyScoped() @RequirePermission('md.commercial.read') @Get('payment-terms/:id/dates')
  dates(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) { return this.s.paymentTermDates(r.companyId!, id, parse(z.object({ date }), q).date); }
  @CompanyScoped() @RequirePermission('md.commercial.read') @Get('payment-methods') methods(@Req() r: AuthedRequest) { return this.s.listPaymentMethods(r.companyId!); }
  @CompanyScoped() @RequirePermission('md.commercial.manage') @Post('payment-methods') createMethod(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createPaymentMethod(r.companyId!, parse(method, b)); }
  @CompanyScoped() @RequirePermission('md.commercial.read') @Get('delivery-terms') delivery(@Req() r: AuthedRequest) { return this.s.listDeliveryTerms(r.companyId!); }
  @CompanyScoped() @RequirePermission('md.commercial.manage') @Post('delivery-terms') createDelivery(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createDeliveryTerms(r.companyId!, parse(delivery, b)); }
  @CompanyScoped() @RequirePermission('md.commercial.manage') @Post('delivery-terms/seed-incoterms') seed(@Req() r: AuthedRequest) { return this.s.seedIncoterms(r.companyId!); }

  @CompanyScoped() @RequirePermission('md.commercial.read') @Get('price-lists')
  lists(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listPriceLists(r.companyId!, parse(z.object({ kind: z.enum(['sales', 'purchase']).optional() }), q).kind); }
  @CompanyScoped() @RequirePermission('md.commercial.manage') @Post('price-lists') createList(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createPriceList(r.companyId!, parse(list, b)); }
  @CompanyScoped() @RequirePermission('md.commercial.read') @Get('price-lists/:id/items') items(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.listItems(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('md.commercial.manage') @Put('price-lists/:id/items')
  setItem(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.setItem(r.companyId!, id, parse(item, b)); }
  @CompanyScoped() @RequirePermission('md.commercial.manage') @Delete('price-lists/:id/items/:itemId')
  async removeItem(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) i: string) { await this.s.removeItem(r.companyId!, id, i); return { ok: true }; }
  @CompanyScoped() @RequirePermission('md.commercial.read') @Get('price') resolve(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.resolvePrice(r.companyId!, parse(price, q)); }
  @CompanyScoped() @RequirePermission('md.commercial.manage') @Put('parties/:id/defaults')
  partyDefaults(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.setPartyDefaults(r.companyId!, id, parse(defaults, b)); }
}
