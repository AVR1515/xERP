import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { adjustmentIn, consolidateQ, groupIn, mapIn, memberIn, ruleIn } from './con-rules';
import { ConService } from './con.service';

const id = () => new ParseUUIDPipe();

@ApiTags('consolidation')
@ApiBearerAuth()
@Controller('con')
export class ConController {
  constructor(private readonly s: ConService) {}
  @CompanyScoped() @RequirePermission('con.groups.read') @Get('groups') groups(@Req() r: AuthedRequest) { return this.s.groups(r.companyId!); }
  @CompanyScoped() @RequirePermission('con.groups.read') @Get('groups/:id') get(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.get(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('con.groups.manage') @Post('groups') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(groupIn, b)); }
  @CompanyScoped() @RequirePermission('con.groups.manage') @Put('groups/:id/members/:member') member(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Param('member', id()) m: string, @Body() b: unknown) { return this.s.setMember(r.companyId!, r.user!, i, m, parse(memberIn, b ?? {})); }
  @CompanyScoped() @RequirePermission('con.groups.manage') @Delete('groups/:id/members/:member') unmember(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Param('member', id()) m: string) { return this.s.removeMember(r.companyId!, r.user!, i, m); }
  @CompanyScoped() @RequirePermission('con.groups.manage') @Post('groups/:id/maps') map(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.addMap(r.companyId!, r.user!, i, parse(mapIn, b)); }
  @CompanyScoped() @RequirePermission('con.groups.manage') @Delete('groups/:id/maps/:mapId') unmap(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Param('mapId', id()) m: string) { return this.s.removeMap(r.companyId!, r.user!, i, m); }
  @CompanyScoped() @RequirePermission('con.groups.manage') @Post('groups/:id/rules') rule(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.addRule(r.companyId!, r.user!, i, parse(ruleIn, b)); }
  @CompanyScoped() @RequirePermission('con.groups.manage') @Delete('groups/:id/rules/:ruleId') unrule(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Param('ruleId', id()) m: string) { return this.s.removeRule(r.companyId!, r.user!, i, m); }
  @CompanyScoped() @RequirePermission('con.adjustments.manage') @Post('groups/:id/adjustments') adjust(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.addAdjustment(r.companyId!, r.user!, i, parse(adjustmentIn, b)); }
  @CompanyScoped() @RequirePermission('con.adjustments.manage') @Delete('groups/:id/adjustments/:adjId') unadjust(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Param('adjId', id()) m: string) { return this.s.removeAdjustment(r.companyId!, r.user!, i, m); }
  @CompanyScoped() @RequirePermission('con.reports.read') @Get('groups/:id/consolidate') consolidate(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Query() q: unknown) { return this.s.consolidate(r.companyId!, r.user!, i, parse(consolidateQ, q)); }
}
