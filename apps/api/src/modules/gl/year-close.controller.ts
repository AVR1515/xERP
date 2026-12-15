import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { YearCloseService } from './year-close.service';

const close = z.object({ retainedEarningsAccountId: z.string().uuid().optional(), dryRun: z.boolean().optional() });
const opening = z.object({ bookId: z.string().uuid().optional() });

@ApiTags('gl')
@ApiBearerAuth()
@Controller('gl/fiscal-years')
export class YearCloseController {
  constructor(private readonly s: YearCloseService) {}
  @CompanyScoped() @RequirePermission('gl.periods.close_year') @Post(':id/close') close(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.close(r.companyId!, r.user!.id, id, parse(close, b ?? {})); }
  @CompanyScoped() @RequirePermission('gl.periods.read') @Get(':id/closing') status(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.status(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('gl.reports.read') @Get(':id/opening-balances') opening(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) { return this.s.openingBalances(r.companyId!, id, parse(opening, q).bookId); }
}
