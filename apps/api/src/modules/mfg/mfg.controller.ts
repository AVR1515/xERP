import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { bomLineIn, qty, routingOpIn, uuid } from './bom-rules';
import { MfgService } from './mfg.service';

const eff = z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).refine((v) => Number(v) > 0 && Number(v) <= 200, 'between 0 and 200');
const cap = z.string().regex(/^\d{1,2}(\.\d{1,2})?$/).refine((v) => Number(v) > 0 && Number(v) <= 24, 'between 0 and 24');
const rate = z.string().regex(/^\d{1,10}(\.\d{1,4})?$/);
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
  @CompanyScoped() @RequirePermission('mfg.bom.manage') @Post('boms') createBom(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createBom(r.companyId!, r.user!, parse(z.object({ productId: uuid, description: note, baseQuantity: qty.optional(), routingId: uuid.nullable().optional(), lines: z.array(bomLineIn).max(500) }), b)); }
  @CompanyScoped() @RequirePermission('mfg.bom.manage') @Put('boms/:id') updateBom(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateBom(r.companyId!, r.user!, id, parse(z.object({ description: note, baseQuantity: qty.optional(), routingId: uuid.nullable().optional(), lines: z.array(bomLineIn).max(500).optional(), version: z.number().int() }), b)); }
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
