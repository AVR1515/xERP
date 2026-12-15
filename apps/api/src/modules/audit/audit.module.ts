import { Controller, Get, Global, Module, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import { RequirePermission } from '../iam/permissions';
import { AuditService } from './audit.service';

const querySchema = z.object({
  entity: z.string().max(100).optional(),
  entityId: z.string().max(100).optional(),
  actorId: z.string().uuid().optional(),
  action: z.string().max(50).optional(),
  companyId: z.string().uuid().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  limit: z.coerce.number().int().optional(),
  before: z.string().uuid().optional(),
});

@ApiTags('audit')
@ApiBearerAuth()
@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @RequirePermission('audit.log.read')
  @Get()
  search(@Query() query: unknown) {
    return this.audit.search(parse(querySchema, query));
  }
}

@Global()
@Module({ controllers: [AuditController], providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
