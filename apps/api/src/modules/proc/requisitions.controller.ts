import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { RequisitionsService } from './requisitions.service';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const qty = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a positive decimal string').refine((v) => Number(v) > 0, 'must be greater than zero');
const price = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/, 'a non-negative decimal string');
const line = z.object({ productId: uuid.nullable().optional(), description: z.string().trim().max(300).optional(), qty, uomId: uuid.nullable().optional(), estUnitPrice: price.optional(), suggestedVendorId: uuid.nullable().optional(), warehouseId: uuid.nullable().optional(), accountId: uuid.nullable().optional(), neededBy: date.nullable().optional() });
const header = { departmentId: uuid.nullable().optional(), requestDate: date.optional(), requiredDate: date.nullable().optional(), justification: z.string().max(2000).nullable().optional() };
const lines = z.array(line).min(1).max(500);

@ApiTags('procurement')
@ApiBearerAuth()
@Controller('proc/requisitions')
export class RequisitionsController {
  constructor(private readonly s: RequisitionsService) {}
  // Requesters manage their own requisitions; `proc.requisitions.manage_all` lets a buyer act on anyone's.
  private all(r: AuthedRequest) { return (r.user as unknown as { permissions: Set<string> }).permissions.has('proc.requisitions.manage_all'); }
  @CompanyScoped() @RequirePermission('proc.requisitions.read') @Get() list(@Req() r: AuthedRequest, @Query() q: unknown) { const f = parse(z.object({ status: z.string().optional(), mine: z.enum(['true']).optional(), q: z.string().max(100).optional() }), q); return this.s.list(r.companyId!, { status: f.status, q: f.q, mine: f.mine ? r.user!.id : undefined }); }
  @CompanyScoped() @RequirePermission('proc.requisitions.read') @Get(':id') get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('proc.requisitions.create') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(z.object({ ...header, lines }), b)); }
  @CompanyScoped() @RequirePermission('proc.requisitions.create') @Patch(':id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(z.object({ ...header, lines: lines.optional(), version: z.number().int() }), b), this.all(r)); }
  @CompanyScoped() @RequirePermission('proc.requisitions.create') @Post(':id/submit') submit(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.submit(r.companyId!, r.user!, id, this.all(r)); }
  @CompanyScoped() @RequirePermission('proc.requisitions.create') @Post(':id/cancel') cancel(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.cancel(r.companyId!, r.user!, id, parse(z.object({ reason: z.string().max(300).optional() }), b ?? {}).reason, this.all(r)); }
}
