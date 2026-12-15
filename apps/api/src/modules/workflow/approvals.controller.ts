import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { ApprovalsService } from './approvals.service';

const entityType = z.string().regex(/^[a-z][a-z0-9_.]{1,60}$/);
const amount = z.string().regex(/^\d{1,16}(\.\d{1,4})?$/, 'amount must be a non-negative decimal string');
const step = z.object({
  name: z.string().trim().min(1).max(100),
  approverType: z.enum(['user', 'role']),
  approverId: z.string().uuid(),
  escalateAfterHours: z.number().int().min(1).max(24 * 90).optional(),
  escalateToUser: z.string().uuid().optional(),
});
const policy = z.object({
  entityType, name: z.string().trim().min(1).max(100),
  minAmount: amount.nullable().optional(), maxAmount: amount.nullable().optional(),
  priority: z.number().int().min(0).max(10_000).optional(), active: z.boolean().optional(),
  steps: z.array(step).min(1).max(10),
});
const submit = z.object({ entityType, entityId: z.string().uuid(), amount: amount.optional(), summary: z.string().trim().max(200).optional() });
const decide = z.object({ comment: z.string().trim().max(2000).optional() });
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const delegation = z.object({ toUser: z.string().uuid(), startsOn: date, endsOn: date });
const uuidParam = (n: string) => z.object({ [n]: z.string().uuid() });

@ApiTags('workflow')
@ApiBearerAuth()
@Controller('approvals')
export class ApprovalsController {
  constructor(private readonly a: ApprovalsService) {}

  // policies
  @CompanyScoped() @RequirePermission('workflow.policies.read') @Get('policies')
  policies(@Req() r: AuthedRequest, @Query() q: unknown) { return this.a.listPolicies(r.companyId!, parse(z.object({ entityType: entityType.optional() }), q).entityType); }
  @CompanyScoped() @RequirePermission('workflow.policies.manage') @Post('policies')
  createPolicy(@Req() r: AuthedRequest, @Body() b: unknown) { return this.a.createPolicy(r.companyId!, parse(policy, b)); }
  @CompanyScoped() @RequirePermission('workflow.policies.manage') @Patch('policies/:id')
  updatePolicy(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) {
    return this.a.updatePolicy(r.companyId!, id, parse(policy.partial().extend({ version: z.number().int() }), b));
  }

  // requests
  @CompanyScoped() @RequirePermission('workflow.requests.submit') @Post('requests')
  submit(@Req() r: AuthedRequest, @Body() b: unknown) { return this.a.submit(r.companyId!, r.user!, parse(submit, b)); }
  @CompanyScoped() @RequirePermission('workflow.requests.submit') @Get('inbox')
  inbox(@Req() r: AuthedRequest) { return this.a.inbox(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('workflow.requests.read') @Get('requests/:id')
  get(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.a.get(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('workflow.requests.read') @Get('records/:entityType/:entityId')
  forRecord(@Req() r: AuthedRequest, @Param() p: unknown) { const x = parse(z.object({ entityType, entityId: z.string().uuid() }), p); return this.a.forRecord(r.companyId!, x.entityType, x.entityId); }
  @CompanyScoped() @RequirePermission('workflow.requests.submit') @Post('requests/:id/approve')
  approve(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.a.decide(r.companyId!, r.user!, id, 'approve', parse(decide, b ?? {}).comment); }
  @CompanyScoped() @RequirePermission('workflow.requests.submit') @Post('requests/:id/reject')
  reject(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.a.decide(r.companyId!, r.user!, id, 'reject', parse(decide, b ?? {}).comment); }
  @CompanyScoped() @RequirePermission('workflow.requests.submit') @Post('requests/:id/cancel')
  cancel(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.a.cancel(r.companyId!, r.user!, id, parse(decide, b ?? {}).comment); }

  // delegation (always about the signed-in user)
  @CompanyScoped() @RequirePermission('workflow.requests.submit') @Get('delegations')
  delegations(@Req() r: AuthedRequest) { return this.a.listDelegations(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('workflow.requests.submit') @Post('delegations')
  delegate(@Req() r: AuthedRequest, @Body() b: unknown) { return this.a.delegate(r.companyId!, r.user!, parse(delegation, b)); }
  @CompanyScoped() @RequirePermission('workflow.requests.submit') @Delete('delegations/:id')
  async revoke(@Req() r: AuthedRequest, @Param() p: unknown) { await this.a.revokeDelegation(r.companyId!, r.user!, parse(uuidParam('id'), p).id as string); return { ok: true }; }
}
