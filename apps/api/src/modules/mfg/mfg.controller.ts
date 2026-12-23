import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { bomLineIn, qty, routingOpIn, uuid } from './bom-rules';
import { MfgService } from './mfg.service';
import { CostingService } from './costing.service';
import { MrpService } from './mrp.service';
import { OrderService } from './order.service';
import { issueIn, orderIn, progressIn, reportIn } from './order-rules';

const eff = z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).refine((v) => Number(v) > 0 && Number(v) <= 200, 'between 0 and 200');
const cap = z.string().regex(/^\d{1,2}(\.\d{1,2})?$/).refine((v) => Number(v) > 0 && Number(v) <= 24, 'between 0 and 24');
const rate = z.string().regex(/^\d{1,10}(\.\d{1,4})?$/);
const outputIn = z.object({ productId: uuid, quantity: qty });
const note = z.string().trim().max(300).nullable().optional();

@ApiTags('mfg')
@ApiBearerAuth()
@Controller('mfg')
export class MfgController {
  constructor(private readonly s: MfgService) {}
  @CompanyScoped() @RequirePermission('mfg.workcenters.read') @Get('work-centers') wcs(@Req() r: AuthedRequest) { return this.s.workCenters(r.companyId!); }
  @CompanyScoped() @RequirePermission('mfg.workcenters.manage') @Post('work-centers') createWc(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createWorkCenter(r.companyId!, r.user!, parse(z.object({ code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(80), warehouseId: uuid.nullable().optional(), capacityHoursDay: cap.optional(), efficiencyPct: eff.optional(), laborRateHour: rate.optional(), overheadRateHour: rate.optional() }), b)); }
  @CompanyScoped() @RequirePermission('mfg.workcenters.manage') @Put('work-centers/:id') updateWc(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateWorkCenter(r.companyId!, r.user!, id, parse(z.object({ name: z.string().trim().min(1).max(80).optional(), capacityHoursDay: cap.optional(), efficiencyPct: eff.optional(), laborRateHour: rate.optional(), overheadRateHour: rate.optional(), status: z.enum(['active', 'inactive']).optional(), version: z.number().int() }), b)); }

  @CompanyScoped() @RequirePermission('mfg.bom.read') @Get('boms') boms(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.boms(r.companyId!, parse(z.object({ productId: uuid.optional(), status: z.enum(['draft', 'active', 'obsolete']).optional() }), q)); }
  @CompanyScoped() @RequirePermission('mfg.bom.read') @Get('boms/explode') explode(@Req() r: AuthedRequest, @Query() q: unknown) { const x = parse(z.object({ productId: uuid, quantity: qty.default('1') }), q); return this.s.explode(r.companyId!, x.productId, x.quantity); }
  @CompanyScoped() @RequirePermission('mfg.bom.read') @Get('boms/where-used/:productId') where(@Req() r: AuthedRequest, @Param('productId', ParseUUIDPipe) id: string) { return this.s.whereUsed(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('mfg.bom.read') @Get('boms/:id') bom(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.bom(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('mfg.bom.manage') @Post('boms') createBom(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createBom(r.companyId!, r.user!, parse(z.object({ productId: uuid, description: note, baseQuantity: qty.optional(), routingId: uuid.nullable().optional(), lines: z.array(bomLineIn).max(500), outputs: z.array(outputIn).max(50).optional() }), b)); }
  @CompanyScoped() @RequirePermission('mfg.bom.manage') @Put('boms/:id') updateBom(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateBom(r.companyId!, r.user!, id, parse(z.object({ description: note, baseQuantity: qty.optional(), routingId: uuid.nullable().optional(), lines: z.array(bomLineIn).max(500).optional(), outputs: z.array(outputIn).max(50).optional(), version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('mfg.bom.release') @Post('boms/:id/release') release(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.releaseBom(r.companyId!, r.user!, id, parse(z.object({ version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('mfg.bom.release') @Post('boms/:id/retire') retire(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.retireBom(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('mfg.bom.manage') @Post('boms/:id/new-version') newVersion(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.newVersion(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('mfg.bom.manage') @Delete('boms/:id') discard(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.discardBom(r.companyId!, r.user!, id); }

  @CompanyScoped() @RequirePermission('mfg.routing.read') @Get('routings') routings(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.routings(r.companyId!, parse(z.object({ productId: uuid.optional() }), q).productId); }
  @CompanyScoped() @RequirePermission('mfg.routing.read') @Get('routings/:id') routing(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.routing(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('mfg.routing.read') @Get('routings/:id/load') load(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) { return this.s.routingLoad(r.companyId!, id, parse(z.object({ quantity: qty.default('1') }), q).quantity); }
  @CompanyScoped() @RequirePermission('mfg.routing.manage') @Post('routings') createRouting(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createRouting(r.companyId!, r.user!, parse(z.object({ productId: uuid, description: note, ops: z.array(routingOpIn).max(100) }), b)); }
  @CompanyScoped() @RequirePermission('mfg.routing.manage') @Put('routings/:id') updateRouting(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateRouting(r.companyId!, r.user!, id, parse(z.object({ description: note, ops: z.array(routingOpIn).max(100).optional(), version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('mfg.bom.release') @Post('routings/:id/release') releaseRouting(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.releaseRouting(r.companyId!, r.user!, id); }
}

@ApiTags('mfg')
@ApiBearerAuth()
@Controller('mfg/orders')
export class MfgOrderController {
  constructor(private readonly s: OrderService) {}
  @CompanyScoped() @RequirePermission('mfg.orders.read') @Get() list(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.list(r.companyId!, parse(z.object({ status: z.enum(['draft', 'released', 'in_progress', 'completed', 'cancelled']).optional() }), q).status); }
  @CompanyScoped() @RequirePermission('mfg.orders.read') @Get('settings') settings(@Req() r: AuthedRequest) { return this.s.settings(r.companyId!); }
  @CompanyScoped() @RequirePermission('mfg.orders.manage') @Put('settings') setSettings(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.setSettings(r.companyId!, r.user!, parse(z.object({ wipAccountId: uuid.nullable().optional(), laborAppliedAccountId: uuid.nullable().optional(), overheadAppliedAccountId: uuid.nullable().optional(), varianceAccountId: uuid.nullable().optional() }), b)); }
  @CompanyScoped() @RequirePermission('mfg.orders.read') @Get(':id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('mfg.orders.manage') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(orderIn, b)); }
  @CompanyScoped() @RequirePermission('mfg.orders.manage') @Put(':id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(orderIn.pick({ quantity: true, plannedStart: true, plannedEnd: true, notes: true }).partial().extend({ version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('mfg.orders.manage') @Post(':id/release') release(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.release(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('mfg.orders.execute') @Post(':id/issue') issue(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.issue(r.companyId!, r.user!, id, parse(issueIn, b)); }
  @CompanyScoped() @RequirePermission('mfg.orders.execute') @Post(':id/report') report(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.report(r.companyId!, r.user!, id, parse(reportIn, b)); }
  @CompanyScoped() @RequirePermission('mfg.orders.execute') @Post(':id/ops/:opId/progress') progress(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('opId', ParseUUIDPipe) opId: string, @Body() b: unknown) { return this.s.progress(r.companyId!, r.user!, id, opId, parse(progressIn, b)); }
  @CompanyScoped() @RequirePermission('mfg.orders.execute') @Post(':id/complete') complete(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.complete(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('mfg.orders.manage') @Post(':id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.cancel(r.companyId!, r.user!, id); }
}

const isoD = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const qtyS = qty;

@ApiTags('mfg')
@ApiBearerAuth()
@Controller('mfg/mrp')
export class MfgMrpController {
  constructor(private readonly s: MrpService) {}
  @CompanyScoped() @RequirePermission('mfg.mrp.read') @Get('params') params(@Req() r: AuthedRequest) { return this.s.params(r.companyId!); }
  @CompanyScoped() @RequirePermission('mfg.mrp.manage') @Put('params/:productId') setParams(@Req() r: AuthedRequest, @Param('productId', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.setParams(r.companyId!, r.user!, id, parse(z.object({ procurement: z.enum(['make', 'buy']).optional(), leadTimeDays: z.number().int().min(0).max(365).optional(), safetyStock: qtyS.optional(), lotMin: qtyS.optional(), lotMultiple: qtyS.optional() }), b)); }
  @CompanyScoped() @RequirePermission('mfg.mrp.read') @Get('mps') mps(@Req() r: AuthedRequest) { return this.s.mps(r.companyId!); }
  @CompanyScoped() @RequirePermission('mfg.mrp.manage') @Post('mps') addMps(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addMps(r.companyId!, r.user!, parse(z.object({ productId: uuid, dueDate: isoD, quantity: qtyS, note: note }), b)); }
  @CompanyScoped() @RequirePermission('mfg.mrp.manage') @Delete('mps/:id') removeMps(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.removeMps(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('mfg.mrp.read') @Get('runs') runs(@Req() r: AuthedRequest) { return this.s.runs(r.companyId!); }
  @CompanyScoped() @RequirePermission('mfg.mrp.run') @Post('runs') run(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.run(r.companyId!, r.user!, parse(z.object({ startDate: isoD.optional(), horizonDays: z.number().int().min(1).max(730).optional(), warehouseId: uuid.nullable().optional(), includeSales: z.boolean().optional(), includeMps: z.boolean().optional() }), b)); }
  @CompanyScoped() @RequirePermission('mfg.mrp.read') @Get('runs/:id') getRun(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getRun(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('mfg.mrp.manage') @Post('items/:id/convert') convert(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.convert(r.companyId!, r.user!, id, parse(z.object({ sourceLocationId: uuid.optional(), outputLocationId: uuid.optional() }), b)); }
  @CompanyScoped() @RequirePermission('mfg.mrp.manage') @Post('items/:id/dismiss') dismiss(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.dismiss(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('mfg.mrp.read') @Get('capacity') capacity(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.capacity(r.companyId!, parse(z.object({ mode: z.enum(['finite', 'infinite']).default('infinite'), from: isoD.optional(), days: z.coerce.number().int().min(1).max(180).optional(), runId: uuid.optional() }), q)); }
}

@ApiTags('mfg')
@ApiBearerAuth()
@Controller('mfg/costing')
export class MfgCostingController {
  constructor(private readonly s: CostingService) {}
  @CompanyScoped() @RequirePermission('mfg.costing.read') @Get('rollup/:productId') rollup(@Req() r: AuthedRequest, @Param('productId', ParseUUIDPipe) id: string) { return this.s.rollupFor(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('mfg.costing.read') @Get('orders/:id') order(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.orderCosts(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('mfg.costing.read') @Get('variances') variances(@Req() r: AuthedRequest, @Query() q: unknown) { const x = parse(z.object({ from: isoD.optional(), to: isoD.optional() }), q); return this.s.variances(r.companyId!, x.from, x.to); }
}
