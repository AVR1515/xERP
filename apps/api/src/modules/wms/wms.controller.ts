import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { WmsService } from './wms.service';
import { packIn, pickIn, putawayIn, ruleIn, settingsIn, uuid, waveIn } from './wms-rules';

const id = () => new ParseUUIDPipe();

@ApiTags('wms')
@ApiBearerAuth()
@Controller('wms')
export class WmsController {
  constructor(private readonly s: WmsService) {}
  @CompanyScoped() @RequirePermission('wms.setup.read') @Get('settings') settings(@Req() r: AuthedRequest) { return this.s.settings(r.companyId!); }
  @CompanyScoped() @RequirePermission('wms.setup.manage') @Put('settings') setStaging(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.setStaging(r.companyId!, r.user!, parse(settingsIn, b)); }
  @CompanyScoped() @RequirePermission('wms.setup.read') @Get('putaway-rules') rules(@Req() r: AuthedRequest) { return this.s.rules(r.companyId!); }
  @CompanyScoped() @RequirePermission('wms.setup.manage') @Post('putaway-rules') addRule(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addRule(r.companyId!, r.user!, parse(ruleIn, b)); }
  @CompanyScoped() @RequirePermission('wms.setup.manage') @Delete('putaway-rules/:id') removeRule(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.removeRule(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('wms.floor.operate') @Get('scan') scan(@Req() r: AuthedRequest, @Query() q: unknown) { const x = parse(z.object({ code: z.string().trim().min(1).max(80), warehouseId: uuid.optional() }), q); return this.s.scan(r.companyId!, x.code, x.warehouseId); }
  @CompanyScoped() @RequirePermission('wms.floor.operate') @Get('putaway/suggest') suggest(@Req() r: AuthedRequest, @Query() q: unknown) { const x = parse(z.object({ warehouseId: uuid, productId: uuid, qty: z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).default('1') }), q); return this.s.suggest(r.companyId!, x.warehouseId, x.productId, x.qty); }
  @CompanyScoped() @RequirePermission('wms.floor.operate') @Post('putaway') putaway(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.putaway(r.companyId!, r.user!, parse(putawayIn, b)); }
  @CompanyScoped() @RequirePermission('wms.waves.read') @Get('waves') waves(@Req() r: AuthedRequest) { return this.s.waves(r.companyId!); }
  @CompanyScoped() @RequirePermission('wms.waves.read') @Get('waves/:id') wave(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.wave(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('wms.waves.manage') @Post('waves') createWave(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createWave(r.companyId!, r.user!, parse(waveIn, b)); }
  @CompanyScoped() @RequirePermission('wms.waves.manage') @Post('waves/:id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.cancelWave(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('wms.floor.operate') @Post('tasks/:id/pick') pick(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.confirmPick(r.companyId!, r.user!, i, parse(pickIn, b)); }
  @CompanyScoped() @RequirePermission('wms.floor.operate') @Post('waves/:id/pack') pack(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.pack(r.companyId!, r.user!, i, parse(packIn, b)); }
  @CompanyScoped() @RequirePermission('wms.waves.read') @Get('stats') stats(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.stats(r.companyId!, parse(z.object({ days: z.coerce.number().int().min(1).max(365).optional() }), q).days); }
}
