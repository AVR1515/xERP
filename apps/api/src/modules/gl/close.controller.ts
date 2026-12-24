import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { BooksService } from './books.service';
import { compareQ, syncIn, taskDoneIn } from './close-checks';
import { CloseService } from './close.service';

const id = () => new ParseUUIDPipe();
const today = () => new Date().toISOString().slice(0, 10);

@ApiTags('gl')
@ApiBearerAuth()
@Controller('gl')
export class CloseController {
  constructor(private readonly books: BooksService, private readonly close: CloseService) {}
  private actor(r: AuthedRequest) { return { id: r.user!.id, email: r.user!.email }; }
  @CompanyScoped() @RequirePermission('gl.books.compare') @Get('books-status') status(@Req() r: AuthedRequest, @Query('through') through?: string) { return this.books.status(r.companyId!, through ?? today()); }
  @CompanyScoped() @RequirePermission('gl.books.sync') @Post('books/:id/sync') sync(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.books.sync(r.companyId!, i, parse(syncIn, b ?? {}).through ?? today()); }
  @CompanyScoped() @RequirePermission('gl.books.compare') @Get('reports/book-comparison') compare(@Req() r: AuthedRequest, @Query() q: unknown) { return this.books.compare(r.companyId!, parse(compareQ, q)); }
  @CompanyScoped() @RequirePermission('gl.close.read') @Get('close/:periodId') get(@Req() r: AuthedRequest, @Param('periodId', id()) p: string) { return this.close.get(r.companyId!, p); }
  @CompanyScoped() @RequirePermission('gl.close.manage') @Post('close/:periodId/init') init(@Req() r: AuthedRequest, @Param('periodId', id()) p: string) { return this.close.init(r.companyId!, p, this.actor(r)); }
  @CompanyScoped() @RequirePermission('gl.close.manage') @Post('close/:periodId/tasks/:taskId/complete') done(@Req() r: AuthedRequest, @Param('periodId', id()) p: string, @Param('taskId', id()) t: string, @Body() b: unknown) { return this.close.complete(r.companyId!, p, t, r.user!.id, this.actor(r), parse(taskDoneIn, b ?? {}).note); }
  @CompanyScoped() @RequirePermission('gl.close.manage') @Post('close/:periodId/tasks/:taskId/reopen') reopen(@Req() r: AuthedRequest, @Param('periodId', id()) p: string, @Param('taskId', id()) t: string) { return this.close.reopenTask(r.companyId!, p, t, this.actor(r)); }
  @CompanyScoped() @RequirePermission('gl.periods.manage') @Post('close/:periodId/close') closePeriod(@Req() r: AuthedRequest, @Param('periodId', id()) p: string) { return this.close.close(r.companyId!, p); }
}
