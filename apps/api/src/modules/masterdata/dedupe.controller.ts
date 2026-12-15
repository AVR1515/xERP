import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { DedupeService } from './dedupe.service';

const merge = z.object({ survivorId: z.string().uuid(), sourceId: z.string().uuid() });
const find = z.object({ threshold: z.coerce.number().min(0.5).max(1).optional() });

@ApiTags('masterdata')
@ApiBearerAuth()
@Controller('data/duplicates')
export class DedupeController {
  constructor(private readonly s: DedupeService) {}

  @CompanyScoped() @RequirePermission('md.parties.merge') @Get('parties')
  find(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.findPartyDuplicates(r.companyId!, parse(find, q).threshold); }
  @CompanyScoped() @RequirePermission('md.parties.merge') @Post('parties/merge')
  merge(@Req() r: AuthedRequest, @Body() b: unknown) { const i = parse(merge, b); return this.s.mergeParties(r.companyId!, r.user!.id, i.survivorId, i.sourceId); }
  @CompanyScoped() @RequirePermission('md.parties.read') @Get('parties/:id/history')
  history(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.history(r.companyId!, id); }
}
