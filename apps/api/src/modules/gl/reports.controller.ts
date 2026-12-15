import { Controller, Get, Param, ParseUUIDPipe, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { ReportsService } from './reports.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uuid = z.string().uuid();
const flag = z.enum(['1', 'true', 'false', '0']).transform((v) => v === '1' || v === 'true');
const scope = { bookId: uuid.optional(), fundId: uuid.optional(), costCenterId: uuid.optional() };
const range = z.object({ from: date, to: date, includeZero: flag.optional(), ...scope }).refine((v) => v.to >= v.from, 'to cannot be before from');
const ledger = z.object({ accountId: uuid, from: date, to: date, limit: z.coerce.number().int().min(1).max(5000).optional(), offset: z.coerce.number().int().min(0).optional(), ...scope }).refine((v) => v.to >= v.from, 'to cannot be before from');
const income = z.object({ from: date, to: date, compareFrom: date.optional(), compareTo: date.optional(), includeZero: flag.optional(), ...scope }).refine((v) => v.to >= v.from, 'to cannot be before from').refine((v) => !!v.compareFrom === !!v.compareTo, 'give both compareFrom and compareTo');
const bs = z.object({ asOf: date, includeZero: flag.optional(), ...scope });

@ApiTags('gl')
@ApiBearerAuth()
@Controller('gl/reports')
export class ReportsController {
  constructor(private readonly s: ReportsService) {}
  @CompanyScoped() @RequirePermission('gl.reports.read') @Get('trial-balance') tb(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.trialBalance(r.companyId!, parse(range, q)); }
  @CompanyScoped() @RequirePermission('gl.reports.read') @Get('ledger') ledger(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.ledger(r.companyId!, parse(ledger, q)); }
  @CompanyScoped() @RequirePermission('gl.reports.read') @Get('income-statement') income(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.incomeStatement(r.companyId!, parse(income, q)); }
  @CompanyScoped() @RequirePermission('gl.reports.read') @Get('balance-sheet') balance(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.balanceSheet(r.companyId!, parse(bs, q)); }
  @CompanyScoped() @RequirePermission('gl.reports.read') @Get('drilldown/:journalId') drill(@Req() r: AuthedRequest, @Param('journalId', ParseUUIDPipe) id: string) { return this.s.drilldown(r.companyId!, id); }
}
