import { BadRequestException, CanActivate, HttpException, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { currentContext } from '../../common/request-context';
import { loadConfig } from '../../config';
import { ApiAccessService, type ApiClient } from './api-access.service';
import { IamService, type AuthUser } from './iam.service';
import { AUTHENTICATED_KEY, COMPANY_SCOPED_KEY, PERMISSIONS_KEY, PUBLIC_KEY } from './permissions';
import { verifyAccessToken } from './tokens';

export type AuthedRequest = Request & { user?: AuthUser; companyId?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Global guard, deny by default: every handler must declare @Public, @Authenticated or @RequirePermission. */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly secret = loadConfig().JWT_SECRET;
  constructor(private readonly reflector: Reflector, private readonly iam: IamService, private readonly api: ApiAccessService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const required = this.reflector.getAllAndOverride<string[] | undefined>(PERMISSIONS_KEY, targets);
    const authenticatedOnly = this.reflector.getAllAndOverride<boolean>(AUTHENTICATED_KEY, targets);
    if (!required && !authenticatedOnly) throw new ForbiddenException('Endpoint has no access declaration');
    const companyScoped = !!this.reflector.getAllAndOverride<boolean>(COMPANY_SCOPED_KEY, targets);

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    // Integrations: a static API key (xs_…) or an OAuth2 access token issued to an API client; people use ordinary access tokens.
    let client: ApiClient | null = null; let claims = null as ReturnType<typeof verifyAccessToken>;
    if (token?.startsWith('xs_')) client = await this.api.byKey(token);
    else if (token) { claims = verifyAccessToken(token, this.secret); if (!claims) { const c = verifyAccessToken(token, this.secret, Date.now(), 'api'); client = c ? await this.api.byId(c.sub) : null; } }
    if (!claims && !client) throw new UnauthorizedException('Missing or invalid access token');

    const rawCompany = req.headers['x-company-id'];
    let companyId = typeof rawCompany === 'string' && rawCompany ? rawCompany : undefined;
    if (companyId && !UUID.test(companyId)) throw new BadRequestException('X-Company-Id must be a UUID');
    let user: AuthUser | null;
    if (client) {
      if (companyId && companyId !== client.companyId) throw new ForbiddenException('This API client belongs to another company');
      companyId = client.companyId; user = this.api.toAuthUser(client);
      const res = ctx.switchToHttp().getResponse<{ setHeader(k: string, v: string | number): void }>(); const rate = this.api.consume(client);
      res.setHeader('X-RateLimit-Limit', rate.limit); res.setHeader('X-RateLimit-Remaining', rate.remaining); res.setHeader('X-RateLimit-Reset', rate.resetSeconds);
      if (!rate.allowed) { res.setHeader('Retry-After', rate.resetSeconds); throw this.api.tooMany(rate) as HttpException; }
    } else {
      if (companyScoped && !companyId) throw new BadRequestException('X-Company-Id header is required');
      user = await this.iam.loadAuthUser(claims!.sub, companyId);
    }
    if (!user) throw new UnauthorizedException('Missing or invalid access token');
    if (companyId && !client && !(await this.iam.canAccessCompany(user, companyId))) throw new ForbiddenException('No access to this company');

    req.user = user;
    if (companyId) req.companyId = companyId;
    const store = currentContext();
    if (store) {
      store.actor = { id: user.id, email: user.email };
      if (companyId) store.companyId = companyId;
    }

    if (required && !required.every((p) => user.permissions.has(p))) throw new ForbiddenException('Insufficient permissions');
    return true;
  }
}
