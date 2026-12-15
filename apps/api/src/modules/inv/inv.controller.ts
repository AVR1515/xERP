import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { InvService } from './inv.service';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const qty = z.string().regex(/^-?\d{1,14}(\.\d{1,6})?$/, 'a decimal string');
const pos = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a positive decimal string');
const code = z.string().trim().min(1).max(30).regex(/^[A-Za-z0-9._-]+$/, 'letters, digits, . _ -');
const status = z.enum(['active', 'inactive']);
const addr = z.record(z.string(), z.string().max(120)).optional();
const moveLine = z.object({ productId: uuid, variantId: uuid.nullable().optional(), locationId: uuid, qty, uomId: uuid.nullable().optional() });

@ApiTags('inventory')
@ApiBearerAuth()
@Controller('inv')
export class InvController {
  constructor(private readonly s: InvService) {}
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
  // transfers
  @CompanyScoped() @RequirePermission('inv.transfers.read') @Get('transfers') transfers(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listTransfers(r.companyId!, parse(z.object({ status: z.enum(['draft', 'in_transit', 'received', 'cancelled']).optional() }), q).status); }
  @CompanyScoped() @RequirePermission('inv.transfers.read') @Get('transfers/:id') transfer(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getTransfer(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('inv.transfers.manage') @Post('transfers') createTransfer(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createTransfer(r.companyId!, r.user!, parse(z.object({ fromWarehouseId: uuid, toWarehouseId: uuid, memo: z.string().max(300).nullable().optional(), lines: z.array(z.object({ productId: uuid, variantId: uuid.nullable().optional(), qty: pos, uomId: uuid.nullable().optional(), fromLocationId: uuid.optional(), toLocationId: uuid.optional() })).min(1).max(200) }), b)); }
  @CompanyScoped() @RequirePermission('inv.transfers.manage') @Post('transfers/:id/ship') ship(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.shipTransfer(r.companyId!, r.user!, id, parse(z.object({ date: date.optional() }), b ?? {}).date); }
  @CompanyScoped() @RequirePermission('inv.transfers.manage') @Post('transfers/:id/receive') receive(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.receiveTransfer(r.companyId!, r.user!, id, parse(z.object({ date: date.optional(), lines: z.array(z.object({ lineId: uuid, qty: pos })).min(1).optional() }), b ?? {})); }
  @CompanyScoped() @RequirePermission('inv.transfers.manage') @Post('transfers/:id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.cancelTransfer(r.companyId!, r.user!, id); }
}
