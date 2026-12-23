import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { articleIn, articleUpdateIn, commentIn, policyIn, PRIORITIES, statusIn, ticketIn, ticketUpdateIn, uuid, warrantyIn } from './svc-rules';
import { SvcService } from './svc.service';

const id = () => new ParseUUIDPipe();

@ApiTags('service')
@ApiBearerAuth()
@Controller('svc')
export class SvcController {
  constructor(private readonly s: SvcService) {}
  @CompanyScoped() @RequirePermission('svc.tickets.read') @Get('summary') summary(@Req() r: AuthedRequest) { return this.s.summary(r.companyId!); }
  @CompanyScoped() @RequirePermission('svc.sla.read') @Get('sla-policies') policies(@Req() r: AuthedRequest) { return this.s.policies(r.companyId!); }
  @CompanyScoped() @RequirePermission('svc.sla.manage') @Post('sla-policies') addPolicy(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addPolicy(r.companyId!, r.user!, parse(policyIn, b)); }
  @CompanyScoped() @RequirePermission('svc.tickets.read') @Get('tickets') tickets(@Req() r: AuthedRequest, @Query() q: unknown) { const x = parse(z.object({ status: z.enum(['new', 'open', 'waiting_customer', 'resolved', 'closed']).optional(), priority: z.enum(PRIORITIES).optional(), assigneeId: uuid.optional(), breached: z.enum(['true']).optional() }), q); return this.s.tickets(r.companyId!, { ...x, breached: x.breached === 'true' }); }
  @CompanyScoped() @RequirePermission('svc.tickets.read') @Get('tickets/:id') ticket(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.ticket(r.companyId!, i); }
  @CompanyScoped() @RequirePermission('svc.tickets.manage') @Post('tickets') create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createTicket(r.companyId!, r.user!, parse(ticketIn, b)); }
  @CompanyScoped() @RequirePermission('svc.tickets.manage') @Put('tickets/:id') update(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, i, parse(ticketUpdateIn, b)); }
  @CompanyScoped() @RequirePermission('svc.tickets.manage') @Post('tickets/:id/comments') comment(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.comment(r.companyId!, r.user!, i, parse(commentIn, b)); }
  @CompanyScoped() @RequirePermission('svc.tickets.manage') @Post('tickets/:id/status') status(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.setStatus(r.companyId!, r.user!, i, parse(statusIn, b)); }
  @CompanyScoped() @RequirePermission('svc.kb.read') @Get('articles') articles(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.articles(r.companyId!, parse(z.object({ q: z.string().trim().max(100).optional(), status: z.enum(['draft', 'published', 'archived']).optional() }), q)); }
  @CompanyScoped() @RequirePermission('svc.kb.read') @Get('articles/:id') article(@Req() r: AuthedRequest, @Param('id', id()) i: string) { return this.s.article(r.companyId!, i, true); }
  @CompanyScoped() @RequirePermission('svc.kb.manage') @Post('articles') addArticle(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addArticle(r.companyId!, r.user!, parse(articleIn, b)); }
  @CompanyScoped() @RequirePermission('svc.kb.manage') @Put('articles/:id') updateArticle(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.updateArticle(r.companyId!, r.user!, i, parse(articleUpdateIn, b)); }
  @CompanyScoped() @RequirePermission('svc.kb.read') @Post('articles/:id/rate') rate(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.rate(r.companyId!, i, parse(z.object({ helpful: z.boolean() }), b).helpful); }
  @CompanyScoped() @RequirePermission('svc.warranty.read') @Get('warranties') warranties(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.warranties(r.companyId!, parse(z.object({ partyId: uuid.optional(), serial: z.string().trim().max(80).optional() }), q)); }
  @CompanyScoped() @RequirePermission('svc.warranty.manage') @Post('warranties') addWarranty(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addWarranty(r.companyId!, r.user!, parse(warrantyIn, b)); }
  @CompanyScoped() @RequirePermission('svc.warranty.manage') @Post('warranties/:id/void') voidWarranty(@Req() r: AuthedRequest, @Param('id', id()) i: string, @Body() b: unknown) { return this.s.voidWarranty(r.companyId!, r.user!, i, parse(z.object({ reason: z.string().trim().min(1).max(300) }), b).reason); }
}
