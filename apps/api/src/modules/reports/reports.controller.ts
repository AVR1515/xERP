import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { definitionSchema } from './report-rules';
import { DashboardsService } from './dashboards.service';
import { ReportsService } from './reports.service';
import { SchedulesService } from './schedules.service';
import { scheduleSchema } from './schedule-rules';

const uuid = z.string().uuid();
const meta = { name: z.string().trim().min(1).max(120), description: z.string().max(500).nullable().optional(), shared: z.boolean().optional() };
const exportBody = z.object({ format: z.enum(['csv', 'xlsx', 'pdf']), title: z.string().trim().max(120).optional(), definition: definitionSchema.optional(), reportId: uuid.optional() }).refine((v) => !!v.definition !== !!v.reportId, 'Send either a definition or a reportId');

@ApiTags('reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(private readonly s: ReportsService) {}
  @CompanyScoped() @RequirePermission('rpt.reports.run') @Get('datasets') datasets(@Req() r: AuthedRequest) { return this.s.datasets(r.user!); }
  @CompanyScoped() @RequirePermission('rpt.reports.run') @Get('presets') presets(@Req() r: AuthedRequest) { return this.s.presets(r.user!); }
  @CompanyScoped() @RequirePermission('rpt.reports.run') @Post('run') run(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.run(r.companyId!, r.user!, parse(definitionSchema, b)); }
  @CompanyScoped() @RequirePermission('rpt.reports.export') @Post('export') async export(@Req() r: AuthedRequest, @Res() res: Response, @Body() b: unknown) {
    const p = parse(exportBody, b);
    const saved = p.reportId ? await this.s.get(r.companyId!, r.user!, p.reportId) : null;
    const def = saved ? definitionSchema.parse(saved.definition) : p.definition!;
    const f = await this.s.export(r.companyId!, r.user!, def, p.format, p.title ?? saved?.name ?? 'Report');
    res.setHeader('Content-Type', f.type); res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Report-Truncated', String(f.truncated)); res.send(f.body);
  }
  @CompanyScoped() @RequirePermission('rpt.reports.run') @Get('saved') list(@Req() r: AuthedRequest) { return this.s.list(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('rpt.reports.run') @Get('saved/:id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('rpt.reports.run') @Post('saved/:id/run') async runSaved(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { const x = await this.s.get(r.companyId!, r.user!, id); return this.s.run(r.companyId!, r.user!, definitionSchema.parse(x.definition)); }
  @CompanyScoped() @RequirePermission('rpt.reports.manage') @Post('saved') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(z.object({ ...meta, definition: definitionSchema }), b)); }
  @CompanyScoped() @RequirePermission('rpt.reports.manage') @Put('saved/:id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(z.object({ name: meta.name.optional(), description: meta.description, shared: meta.shared, definition: definitionSchema.optional(), version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('rpt.reports.manage') @Delete('saved/:id') remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(r.companyId!, r.user!, id); }
}

const dashMeta = { name: z.string().trim().min(1).max(120), description: z.string().max(500).nullable().optional(), shared: z.boolean().optional(), roleIds: z.array(uuid).max(50).optional(), position: z.number().int().min(0).max(1000).optional() };

@ApiTags('reports')
@ApiBearerAuth()
@Controller('dashboards')
export class DashboardsController {
  constructor(private readonly s: DashboardsService) {}
  @CompanyScoped() @RequirePermission('rpt.dashboards.view') @Get() list(@Req() r: AuthedRequest) { return this.s.list(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('rpt.dashboards.view') @Get('presets') presets() { return this.s.presets(); }
  @CompanyScoped() @RequirePermission('rpt.dashboards.view') @Get(':id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('rpt.dashboards.view') @Get(':id/data') data(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.data(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('rpt.dashboards.manage') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(z.object({ ...dashMeta, widgets: z.array(z.unknown()).max(24) }), b)); }
  @CompanyScoped() @RequirePermission('rpt.dashboards.manage') @Post('presets/:presetId') install(@Req() r: AuthedRequest, @Param('presetId') presetId: string, @Body() b: unknown) { return this.s.install(r.companyId!, r.user!, presetId, parse(z.object({ roleIds: z.array(uuid).max(50).optional() }), b ?? {}).roleIds); }
  @CompanyScoped() @RequirePermission('rpt.dashboards.manage') @Put(':id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(z.object({ name: dashMeta.name.optional(), description: dashMeta.description, shared: dashMeta.shared, roleIds: dashMeta.roleIds, position: dashMeta.position, widgets: z.array(z.unknown()).max(24).optional(), version: z.number().int() }), b)); }
  @CompanyScoped() @RequirePermission('rpt.dashboards.manage') @Delete(':id') remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(r.companyId!, r.user!, id); }
}

@ApiTags('reports') @ApiBearerAuth() @Controller('reports/schedules')
export class SchedulesController {
  constructor(private readonly s: SchedulesService) {}
  @CompanyScoped() @RequirePermission('rpt.schedules.manage') @Get() list(@Req() r: AuthedRequest) { return this.s.list(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('rpt.schedules.manage') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(scheduleSchema, b)); }
  @CompanyScoped() @RequirePermission('rpt.schedules.manage') @Put(':id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { const p = parse(scheduleSchema.and(z.object({ version: z.number().int() })), b); return this.s.update(r.companyId!, r.user!, id, p); }
  @CompanyScoped() @RequirePermission('rpt.schedules.manage') @Delete(':id') remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('rpt.schedules.manage') @Post(':id/run') run(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.runNow(r.companyId!, r.user!, id); }
}

@ApiTags('reports') @ApiBearerAuth() @Controller('reports/inbox')
export class ReportInboxController {
  constructor(private readonly s: SchedulesService) {}
  @CompanyScoped() @RequirePermission('rpt.reports.run') @Get() list(@Req() r: AuthedRequest) { return this.s.inbox(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('rpt.reports.run') @Get(':id/download') async download(@Req() r: AuthedRequest, @Res() res: Response, @Param('id', ParseUUIDPipe) id: string) {
    const f = await this.s.download(r.companyId!, r.user!, id);
    res.setHeader('Content-Type', f.type); res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`); res.setHeader('X-Content-Type-Options', 'nosniff'); res.send(f.body);
  }
  @CompanyScoped() @RequirePermission('rpt.reports.run') @Delete(':id') remove(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.removeInbox(r.companyId!, r.user!, id); }
}
