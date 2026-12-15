import { Controller, Delete, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { ImportService } from './import.service';

const entity = z.enum(['parties', 'products']);
const permFor = (e: string) => (e === 'parties' ? 'md.parties.manage' : 'md.catalog.manage');
const q = z.object({ format: z.enum(['csv', 'xlsx']).default('csv'), filename: z.string().max(200).optional() });

/** Bulk import (preview → commit → undo) and export. Upload bodies are raw bytes (see setup.ts). */
@ApiTags('masterdata')
@ApiBearerAuth()
@Controller('data')
export class ImportController {
  constructor(private readonly s: ImportService) {}

  @CompanyScoped() @RequirePermission('md.data.import') @Get('imports')
  list(@Req() r: AuthedRequest) { return this.s.list(r.companyId!); }
  @CompanyScoped() @RequirePermission('md.data.import') @Get('imports/:id')
  get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.get(r.companyId!, id); }

  @CompanyScoped() @RequirePermission('md.data.import') @Get('templates/:entity')
  template(@Param('entity') e: string, @Res() res: Response) {
    const en = parse(entity, e);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="${en}-template.csv"`); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(this.s.template(en));
  }

  /** Dry-run: body is the file itself (CSV or XLSX bytes); `?format=csv|xlsx`. */
  @CompanyScoped() @RequirePermission('md.data.import') @Post('imports/:entity/preview')
  async preview(@Req() r: AuthedRequest, @Param('entity') e: string, @Query() query: unknown) {
    const en = parse(entity, e), o = parse(q, query);
    // The import role must also be allowed to manage the target data.
    if (!r.user!.permissions.has(permFor(en))) { throw new ForbiddenException(`Requires ${permFor(en)}`); }
    return this.s.preview(r.companyId!, r.user!.id, en, o.format, Buffer.isBuffer(r.body) ? r.body : Buffer.alloc(0), o.filename);
  }
  @CompanyScoped() @RequirePermission('md.data.import') @Post('imports/:id/commit')
  commit(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.commit(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('md.data.import') @Post('imports/:id/undo')
  undo(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.undo(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('md.data.import') @Delete('imports/:id')
  cancel(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.cancel(r.companyId!, id); }

  @CompanyScoped() @RequirePermission('md.data.export') @Get('export/:entity')
  async export(@Req() r: AuthedRequest, @Param('entity') e: string, @Query() query: unknown, @Res() res: Response) {
    const out = await this.s.export(r.companyId!, parse(entity, e), parse(q, query).format);
    res.setHeader('Content-Type', out.type); res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(out.body);
  }
}
