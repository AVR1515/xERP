import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { NumberingService } from './numbering.service';

const series = z.object({
  docType: z.string().regex(/^[a-z][a-z0-9_.]{1,40}$/),
  format: z.string().min(1).max(60),
  reset: z.enum(['never', 'yearly', 'monthly']).optional(),
  startAt: z.number().int().min(0).max(999_999_999).optional(),
  gapless: z.boolean().optional(),
});
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

@ApiTags('numbering')
@ApiBearerAuth()
@Controller('numbering')
export class NumberingController {
  constructor(private readonly n: NumberingService) {}

  @CompanyScoped() @RequirePermission('platform.numbering.read') @Get('series')
  list(@Req() r: AuthedRequest) { return this.n.list(r.companyId!); }
  @CompanyScoped() @RequirePermission('platform.numbering.manage') @Post('series')
  create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.n.create(r.companyId!, parse(series, b)); }
  @CompanyScoped() @RequirePermission('platform.numbering.manage') @Patch('series/:id')
  update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) {
    return this.n.update(r.companyId!, id, parse(series.omit({ docType: true }).partial().extend({ version: z.number().int() }), b));
  }
  @CompanyScoped() @RequirePermission('platform.numbering.read') @Get('preview')
  preview(@Req() r: AuthedRequest, @Query() q: unknown) {
    const x = parse(z.object({ docType: z.string(), date: date.optional() }), q);
    return this.n.preview(r.companyId!, x.docType, x.date);
  }
}
