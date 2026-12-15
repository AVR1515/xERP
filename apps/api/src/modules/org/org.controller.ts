import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { Authenticated, CompanyScoped, RequirePermission } from '../iam/permissions';
import { OrgService, type SpecKey } from './org.service';

const status = z.enum(['active', 'inactive']);
const createCompany = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{2,20}$/),
  name: z.string().min(1).max(200),
  baseCurrency: z.string().length(3).toUpperCase().optional(),
  country: z.string().length(2).toUpperCase().optional(),
  timezone: z.string().max(60).optional(),
  fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
});
const updateCompany = z.object({
  name: z.string().min(1).max(200).optional(),
  baseCurrency: z.string().length(3).toUpperCase().optional(),
  timezone: z.string().max(60).optional(),
  fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
  status: status.optional(),
  version: z.number().int(),
});
const legalEntity = z.object({ legalName: z.string().min(1).max(200), taxId: z.string().max(30).nullable().optional(), country: z.string().length(2).toUpperCase().optional(), state: z.string().max(60).nullable().optional(), status: status.optional() });
const branch = z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/), name: z.string().min(1).max(200), legalEntityId: z.string().uuid().nullable().optional(), address: z.string().max(500).nullable().optional(), status: status.optional() });
const department = z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/), name: z.string().min(1).max(200), parentId: z.string().uuid().nullable().optional(), status: status.optional() });
const withVersion = <T extends z.ZodRawShape>(s: z.ZodObject<T>) => s.partial().extend({ version: z.number().int() });

@ApiTags('org')
@ApiBearerAuth()
@Controller('org')
export class OrgController {
  constructor(private readonly org: OrgService) {}

  // Companies the signed-in user can operate in (used by the company switcher).
  @Authenticated() @Get('companies')
  listCompanies(@Req() req: AuthedRequest) { return this.org.listCompanies(req.user!); }

  @RequirePermission('org.companies.create') @Post('companies')
  createCompany(@Req() req: AuthedRequest, @Body() body: unknown) { return this.org.createCompany(req.user!, parse(createCompany, body)); }

  // Active company (X-Company-Id).
  @CompanyScoped() @RequirePermission('org.companies.read') @Get('company')
  getCompany(@Req() req: AuthedRequest) { return this.org.getCompany(req.companyId!); }

  @CompanyScoped() @RequirePermission('org.companies.update') @Patch('company')
  updateCompany(@Req() req: AuthedRequest, @Body() body: unknown) { return this.org.updateCompany(req.companyId!, parse(updateCompany, body)); }

  // ---- legal entities
  @CompanyScoped() @RequirePermission('org.structure.read') @Get('legal-entities')
  listLegalEntities(@Req() r: AuthedRequest) { return this.org.list('legalEntity', r.companyId!); }
  @CompanyScoped() @RequirePermission('org.structure.read') @Get('legal-entities/:id')
  getLegalEntity(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.org.get('legalEntity', r.companyId!, id); }
  @CompanyScoped() @RequirePermission('org.structure.manage') @Post('legal-entities')
  createLegalEntity(@Req() r: AuthedRequest, @Body() b: unknown) { return this.org.create('legalEntity', r.companyId!, parse(legalEntity, b)); }
  @CompanyScoped() @RequirePermission('org.structure.manage') @Patch('legal-entities/:id')
  updateLegalEntity(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.org.update('legalEntity', r.companyId!, id, parse(withVersion(legalEntity), b)); }
  @CompanyScoped() @RequirePermission('org.structure.manage') @Delete('legal-entities/:id')
  async deleteLegalEntity(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { await this.org.remove('legalEntity', r.companyId!, id); return { status: 'ok' }; }

  // ---- branches
  @CompanyScoped() @RequirePermission('org.structure.read') @Get('branches')
  listBranches(@Req() r: AuthedRequest) { return this.org.list('branch', r.companyId!); }
  @CompanyScoped() @RequirePermission('org.structure.read') @Get('branches/:id')
  getBranch(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.org.get('branch', r.companyId!, id); }
  @CompanyScoped() @RequirePermission('org.structure.manage') @Post('branches')
  createBranch(@Req() r: AuthedRequest, @Body() b: unknown) { return this.org.create('branch', r.companyId!, parse(branch, b)); }
  @CompanyScoped() @RequirePermission('org.structure.manage') @Patch('branches/:id')
  updateBranch(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.org.update('branch', r.companyId!, id, parse(withVersion(branch), b)); }
  @CompanyScoped() @RequirePermission('org.structure.manage') @Delete('branches/:id')
  async deleteBranch(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { await this.org.remove('branch', r.companyId!, id); return { status: 'ok' }; }

  // ---- departments
  @CompanyScoped() @RequirePermission('org.structure.read') @Get('departments')
  listDepartments(@Req() r: AuthedRequest) { return this.org.list('department', r.companyId!); }
  @CompanyScoped() @RequirePermission('org.structure.read') @Get('departments/:id')
  getDepartment(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.org.get('department', r.companyId!, id); }
  @CompanyScoped() @RequirePermission('org.structure.manage') @Post('departments')
  createDepartment(@Req() r: AuthedRequest, @Body() b: unknown) { return this.org.create('department', r.companyId!, parse(department, b)); }
  @CompanyScoped() @RequirePermission('org.structure.manage') @Patch('departments/:id')
  updateDepartment(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.org.update('department', r.companyId!, id, parse(withVersion(department), b)); }
  @CompanyScoped() @RequirePermission('org.structure.manage') @Delete('departments/:id')
  async deleteDepartment(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { await this.org.remove('department', r.companyId!, id); return { status: 'ok' }; }
}

export type { SpecKey };
