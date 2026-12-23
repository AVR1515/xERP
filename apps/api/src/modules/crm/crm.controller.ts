import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { activityIn, campaignIn, convertIn, leadIn, leadStatusIn, oppIn, oppUpdateIn, stageMoveIn, stageUpdateIn, uuid } from './crm-rules';
import { CrmService } from './crm.service';

const id = () => new ParseUUIDPipe();

@ApiTags('crm')
@ApiBearerAuth()
@Controller('crm')
export class CrmController {
  constructor(private readonly s: CrmService) {}
  @CompanyScoped() @RequirePermission('crm.pipeline.read') @Get('summary') summary(@Req() r: AuthedRequest) { return this.s.summary(r.companyId!); }
  @CompanyScoped() @RequirePermission('crm.pipeline.read') @Get('stages') stages(@Req() r: AuthedRequest) { return this.s.stages(r.companyId!); }
  @CompanyScoped() @RequirePermission('crm.pipeline.manage') @Put('stages/:id') stage(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.updateStage(r.companyId!, r.user!, i, parse(stageUpdateIn, b)); }
  @CompanyScoped() @RequirePermission('crm.campaigns.read') @Get('campaigns') campaigns(@Req() r: AuthedRequest) { return this.s.campaigns(r.companyId!); }
  @CompanyScoped() @RequirePermission('crm.campaigns.manage') @Post('campaigns') addCampaign(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addCampaign(r.companyId!, r.user!, parse(campaignIn, b)); }
  @CompanyScoped() @RequirePermission('crm.leads.read') @Get('leads') leads(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.leads(r.companyId!, parse(z.object({ status: z.enum(['new', 'working', 'qualified', 'disqualified', 'converted']).optional(), ownerId: uuid.optional() }), q)); }
  @CompanyScoped() @RequirePermission('crm.leads.manage') @Post('leads') addLead(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createLead(r.companyId!, r.user!, parse(leadIn, b)); }
  @CompanyScoped() @RequirePermission('crm.leads.manage') @Post('leads/:id/status') leadStatus(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.setLeadStatus(r.companyId!, r.user!, i, parse(leadStatusIn, b)); }
  @CompanyScoped() @RequirePermission('crm.leads.convert') @Post('leads/:id/convert') convert(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.convert(r.companyId!, r.user!, i, parse(convertIn, b)); }
  @CompanyScoped() @RequirePermission('crm.pipeline.read') @Get('opportunities') opps(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.opportunities(r.companyId!, parse(z.object({ status: z.enum(['open', 'won', 'lost']).optional(), stageId: uuid.optional(), ownerId: uuid.optional() }), q)); }
  @CompanyScoped() @RequirePermission('crm.pipeline.read') @Get('opportunities/:id') opp(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.opportunity(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('crm.pipeline.manage') @Post('opportunities') addOpp(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createOpportunity(r.companyId!, r.user!, parse(oppIn, b)); }
  @CompanyScoped() @RequirePermission('crm.pipeline.manage') @Put('opportunities/:id') updateOpp(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.updateOpportunity(r.companyId!, r.user!, i, parse(oppUpdateIn, b)); }
  @CompanyScoped() @RequirePermission('crm.pipeline.manage') @Post('opportunities/:id/stage') move(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.moveStage(r.companyId!, r.user!, i, parse(stageMoveIn, b)); }
  @CompanyScoped() @RequirePermission('crm.activities.read') @Get('activities') activities(@Req() r: AuthedRequest, @Query() q: unknown) { const x = parse(z.object({ leadId: uuid.optional(), opportunityId: uuid.optional(), ownerId: uuid.optional(), open: z.enum(['true', 'false']).optional() }), q); return this.s.activities(r.companyId!, { ...x, open: x.open === undefined ? undefined : x.open === 'true' }); }
  @CompanyScoped() @RequirePermission('crm.activities.manage') @Post('activities') addActivity(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addActivity(r.companyId!, r.user!, parse(activityIn, b)); }
  @CompanyScoped() @RequirePermission('crm.activities.manage') @Post('activities/:id/complete') complete(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.completeActivity(r.companyId!, r.user!, i); }
}
