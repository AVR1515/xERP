import { UseInterceptors, Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { InvGlInterceptor } from './inv-gl.interceptor';
import { AvailabilityService } from './availability.service';
import { CountsService } from './counts.service';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const pos = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a positive decimal string');
const serials = z.array(z.string().trim().min(1).max(80)).max(1000).nullable().optional();

@ApiTags('inventory')
@ApiBearerAuth()
@UseInterceptors(InvGlInterceptor)
@Controller('inv')
export class StockControlController {
  constructor(private readonly a: AvailabilityService, private readonly k: CountsService) {}
  // availability & reservations
  @CompanyScoped() @RequirePermission('inv.reservations.read') @Get('availability') availability(@Req() r: AuthedRequest, @Query() q: unknown) { return this.a.availability(r.companyId!, parse(z.object({ productId: uuid.optional(), warehouseId: uuid.optional() }), q)); }
  @CompanyScoped() @RequirePermission('inv.reservations.read') @Get('reservations') reservations(@Req() r: AuthedRequest, @Query() q: unknown) { return this.a.list(r.companyId!, parse(z.object({ status: z.enum(['active', 'fulfilled', 'released', 'expired']).optional(), productId: uuid.optional(), sourceType: z.string().max(60).optional(), sourceId: uuid.optional() }), q)); }
  @CompanyScoped() @RequirePermission('inv.reservations.manage') @Post('reservations') reserve(@Req() r: AuthedRequest, @Body() b: unknown) { return this.a.reserve(r.companyId!, r.user!, parse(z.object({ productId: uuid, warehouseId: uuid, qty: pos, uomId: uuid.nullable().optional(), lotId: uuid.nullable().optional(), sourceType: z.string().max(60).nullable().optional(), sourceId: uuid.nullable().optional(), reference: z.string().max(120).nullable().optional(), expiresOn: date.nullable().optional() }), b)); }
  @CompanyScoped() @RequirePermission('inv.reservations.manage') @Post('reservations/expire') expire(@Req() r: AuthedRequest) { return this.a.expire(r.companyId!); }
  @CompanyScoped() @RequirePermission('inv.reservations.manage') @Post('reservations/:id/release') release(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.a.release(r.companyId!, id, parse(z.object({ qty: pos.optional() }), b ?? {}).qty); }
  @CompanyScoped() @RequirePermission('inv.moves.post') @Post('reservations/:id/fulfill') fulfill(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.a.fulfill(r.companyId!, r.user!, id, parse(z.object({ locationId: uuid, qty: pos.optional(), date, lotId: uuid.nullable().optional(), lotNo: z.string().max(60).nullable().optional(), serials }), b)); }
  // counts
  @CompanyScoped() @RequirePermission('inv.counts.read') @Get('counts') counts(@Req() r: AuthedRequest, @Query() q: unknown) { return this.k.list(r.companyId!, parse(z.object({ status: z.enum(['counting', 'posted', 'cancelled']).optional() }), q).status); }
  @CompanyScoped() @RequirePermission('inv.counts.read') @Get('counts/cycle-suggestions') cycle(@Req() r: AuthedRequest, @Query() q: unknown) { return this.k.cycleSuggestions(r.companyId!, parse(z.object({ warehouseId: uuid }), q).warehouseId); }
  @CompanyScoped() @RequirePermission('inv.counts.read') @Get('counts/:id') count(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.k.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('inv.counts.manage') @Post('counts') createCount(@Req() r: AuthedRequest, @Body() b: unknown) { return this.k.create(r.companyId!, r.user!, parse(z.object({ kind: z.enum(['full', 'cycle']), warehouseId: uuid, locationId: uuid.nullable().optional(), productIds: z.array(uuid).max(500).optional(), blind: z.boolean().optional(), countDate: date.optional(), memo: z.string().max(300).nullable().optional() }), b)); }
  @CompanyScoped() @RequirePermission('inv.counts.manage') @Put('counts/:id/lines') enter(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.k.enter(r.companyId!, r.user!, id, parse(z.object({ lines: z.array(z.object({ lineId: uuid, countedQty: pos.nullable() })).min(1).max(2000) }), b).lines); }
  @CompanyScoped() @RequirePermission('inv.counts.manage') @Post('counts/:id/lines') addLine(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.k.addLine(r.companyId!, r.user!, id, parse(z.object({ productId: uuid, locationId: uuid, lotId: uuid.nullable().optional(), variantId: uuid.nullable().optional(), countedQty: pos }), b)); }
  @CompanyScoped() @RequirePermission('inv.counts.post') @Post('counts/:id/post') postCount(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.k.post(r.companyId!, r.user!, id, parse(z.object({ skipUncounted: z.boolean().optional() }), b ?? {})); }
  @CompanyScoped() @RequirePermission('inv.counts.manage') @Post('counts/:id/cancel') cancelCount(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.k.cancel(r.companyId!, id); }
}
