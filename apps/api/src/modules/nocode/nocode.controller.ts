import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { formIn, formUpdate, NoCodeService, ruleIn, ruleUpdate, simulateIn, submitIn } from './nocode.service';

@ApiTags('nocode')
@ApiBearerAuth()
@Controller('nocode')
export class NoCodeController {
  constructor(private readonly s: NoCodeService) {}
  @CompanyScoped() @RequirePermission('nocode.forms.read') @Get('forms') forms(@Req() r: AuthedRequest) { return this.s.forms(r.companyId!, false); }
  @CompanyScoped() @RequirePermission('nocode.forms.submit') @Get('forms/published') published(@Req() r: AuthedRequest) { return this.s.forms(r.companyId!, true); }
  @CompanyScoped() @RequirePermission('nocode.forms.manage') @Post('forms') createForm(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createForm(r.companyId!, r.user!, parse(formIn, b)); }
  @CompanyScoped() @RequirePermission('nocode.forms.read') @Get('forms/:code') form(@Req() r: AuthedRequest, @Param('code') code: string) { return this.s.getForm(r.companyId!, code); }
  @CompanyScoped() @RequirePermission('nocode.forms.manage') @Put('forms/:code') updateForm(@Req() r: AuthedRequest, @Param('code') code: string, @Body() b: unknown) { return this.s.updateForm(r.companyId!, r.user!, code, parse(formUpdate, b)); }
  @CompanyScoped() @RequirePermission('nocode.forms.submit') @Post('forms/:code/submit') submit(@Req() r: AuthedRequest, @Param('code') code: string, @Body() b: unknown) { return this.s.submit(r.companyId!, r.user!, code, parse(submitIn, b).data); }
  @CompanyScoped() @RequirePermission('nocode.forms.read') @Get('forms/:code/submissions') submissions(@Req() r: AuthedRequest, @Param('code') code: string) { return this.s.submissions(r.companyId!, code); }

  @CompanyScoped() @RequirePermission('nocode.rules.read') @Get('rules') rules(@Req() r: AuthedRequest) { return this.s.rules(r.companyId!); }
  @CompanyScoped() @RequirePermission('nocode.rules.manage') @Post('rules') createRule(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createRule(r.companyId!, r.user!, parse(ruleIn, b)); }
  @CompanyScoped() @RequirePermission('nocode.rules.manage') @Put('rules/:id') updateRule(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.updateRule(r.companyId!, r.user!, id, parse(ruleUpdate, b)); }
  @CompanyScoped() @RequirePermission('nocode.rules.manage') @Delete('rules/:id') removeRule(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.removeRule(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('nocode.rules.read') @Get('rules/:id/runs') runs(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.runs(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('nocode.rules.read') @Post('rules/:id/simulate') simulate(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.simulate(r.companyId!, id, parse(simulateIn, b).event); }
}
