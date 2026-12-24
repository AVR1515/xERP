import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { controlIn, exceptionIn, periodQ, policyIn, privacyIn, resolveIn, ruleIn, runIn, simulateQ, testIn, yearQ } from './grc-rules';
import { GrcService } from './grc.service';

@ApiTags('grc')
@ApiBearerAuth()
@Controller('grc')
export class GrcController {
  constructor(private readonly s: GrcService) {}
  // segregation of duties
  @CompanyScoped() @RequirePermission('grc.sod.read') @Get('sod/rules') rules(@Req() r: AuthedRequest) { return this.s.rules(r.companyId!); }
  @CompanyScoped() @RequirePermission('grc.sod.manage') @Post('sod/rules/seed') seedRules(@Req() r: AuthedRequest) { return this.s.seedRules(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('grc.sod.manage') @Post('sod/rules') createRule(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createRule(r.companyId!, r.user!, parse(ruleIn, b)); }
  @CompanyScoped() @RequirePermission('grc.sod.read') @Get('sod/violations') violations(@Req() r: AuthedRequest) { return this.s.violations(r.companyId!); }
  @CompanyScoped() @RequirePermission('grc.sod.read') @Get('sod/simulate') simulate(@Req() r: AuthedRequest, @Query() q: unknown) { const x = parse(simulateQ, q); return this.s.simulate(r.companyId!, x.userId, x.addRoleId); }
  @CompanyScoped() @RequirePermission('grc.sod.read') @Get('sod/exceptions') exceptions(@Req() r: AuthedRequest) { return this.s.exceptions(r.companyId!); }
  @CompanyScoped() @RequirePermission('grc.sod.manage') @Post('sod/exceptions') addException(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addException(r.companyId!, r.user!, parse(exceptionIn, b)); }
  @CompanyScoped() @RequirePermission('grc.sod.manage') @Delete('sod/exceptions/:id') removeException(@Req() r: AuthedRequest, @Param('id') id: string) { return this.s.removeException(r.companyId!, r.user!, id); }
  // controls
  @CompanyScoped() @RequirePermission('grc.controls.read') @Get('controls') controls(@Req() r: AuthedRequest) { return this.s.controls(r.companyId!); }
  @CompanyScoped() @RequirePermission('grc.controls.manage') @Post('controls/seed') seedControls(@Req() r: AuthedRequest) { return this.s.seedControls(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('grc.controls.manage') @Post('controls') createControl(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createControl(r.companyId!, r.user!, parse(controlIn, b)); }
  @CompanyScoped() @RequirePermission('grc.controls.read') @Get('controls/:id/tests') tests(@Req() r: AuthedRequest, @Param('id') id: string) { return this.s.controlTests(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('grc.controls.test') @Post('controls/:id/tests') addTest(@Req() r: AuthedRequest, @Param('id') id: string, @Body() b: unknown) { return this.s.addTest(r.companyId!, r.user!, id, parse(testIn, b)); }
  // privacy
  @CompanyScoped() @RequirePermission('grc.privacy.read') @Get('privacy/requests') requests(@Req() r: AuthedRequest) { return this.s.requests(r.companyId!); }
  @CompanyScoped() @RequirePermission('grc.privacy.manage') @Post('privacy/requests') createRequest(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createRequest(r.companyId!, r.user!, parse(privacyIn, b)); }
  @CompanyScoped() @RequirePermission('grc.privacy.manage') @Post('privacy/requests/:id/verify') verify(@Req() r: AuthedRequest, @Param('id') id: string) { return this.s.verify(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('grc.privacy.fulfil') @Get('privacy/requests/:id/export') exportSubject(@Req() r: AuthedRequest, @Param('id') id: string) { return this.s.exportSubject(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('grc.privacy.manage') @Post('privacy/requests/:id/complete') complete(@Req() r: AuthedRequest, @Param('id') id: string, @Body() b: unknown) { return this.s.resolve(r.companyId!, r.user!, id, 'completed', parse(resolveIn, b).resolution); }
  @CompanyScoped() @RequirePermission('grc.privacy.manage') @Post('privacy/requests/:id/reject') reject(@Req() r: AuthedRequest, @Param('id') id: string, @Body() b: unknown) { return this.s.resolve(r.companyId!, r.user!, id, 'rejected', parse(resolveIn, b).resolution); }
  @CompanyScoped() @RequirePermission('grc.privacy.fulfil') @Post('privacy/requests/:id/erase') erase(@Req() r: AuthedRequest, @Param('id') id: string) { return this.s.erase(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('grc.privacy.read') @Get('privacy/opt-outs') optOuts(@Req() r: AuthedRequest) { return this.s.optOuts(r.companyId!); }
  // retention
  @CompanyScoped() @RequirePermission('grc.retention.read') @Get('retention/policies') policies(@Req() r: AuthedRequest) { return this.s.policies(r.companyId!); }
  @CompanyScoped() @RequirePermission('grc.retention.manage') @Put('retention/policies/:category') setPolicy(@Req() r: AuthedRequest, @Param('category') c: string, @Body() b: unknown) { return this.s.setPolicy(r.companyId!, r.user!, c, parse(policyIn, b)); }
  @CompanyScoped() @RequirePermission('grc.retention.manage') @Post('retention/run') run(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.runRetention(r.companyId!, r.user!, parse(runIn, b ?? {}).dryRun ?? true); }
  // external audit
  @CompanyScoped() @RequirePermission('grc.audit.read') @Get('audit/journal-testing') jet(@Req() r: AuthedRequest, @Query() q: unknown) { const x = parse(periodQ, q); return this.s.jet(r.companyId!, x.from, x.to); }
  @CompanyScoped() @RequirePermission('grc.audit.read') @Get('audit/package') pkg(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.auditPackage(r.companyId!, parse(yearQ, q).year); }
}
