import { Body, Controller, Get, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { InvGlService } from './inv-gl.service';

const uuid = z.string().uuid().nullable().optional();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

@ApiTags('inventory')
@ApiBearerAuth()
@Controller('inv/gl')
export class InvGlController {
  constructor(private readonly s: InvGlService) {}
  @CompanyScoped() @RequirePermission('inv.gl.read') @Get('settings') settings(@Req() r: AuthedRequest) { return this.s.getSettings(r.companyId!); }
  @CompanyScoped() @RequirePermission('inv.gl.manage') @Put('settings') setSettings(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.setSettings(r.companyId!, parse(z.object({ inventoryAccountId: uuid, cogsAccountId: uuid, grniAccountId: uuid, adjustmentAccountId: uuid, ppvAccountId: uuid, revaluationAccountId: uuid, autoPost: z.boolean().optional() }), b)); }
  @CompanyScoped() @RequirePermission('inv.gl.manage') @Post('setup') setup(@Req() r: AuthedRequest) { return this.s.setup(r.companyId!); }
  @CompanyScoped() @RequirePermission('inv.gl.read') @Get('pending') pending(@Req() r: AuthedRequest) { return this.s.pending(r.companyId!); }
  @CompanyScoped() @RequirePermission('inv.gl.manage') @Post('post-pending') postPending(@Req() r: AuthedRequest) { return this.s.postPending(r.companyId!); }
  @CompanyScoped() @RequirePermission('inv.gl.read') @Get('reconciliation') reconcile(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.reconcile(r.companyId!, parse(z.object({ asOf: date.optional() }), q).asOf); }
}
