import { BadRequestException, Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import { ApiAccessService, clientIn, clientUpdate, usageQ } from './api-access.service';
import type { AuthedRequest } from './auth.guard';
import { Authenticated, CompanyScoped, Public, RequirePermission } from './permissions';

const tokenIn = z.object({ grant_type: z.literal('client_credentials'), client_id: z.string().max(100).optional(), client_secret: z.string().max(200).optional() });

@ApiTags('public-api')
@Controller()
export class OAuthController {
  constructor(private readonly s: ApiAccessService) {}
  /** OAuth2 client-credentials token endpoint. Accepts JSON or form bodies and HTTP Basic client authentication. */
  @Public() @Post('oauth/token') async token(@Body() b: unknown, @Headers('authorization') auth?: string) {
    const body = tokenIn.safeParse(b ?? {}); if (!body.success) throw new BadRequestException({ error: 'unsupported_grant_type', error_description: 'grant_type must be client_credentials' });
    let id = body.data.client_id ?? ''; let secret = body.data.client_secret ?? '';
    if (auth?.startsWith('Basic ')) { const [u, ...rest] = Buffer.from(auth.slice(6), 'base64').toString().split(':'); id = u ?? id; secret = rest.join(':') || secret; }
    return this.s.token(id, secret);
  }
  @ApiBearerAuth() @Authenticated() @Get('public/whoami') whoami(@Req() r: AuthedRequest) { return { principal: r.user!.email.startsWith('api:') ? 'api_client' : 'user', id: r.user!.id, name: r.user!.fullName, companyId: r.companyId ?? null, scopes: r.user!.email.startsWith('api:') ? [...r.user!.permissions].sort() : undefined, apiVersion: 'v1' }; }
}

@ApiTags('public-api')
@ApiBearerAuth()
@Controller('integrations/api-clients')
export class ApiClientsController {
  constructor(private readonly s: ApiAccessService) {}
  @CompanyScoped() @RequirePermission('api.clients.read') @Get() list(@Req() r: AuthedRequest) { return this.s.list(r.companyId!); }
  @CompanyScoped() @RequirePermission('api.clients.manage') @Post() create(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.create(r.companyId!, r.user!, parse(clientIn, b)); }
  @CompanyScoped() @RequirePermission('api.clients.manage') @Put(':id') update(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() b: unknown) { return this.s.update(r.companyId!, r.user!, id, parse(clientUpdate, b)); }
  @CompanyScoped() @RequirePermission('api.clients.manage') @Post(':id/rotate') rotate(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.rotate(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('api.clients.manage') @Post(':id/revoke') revoke(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.s.revoke(r.companyId!, r.user!, id); }
  @CompanyScoped() @RequirePermission('api.clients.read') @Get(':id/usage') usage(@Req() r: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) { return this.s.usageFor(r.companyId!, id, parse(usageQ, q).days); }
}
