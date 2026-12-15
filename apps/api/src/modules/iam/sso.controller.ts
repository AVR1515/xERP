import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { parse } from '../../common/validate';
import { loadConfig } from '../../config';
import { AuthProvidersService } from './auth-providers.service';
import { LdapService } from './ldap.service';
import { Public, RequirePermission } from './permissions';
import { SamlService } from './saml.service';
import { SsoError, SsoService } from './sso.service';

const providerBody = z.object({
  type: z.enum(['oidc', 'ldap', 'saml']),
  name: z.string().min(1).max(100),
  config: z.record(z.string(), z.unknown()),
  secret: z.string().min(1).max(2000).optional(),
  autoProvision: z.boolean().optional(),
  defaultRoleId: z.string().uuid().nullable().optional(),
  enabled: z.boolean().optional(),
});
const providerPatch = z.object({
  name: z.string().min(1).max(100).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  secret: z.string().min(1).max(2000).optional(),
  autoProvision: z.boolean().optional(),
  defaultRoleId: z.string().uuid().nullable().optional(),
  enabled: z.boolean().optional(),
  version: z.number().int(),
});
const ldapLogin = z.object({ providerId: z.string().uuid(), username: z.string().max(5000), password: z.string().max(5000) });
const exchange = z.object({ code: z.string().min(10).max(200) });
const callbackQuery = z.object({ code: z.string().max(2000).optional(), state: z.string().max(500).optional(), error: z.string().max(200).optional() });
const samlBody = z.object({ SAMLResponse: z.string().min(1).max(200_000), RelayState: z.string().min(1).max(500) });

@ApiTags('auth')
@Controller('auth')
export class SsoController {
  private readonly publicUrl = loadConfig().PUBLIC_URL;
  constructor(private readonly providers: AuthProvidersService, private readonly sso: SsoService, private readonly ldap: LdapService, private readonly saml: SamlService) {}

  @Public() @Get('providers')
  list() { return this.providers.listPublic(); }

  /** Starts a browser sign-in (OIDC or SAML). `?mode=json` returns the URL instead of redirecting. */
  @Public() @Get('sso/:id/start')
  async start(@Param('id', ParseUUIDPipe) id: string, @Query('mode') mode: string | undefined, @Res() res: Response) {
    const provider = await this.providers.get(id, { enabledOnly: true });
    const url = provider.type === 'oidc' ? await this.sso.oidcStart(id) : provider.type === 'saml' ? await this.saml.start(id) : null;
    if (!url) throw new SsoError('This provider does not use a browser redirect');
    if (mode === 'json') res.json({ url });
    else res.redirect(302, url);
  }

  @Public() @Get('sso/callback')
  async oidcCallback(@Query() q: unknown, @Res() res: Response) {
    const b = parse(callbackQuery, q);
    try {
      if (b.error || !b.code || !b.state) throw new SsoError(b.error ?? 'Missing code or state');
      const { user } = await this.sso.oidcCallback(b.code, b.state);
      res.redirect(302, `${this.publicUrl}/?sso_code=${encodeURIComponent(await this.sso.issueExchangeCode(user.id))}`);
    } catch (e) {
      res.redirect(302, `${this.publicUrl}/?sso_error=${e instanceof SsoError ? 'denied' : 'failed'}`);
    }
  }

  @Public() @Post('saml/:id/acs')
  async samlAcs(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Res() res: Response) {
    try {
      const b = parse(samlBody, body);
      const { user } = await this.saml.acs(id, b.SAMLResponse, b.RelayState);
      res.redirect(303, `${this.publicUrl}/?sso_code=${encodeURIComponent(await this.sso.issueExchangeCode(user.id))}`);
    } catch (e) {
      res.redirect(303, `${this.publicUrl}/?sso_error=${e instanceof SsoError ? 'denied' : 'failed'}`);
    }
  }

  /** The SPA swaps the one-time code from the redirect for real tokens. */
  @Public() @Post('sso/exchange')
  redeem(@Body() body: unknown) { return this.sso.redeemExchangeCode(parse(exchange, body).code); }

  @Public() @Post('ldap/login')
  ldapLogin(@Body() body: unknown) {
    const b = parse(ldapLogin, body);
    return this.ldap.login(b.providerId, b.username, b.password);
  }
}

@ApiTags('iam')
@ApiBearerAuth()
@Controller('iam/auth-providers')
export class AuthProvidersController {
  constructor(private readonly providers: AuthProvidersService) {}

  @RequirePermission('iam.auth.manage') @Get()
  list() { return this.providers.list(); }

  @RequirePermission('iam.auth.manage') @Post()
  create(@Body() body: unknown) { return this.providers.create(parse(providerBody, body)); }

  @RequirePermission('iam.auth.manage') @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.providers.update(id, parse(providerPatch, body)); }

  @RequirePermission('iam.auth.manage') @Delete(':id')
  async remove(@Param('id', ParseUUIDPipe) id: string) { await this.providers.remove(id); return { status: 'ok' }; }
}
