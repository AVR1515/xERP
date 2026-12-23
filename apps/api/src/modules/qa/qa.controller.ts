import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { QaService } from './qa.service';
import { capaIn, dispositionIn, inspectionIn, ncrIn, planIn, resultIn } from './qa-rules';

const id = () => new ParseUUIDPipe();
const status = z.object({ status: z.string().max(20).optional() });

@ApiTags('qa')
@ApiBearerAuth()
@Controller('qa')
export class QaController {
  constructor(private readonly s: QaService) {}
  @CompanyScoped() @RequirePermission('qa.plans.read') @Get('plans') plans(@Req() r: AuthedRequest) { return this.s.plans(r.companyId!); }
  @CompanyScoped() @RequirePermission('qa.plans.read') @Get('plans/:id') plan(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.plan(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('qa.plans.manage') @Post('plans') createPlan(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createPlan(r.companyId!, r.user!, parse(planIn, b)); }
  @CompanyScoped() @RequirePermission('qa.plans.manage') @Patch('plans/:id') updatePlan(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.updatePlan(r.companyId!, r.user!, i, parse(z.object({ status: z.enum(['active', 'inactive']).optional(), blocking: z.boolean().optional(), version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('qa.inspections.read') @Get('inspections') inspections(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.inspections(r.companyId!, parse(status, q).status); }
  @CompanyScoped() @RequirePermission('qa.inspections.read') @Get('inspections/:id') inspection(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.inspection(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('qa.inspections.execute') @Post('inspections') createInspection(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createInspection(r.companyId!, r.user!, parse(inspectionIn, b)); }
  @CompanyScoped() @RequirePermission('qa.inspections.execute') @Post('inspections/:id/results') record(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.record(r.companyId!, r.user!, i, parse(resultIn, b)); }
  @CompanyScoped() @RequirePermission('qa.ncr.read') @Get('ncrs') ncrs(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.ncrs(r.companyId!, parse(status, q).status); }
  @CompanyScoped() @RequirePermission('qa.ncr.read') @Get('ncrs/:id') ncr(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.ncr(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('qa.ncr.manage') @Post('ncrs') createNcr(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createNcr(r.companyId!, r.user!, parse(ncrIn, b)); }
  @CompanyScoped() @RequirePermission('qa.ncr.manage') @Post('ncrs/:id/disposition') disposition(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.disposition(r.companyId!, r.user!, i, parse(dispositionIn, b)); }
  @CompanyScoped() @RequirePermission('qa.ncr.manage') @Post('ncrs/:id/close') closeNcr(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.closeNcr(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('qa.capa.read') @Get('capas') capas(@Req() r: AuthedRequest) { return this.s.capas(r.companyId!); }
  @CompanyScoped() @RequirePermission('qa.capa.read') @Get('capas/:id') capa(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.capa(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('qa.capa.manage') @Post('capas') createCapa(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createCapa(r.companyId!, r.user!, parse(capaIn, b)); }
  @CompanyScoped() @RequirePermission('qa.capa.manage') @Post('capas/:id/actions') addAction(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.addAction(r.companyId!, r.user!, i, parse(capaIn.shape.actions.unwrap().element, b)); }
  @CompanyScoped() @RequirePermission('qa.capa.manage') @Post('capas/:id/actions/:actionId/done') done(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Param('actionId', id()) a: string) { return this.s.completeAction(r.companyId!, r.user!, i, a); }
  @CompanyScoped() @RequirePermission('qa.capa.manage') @Post('capas/:id/verify') verify(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.verify(r.companyId!, r.user!, i, parse(z.object({ effectiveness: z.string().trim().min(5).max(500) }), b).effectiveness); }
  @CompanyScoped() @RequirePermission('qa.capa.manage') @Post('capas/:id/close') closeCapa(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.closeCapa(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('qa.inspections.read') @Get('summary') summary(@Req() r: AuthedRequest) { return this.s.summary(r.companyId!); }
}
