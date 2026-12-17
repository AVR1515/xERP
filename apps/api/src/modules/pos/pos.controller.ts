import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { PosService } from './pos.service';

const uuid = z.string().uuid();
const money = z.string().regex(/^\d{1,14}(\.\d{1,2})?$/, 'an amount with at most two decimals');
const posMoney = money.refine((v) => Number(v) > 0, 'must be greater than zero');
const qty = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/).refine((v) => Number(v) > 0, 'must be greater than zero');
const price = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);
const pct = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/).refine((v) => Number(v) <= 100, 'at most 100');
const acct = uuid.nullable().optional();
const saleBody = z.object({
  clientId: uuid, registerId: uuid, soldAt: z.string().datetime().optional(), customerId: uuid.nullable().optional(), expectedTotal: money.optional(),
  lines: z.array(z.object({ productId: uuid, qty, unitPrice: price.optional(), discountPct: pct.optional() })).min(1).max(200),
  payments: z.array(z.object({ method: z.enum(['cash', 'card', 'other']), amount: posMoney })).min(1).max(10),
});

@ApiTags('pos')
@ApiBearerAuth()
@Controller('pos')
export class PosController {
  constructor(private readonly s: PosService) {}
  @CompanyScoped() @RequirePermission('pos.settings.manage') @Get('settings') settings(@Req() r: AuthedRequest) { return this.s.getSettings(r.companyId!); }
  @CompanyScoped() @RequirePermission('pos.settings.manage') @Put('settings') setSettings(@Req() r: AuthedRequest, @Body() b: unknown) {
    return this.s.setSettings(r.companyId!, parse(z.object({ cashAccountId: acct, cardAccountId: acct, revenueAccountId: acct, taxAccountId: acct, overShortAccountId: acct, taxRate: z.string().regex(/^(0(\.\d{1,6})?|1(\.0{1,6})?)$/, 'a fraction between 0 and 1').optional() }), b));
  }
  @CompanyScoped() @RequirePermission('pos.sales.create') @Get('registers') registers(@Req() r: AuthedRequest) { return this.s.listRegisters(r.companyId!); }
  @CompanyScoped() @RequirePermission('pos.settings.manage') @Post('registers') createRegister(@Req() r: AuthedRequest, @Body() b: unknown) {
    return this.s.createRegister(r.companyId!, r.user!, parse(z.object({ code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(100), warehouseId: uuid, locationId: uuid.nullable().optional() }), b));
  }
  @CompanyScoped() @RequirePermission('pos.settings.manage') @Patch('registers/:id') updateRegister(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) {
    return this.s.updateRegister(r.companyId!, r.user!, id, parse(z.object({ name: z.string().trim().min(1).max(100).optional(), active: z.boolean().optional() }), b));
  }
  @CompanyScoped() @RequirePermission('pos.sales.create') @Get('registers/:id/catalog') catalog(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.catalog(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('pos.sales.create') @Get('registers/:id/shift') current(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.currentShift(r.companyId!, id).then((x) => x ?? { open: false }); }

  @CompanyScoped() @RequirePermission('pos.shifts.read') @Get('shifts') shifts(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listShifts(r.companyId!, parse(z.object({ registerId: uuid.optional(), status: z.enum(['open', 'closed']).optional() }), q)); }
  @CompanyScoped() @RequirePermission('pos.shifts.read') @Get('shifts/:id') shift(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getShift(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('pos.shifts.operate') @Post('shifts') open(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.openShift(r.companyId!, r.user!, parse(z.object({ registerId: uuid, openingCash: money }), b)); }
  @CompanyScoped() @RequirePermission('pos.shifts.operate') @Post('shifts/:id/cash') cash(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) {
    return this.s.cashMovement(r.companyId!, r.user!, id, parse(z.object({ kind: z.enum(['in', 'out']), amount: posMoney, reason: z.string().trim().min(1).max(200) }), b));
  }
  @CompanyScoped() @RequirePermission('pos.shifts.operate') @Post('shifts/:id/close') close(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) {
    return this.s.closeShift(r.companyId!, r.user!, id, parse(z.object({ countedCash: money, notes: z.string().max(500).nullable().optional() }), b));
  }

  @CompanyScoped() @RequirePermission('pos.sales.create') @Post('sales') sale(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createSale(r.companyId!, r.user!, parse(saleBody, b)); }
  @CompanyScoped() @RequirePermission('pos.sales.create') @Post('sales/sync') sync(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.sync(r.companyId!, r.user!, parse(z.object({ sales: z.array(saleBody).min(1).max(200) }), b).sales); }
  @CompanyScoped() @RequirePermission('pos.sales.read') @Get('sales') sales(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.listSales(r.companyId!, parse(z.object({ shiftId: uuid.optional(), registerId: uuid.optional(), status: z.enum(['completed', 'voided']).optional() }), q)); }
  @CompanyScoped() @RequirePermission('pos.sales.read') @Get('sales/:id') getSale(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getSale(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('pos.sales.void') @Post('sales/:id/void') void(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.voidSale(r.companyId!, r.user!, id, parse(z.object({ reason: z.string().trim().min(1).max(300) }), b).reason); }
  @CompanyScoped() @RequirePermission('pos.settings.manage') @Post('gl/post-pending') postPending(@Req() r: AuthedRequest) { return this.s.postPending(r.companyId!); }
}
