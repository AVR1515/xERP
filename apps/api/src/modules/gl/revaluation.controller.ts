import { Body, Controller, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { RevaluationService } from './revaluation.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const reval = z.object({ asOf: date, rateDate: date.optional(), gainLossAccountId: z.string().uuid(), bookId: z.string().uuid().optional(), dryRun: z.boolean().optional(), adjustmentPeriod: z.boolean().optional() });

@ApiTags('gl')
@ApiBearerAuth()
@Controller('gl/revaluation')
export class RevaluationController {
  constructor(private readonly s: RevaluationService) {}
  @CompanyScoped() @RequirePermission('gl.revaluation.run') @Post() run(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.run(r.companyId!, parse(reval, b)); }
}
