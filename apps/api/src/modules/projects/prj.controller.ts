import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { billMilestoneIn, billTimeIn, costIn, idsIn, projectIn, projectUpdateIn, resourceIn, resourceUpdateIn, taskIn, taskUpdateIn, timeIn, uuid } from './prj-rules';
import { PrjService } from './prj.service';

const id = () => new ParseUUIDPipe();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

@ApiTags('projects')
@ApiBearerAuth()
@Controller('prj')
export class PrjController {
  constructor(private readonly s: PrjService) {}
  @CompanyScoped() @RequirePermission('prj.resources.read') @Get('resources') resources(@Req() r: AuthedRequest) { return this.s.resources(r.companyId!); }
  @CompanyScoped() @RequirePermission('prj.resources.manage') @Post('resources') addResource(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addResource(r.companyId!, r.user!, parse(resourceIn, b)); }
  @CompanyScoped() @RequirePermission('prj.resources.manage') @Put('resources/:id') updateResource(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.updateResource(r.companyId!, r.user!, i, parse(resourceUpdateIn, b)); }
  @CompanyScoped() @RequirePermission('prj.projects.read') @Get('projects') projects(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.projects(r.companyId!, parse(z.object({ status: z.enum(['planning', 'active', 'on_hold', 'completed', 'cancelled']).optional() }), q).status); }
  @CompanyScoped() @RequirePermission('prj.projects.read') @Get('projects/:id') project(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.getProject(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('prj.projects.read') @Get('projects/:id/summary') summary(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.summary(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('prj.projects.manage') @Post('projects') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createProject(r.companyId!, r.user!, parse(projectIn, b)); }
  @CompanyScoped() @RequirePermission('prj.projects.manage') @Put('projects/:id') update(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.updateProject(r.companyId!, r.user!, i, parse(projectUpdateIn, b)); }
  @CompanyScoped() @RequirePermission('prj.projects.read') @Get('projects/:id/tasks') tasks(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.tasks(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('prj.projects.manage') @Post('projects/:id/tasks') addTask(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.addTask(r.companyId!, r.user!, i, parse(taskIn, b)); }
  @CompanyScoped() @RequirePermission('prj.projects.manage') @Put('tasks/:id') updateTask(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.updateTask(r.companyId!, r.user!, i, parse(taskUpdateIn, b)); }
  @CompanyScoped() @RequirePermission('prj.projects.manage') @Delete('tasks/:id') removeTask(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.removeTask(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('prj.projects.read') @Get('projects/:id/costs') costs(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.costs(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('prj.projects.manage') @Post('projects/:id/costs') addCost(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.addCost(r.companyId!, r.user!, i, parse(costIn, b)); }
  @CompanyScoped() @RequirePermission('prj.time.read') @Get('time') time(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.time(r.companyId!, parse(z.object({ projectId: uuid.optional(), resourceId: uuid.optional(), status: z.enum(['draft', 'submitted', 'approved', 'rejected', 'invoiced']).optional(), from: date.optional(), to: date.optional() }), q)); }
  @CompanyScoped() @RequirePermission('prj.time.log') @Post('time') log(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.logTime(r.companyId!, r.user!, parse(timeIn, b)); }
  @CompanyScoped() @RequirePermission('prj.time.log') @Delete('time/:id') removeTime(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.removeTime(r.companyId!, r.user!, i); }
  @CompanyScoped() @RequirePermission('prj.time.log') @Post('time/submit') submit(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.submit(r.companyId!, r.user!, parse(idsIn, b).ids); }
  @CompanyScoped() @RequirePermission('prj.time.approve') @Post('time/approve') approve(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.approve(r.companyId!, r.user!, parse(idsIn, b).ids); }
  @CompanyScoped() @RequirePermission('prj.time.approve') @Post('time/reject') reject(@Req() r: AuthedRequest, @Body() b: unknown) { const x = parse(idsIn, b); return this.s.reject(r.companyId!, r.user!, x.ids, x.reason); }
  @CompanyScoped() @RequirePermission('prj.billing.manage') @Post('projects/:id/bill-time') billTime(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.billTime(r.companyId!, r.user!, i, parse(billTimeIn, b)); }
  @CompanyScoped() @RequirePermission('prj.billing.manage') @Post('tasks/:id/bill-milestone') billMilestone(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.billMilestone(r.companyId!, r.user!, i, parse(billMilestoneIn, b)); }
  @CompanyScoped() @RequirePermission('prj.projects.read') @Get('projects/:id/invoices') invoices(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.invoices(r.companyId!, i); }
}
