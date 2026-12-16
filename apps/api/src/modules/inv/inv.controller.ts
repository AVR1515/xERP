import { UseInterceptors, Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { InvGlInterceptor } from './inv-gl.interceptor';
import { InvService } from './inv.service';
import { ValuationService } from './valuation.service';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const qty = z.string().regex(/^-?\d{1,14}(\.\d{1,6})?$/, 'a decimal string');
const pos = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a positive decimal string');
const code = z.string().trim().min(1).max(30).regex(/^[A-Za-z0-9._-]+$/, 'letters, digits, . _ -');
const status = z.enum(['active', 'inactive']);
const addr = z.record(z.string(), z.string().max(120)).optional();
const lotFields = { lotId: uuid.nullable().optional(), lotNo: z.string().trim().min(1).max(60).nullable().optional(), expiryDate: date.nullable().optional(), mfgDate: date.nullable().optional() };
const serials = z.array(z.string().trim().min(1).max(80)).max(1000).nullable().optional();
const cost = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a non-negative decimal string');
const moveLine = z.object({ unitCost: cost.nullable().optional(), productId: uuid, variantId: uuid.nullable().optional(), locationId: uuid, qty, uomId: uuid.nullable().optional(), ...lotFields, serials });

@ApiTags('inventory')
@ApiBearerAuth()
@UseInterceptors(InvGlInterceptor)
@Controller('inv')
export class InvController {
  constructor(private readonly s: InvService, private readonly v: ValuationService) {}
  // movement types
  @CompanyScoped() @RequirePermission('inv.warehouses.read') @Get('movement-types') types(@Req() r: AuthedRequest) { return this.s.listTypes(r.companyId!); }
  @CompanyScoped() @RequirePermission('inv.warehouses.manage') @Post('movement-types') createType(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createType(r.companyId!, parse(z.object({ code: code, name: z.string().trim().min(1).max(80), direction: z.enum(['in', 'out', 'adjust']) }), b)); }
  @CompanyScoped() @RequirePermission('inv.warehouses.manage') @Patch('movement-types/:id') typeStatus(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.setTypeStatus(r.companyId!, id, parse(z.object({ status }), b).status); }
  // warehouses & locations
  @CompanyScoped() @RequirePermission('inv.warehouses.read') @Get('warehouses') warehouses(@Req() r: AuthedRequest) { return this.s.listWarehouses(r.companyId!); }
  @CompanyScoped() @RequirePermission('inv.warehouses.manage') @Post('warehouses') createWh(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createWarehouse(r.companyId!, parse(z.object({ code, name: z.string().trim().min(1).max(100), address: addr, allowNegative: z.boolean().optional() }), b)); }
  @CompanyScoped() @RequirePermission('inv.warehouses.manage') @Patch('warehouses/:id') updateWh(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateWarehouse(r.companyId!, id, parse(z.object({ name: z.string().trim().min(1).max(100).optional(), address: addr, allowNegative: z.boolean().optional(), status: status.optional(), version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('inv.warehouses.read') @Get('locations') locations(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listLocations(r.companyId!, parse(z.object({ warehouseId: uuid.optional() }), q).warehouseId); }
  @CompanyScoped() @RequirePermission('inv.warehouses.manage') @Post('locations') createLoc(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createLocation(r.companyId!, parse(z.object({ warehouseId: uuid, parentId: uuid.nullable().optional(), code, name: z.string().trim().min(1).max(100), kind: z.enum(['zone', 'aisle', 'rack', 'bin', 'receiving', 'shipping', 'quarantine']).optional(), isStorable: z.boolean().optional() }), b)); }
  @CompanyScoped() @RequirePermission('inv.warehouses.manage') @Patch('locations/:id') updateLoc(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateLocation(r.companyId!, id, parse(z.object({ name: z.string().trim().min(1).max(100).optional(), isStorable: z.boolean().optional(), status: status.optional(), version: z.number().int() }), b)); }
  // ledger & stock
  @CompanyScoped() @RequirePermission('inv.moves.post') @Post('moves') move(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.postMove(r.companyId!, r.user!, parse(z.object({ movementType: code, date, memo: z.string().max(300).nullable().optional(), lines: z.array(moveLine).min(1).max(200) }), b)); }
  @CompanyScoped() @RequirePermission('inv.moves.read') @Get('moves') moves(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listMoves(r.companyId!, parse(z.object({ productId: uuid.optional(), locationId: uuid.optional(), warehouseId: uuid.optional(), from: date.optional(), to: date.optional(), limit: z.coerce.number().int().min(1).max(1000).optional() }), q)); }
  @CompanyScoped() @RequirePermission('inv.moves.read') @Get('stock') stock(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.stockLevels(r.companyId!, parse(z.object({ productId: uuid.optional(), warehouseId: uuid.optional(), locationId: uuid.optional(), includeZero: z.enum(['true', 'false']).transform((v) => v === 'true').optional() }), q)); }
  @CompanyScoped() @RequirePermission('inv.moves.read') @Get('stock/summary') summary(@Req() r: AuthedRequest) { return this.s.stockSummary(r.companyId!); }
  // tracking, lots, serials
  @CompanyScoped() @RequirePermission('inv.lots.read') @Get('tracking') trackingList(@Req() r: AuthedRequest) { return this.s.listTracking(r.companyId!); }
  @CompanyScoped() @RequirePermission('inv.lots.read') @Get('tracking/:productId') tracking(@Req() r: AuthedRequest, @Param('productId', ParseUUIDPipe) id: string) { return this.s.getTracking(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('inv.lots.manage') @Put('tracking/:productId') setTracking(@Req() r: AuthedRequest, @Param('productId', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.setTracking(r.companyId!, id, parse(z.object({ tracking: z.enum(['none', 'lot', 'serial']), requiresExpiry: z.boolean().optional(), shelfLifeDays: z.number().int().min(1).max(36500).nullable().optional() }), b)); }
  @CompanyScoped() @RequirePermission('inv.lots.read') @Get('lots') lots(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listLots(r.companyId!, parse(z.object({ productId: uuid.optional(), expiringWithinDays: z.coerce.number().int().min(0).max(3650).optional(), includeEmpty: z.enum(['true', 'false']).transform((v) => v === 'true').optional() }), q)); }
  @CompanyScoped() @RequirePermission('inv.lots.read') @Get('lots/:id/trace') traceLot(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.traceLot(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('inv.lots.manage') @Patch('lots/:id') setLot(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.setLot(r.companyId!, id, parse(z.object({ status: z.enum(['active', 'quarantine']).optional(), expiryDate: date.nullable().optional() }), b)); }
  @CompanyScoped() @RequirePermission('inv.lots.read') @Get('serials/trace') traceSerial(@Req() r: AuthedRequest, @Query() q: unknown) { const p = parse(z.object({ productId: uuid, serialNo: z.string().min(1).max(80) }), q); return this.s.traceSerial(r.companyId!, p.productId, p.serialNo); }
  @CompanyScoped() @RequirePermission('inv.lots.read') @Get('pick-suggestions') pick(@Req() r: AuthedRequest, @Query() q: unknown) { const p = parse(z.object({ productId: uuid, qty: pos, date: date.optional() }), q); return this.s.suggestPick(r.companyId!, p.productId, p.qty, p.date); }
  // valuation
  @CompanyScoped() @RequirePermission('inv.valuation.read') @Get('valuation') valuation(@Req() r: AuthedRequest) { return this.v.valuation(r.companyId!); }
  @CompanyScoped() @RequirePermission('inv.valuation.read') @Get('valuation/entries') entries(@Req() r: AuthedRequest, @Query() q: unknown) { return this.v.entries(r.companyId!, parse(z.object({ productId: uuid.optional(), from: date.optional(), to: date.optional(), limit: z.coerce.number().int().min(1).max(1000).optional() }), q)); }
  @CompanyScoped() @RequirePermission('inv.valuation.read') @Get('valuation/:productId') valuationConfig(@Req() r: AuthedRequest, @Param('productId', ParseUUIDPipe) id: string) { return this.v.getConfig(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('inv.valuation.read') @Get('valuation/:productId/layers') layers(@Req() r: AuthedRequest, @Param('productId', ParseUUIDPipe) id: string) { return this.v.layers(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('inv.valuation.manage') @Put('valuation/:productId') setValuation(@Req() r: AuthedRequest, @Param('productId', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.v.setConfig(r.companyId!, id, parse(z.object({ method: z.enum(['fifo', 'avg', 'standard']), standardCost: cost.nullable().optional() }), b)); }
  @CompanyScoped() @RequirePermission('inv.valuation.manage') @Post('valuation/:productId/revalue') revalue(@Req() r: AuthedRequest, @Param('productId', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.v.revalue(r.companyId!, r.user!, id, parse(z.object({ date, memo: z.string().max(300).nullable().optional(), newStandardCost: cost.optional(), valueAdjustment: qty.optional() }), b)); }
  @CompanyScoped() @RequirePermission('inv.valuation.read') @Get('landed-costs') landed(@Req() r: AuthedRequest) { return this.v.listLandedCosts(r.companyId!); }
  @CompanyScoped() @RequirePermission('inv.valuation.read') @Get('landed-costs/receipts') landedReceipts(@Req() r: AuthedRequest, @Query() q: unknown) { return this.v.receipts(r.companyId!, parse(z.object({ productId: uuid.optional() }), q).productId); }
  @CompanyScoped() @RequirePermission('inv.valuation.read') @Get('landed-costs/:id') landedOne(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.v.getLandedCost(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('inv.landed.manage') @Post('landed-costs') createLanded(@Req() r: AuthedRequest, @Body() b: unknown) { return this.v.createLandedCost(r.companyId!, r.user!, parse(z.object({ date, memo: z.string().max(300).nullable().optional(), basis: z.enum(['qty', 'value']), charges: z.array(z.object({ description: z.string().trim().min(1).max(120), amount: z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'a positive amount with up to 2 decimals') })).min(1).max(20), moveIds: z.array(uuid).min(1).max(200) }), b)); }
  // transfers
  @CompanyScoped() @RequirePermission('inv.transfers.read') @Get('transfers') transfers(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listTransfers(r.companyId!, parse(z.object({ status: z.enum(['draft', 'in_transit', 'received', 'cancelled']).optional() }), q).status); }
  @CompanyScoped() @RequirePermission('inv.transfers.read') @Get('transfers/:id') transfer(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getTransfer(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('inv.transfers.manage') @Post('transfers') createTransfer(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createTransfer(r.companyId!, r.user!, parse(z.object({ fromWarehouseId: uuid, toWarehouseId: uuid, memo: z.string().max(300).nullable().optional(), lines: z.array(z.object({ productId: uuid, variantId: uuid.nullable().optional(), qty: pos, uomId: uuid.nullable().optional(), fromLocationId: uuid.optional(), toLocationId: uuid.optional(), lotId: uuid.nullable().optional(), lotNo: z.string().trim().min(1).max(60).nullable().optional(), serials })).min(1).max(200) }), b)); }
  @CompanyScoped() @RequirePermission('inv.transfers.manage') @Post('transfers/:id/ship') ship(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.shipTransfer(r.companyId!, r.user!, id, parse(z.object({ date: date.optional() }), b ?? {}).date); }
  @CompanyScoped() @RequirePermission('inv.transfers.manage') @Post('transfers/:id/receive') receive(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.receiveTransfer(r.companyId!, r.user!, id, parse(z.object({ date: date.optional(), lines: z.array(z.object({ lineId: uuid, qty: pos })).min(1).optional() }), b ?? {})); }
  @CompanyScoped() @RequirePermission('inv.transfers.manage') @Post('transfers/:id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.cancelTransfer(r.companyId!, r.user!, id); }
}
