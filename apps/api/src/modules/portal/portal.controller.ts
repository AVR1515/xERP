import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, Public, RequirePermission } from '../iam/permissions';
import { acceptIn, inboxQ, inviteIn, messageIn, PortalService, threadIn } from './portal.service';

@ApiTags('portal')
@ApiBearerAuth()
@Controller('portal')
export class PortalController {
  constructor(private readonly s: PortalService) {}
  // administration
  @CompanyScoped() @RequirePermission('portal.users.manage') @Post('invitations') invite(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.invite(r.companyId!, r.user!, parse(inviteIn, b)); }
  @CompanyScoped() @RequirePermission('portal.users.manage') @Get('invitations') invitations(@Req() r: AuthedRequest) { return this.s.invitations(r.companyId!); }
  @CompanyScoped() @RequirePermission('portal.users.manage') @Delete('invitations/:id') revoke(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.revoke(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('portal.users.manage') @Get('accounts') accounts(@Req() r: AuthedRequest) { return this.s.accounts(r.companyId!); }
  @CompanyScoped() @RequirePermission('portal.users.manage') @Delete('accounts/:userId') deactivate(@Req() r: AuthedRequest, @Param('userId', ParseUUIDPipe) id: string) { return this.s.deactivate(r.companyId!, r.user!, id); }
  // public: accept an invitation
  @Public() @Get('invitations/public/:token') info(@Param('token') token: string) { return this.s.invitationInfo(token); }
  @Public() @HttpCode(201) @Post('invitations/public/:token/accept') accept(@Param('token') token: string, @Body() b: unknown) { return this.s.accept(token, parse(acceptIn, b).password); }
  // portal user
  @CompanyScoped() @RequirePermission('portal.hub.use') @Get('hub') hub(@Req() r: AuthedRequest) { return this.s.hub(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('portal.hub.use') @Get('customer/account') account(@Req() r: AuthedRequest) { return this.s.customerAccount(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('portal.hub.use') @Get('threads') threads(@Req() r: AuthedRequest) { return this.s.myThreads(r.companyId!, r.user!); }
  @CompanyScoped() @RequirePermission('portal.hub.use') @Post('threads') newThread(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.createThread(r.companyId!, r.user!, parse(threadIn, b)); }
  @CompanyScoped() @RequirePermission('portal.hub.use') @Get('threads/:id') thread(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getMyThread(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('portal.hub.use') @Post('threads/:id/messages') post(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.postMine(r.companyId!, r.user!, id, parse(messageIn, b).body); }
  // staff inbox
  @CompanyScoped() @RequirePermission('portal.inbox.manage') @Get('inbox') inbox(@Req() r: AuthedRequest, @Query() q: unknown) { return this.s.inbox(r.companyId!, parse(inboxQ, q)); }
  @CompanyScoped() @RequirePermission('portal.inbox.manage') @Get('inbox/:id') staffThread(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.getStaffThread(r.companyId!, id); }
  @CompanyScoped() @RequirePermission('portal.inbox.manage') @Post('inbox/:id/reply') reply(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.reply(r.companyId!, r.user!, id, parse(messageIn, b)); }
}
