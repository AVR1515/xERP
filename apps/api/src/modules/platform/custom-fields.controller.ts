import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { FIELD_TYPES, configSchema } from './custom-fields';
import { CustomFieldsService } from './custom-fields.service';

const entityType = z.string().regex(/^[a-z][a-z0-9_.]{1,60}$/);
const create = z.object({
  entityType,
  key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/, 'key must be lowercase letters, digits and "_"'),
  label: z.string().trim().min(1).max(100),
  type: z.enum(FIELD_TYPES),
  required: z.boolean().optional(),
  config: configSchema.optional(),
  sortOrder: z.number().int().min(-10_000).max(10_000).optional(),
});
const update = create.pick({ label: true, required: true, config: true, sortOrder: true }).partial().extend({ active: z.boolean().optional(), version: z.number().int() });

@ApiTags('custom-fields')
@ApiBearerAuth()
@Controller()
export class CustomFieldsController {
  constructor(private readonly cf: CustomFieldsService) {}

  @CompanyScoped() @RequirePermission('platform.customfields.read') @Get('custom-fields')
  list(@Req() r: AuthedRequest, @Query() q: unknown) {
    const x = parse(z.object({ entityType: entityType.optional(), includeInactive: z.enum(['true', 'false']).optional() }), q);
    return this.cf.definitions(r.companyId!, x.entityType, x.includeInactive === 'true');
  }
  @CompanyScoped() @RequirePermission('platform.customfields.manage') @Post('custom-fields')
  create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.cf.createDefinition(r.companyId!, parse(create, b)); }
  @CompanyScoped() @RequirePermission('platform.customfields.manage') @Patch('custom-fields/:id')
  update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.cf.updateDefinition(r.companyId!, id, parse(update, b)); }

  @CompanyScoped() @RequirePermission('platform.customfields.read') @Get('records/:entityType/:entityId/custom-fields')
  get(@Req() r: AuthedRequest, @Param() p: unknown) {
    const x = parse(z.object({ entityType, entityId: z.string().uuid() }), p);
    return this.cf.get(r.companyId!, x.entityType, x.entityId);
  }
  @CompanyScoped() @RequirePermission('platform.customfields.write') @Put('records/:entityType/:entityId/custom-fields')
  set(@Req() r: AuthedRequest, @Param() p: unknown, @Body() b: unknown) {
    const x = parse(z.object({ entityType, entityId: z.string().uuid() }), p);
    return this.cf.set(r.companyId!, x.entityType, x.entityId, parse(z.record(z.string(), z.unknown()), b));
  }
}
