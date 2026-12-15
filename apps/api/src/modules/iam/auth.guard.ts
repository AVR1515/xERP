import { BadRequestException, CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { currentContext } from '../../common/request-context';
import { loadConfig } from '../../config';
import { IamService, type AuthUser } from './iam.service';
import { AUTHENTICATED_KEY, COMPANY_SCOPED_KEY, PERMISSIONS_KEY, PUBLIC_KEY } from './permissions';
import { verifyAccessToken } from './tokens';

export type AuthedRequest = Request & { user?: AuthUser; companyId?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Global guard, deny by default: every handler must declare @Public, @Authenticated or @RequirePermission. */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly secret = loadConfig().JWT_SECRET;
  constructor(private readonly reflector: Reflector, private readonly iam: IamService) {}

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
    const claims = token ? verifyAccessToken(token, this.secret) : null;
    if (!claims) throw new UnauthorizedException('Missing or invalid access token');

    const rawCompany = req.headers['x-company-id'];
    const companyId = typeof rawCompany === 'string' && rawCompany ? rawCompany : undefined;
    if (companyId && !UUID.test(companyId)) throw new BadRequestException('X-Company-Id must be a UUID');
    if (companyScoped && !companyId) throw new BadRequestException('X-Company-Id header is required');

    const user = await this.iam.loadAuthUser(claims.sub, companyId);
    if (!user) throw new UnauthorizedException('Missing or invalid access token');
    if (companyId && !(await this.iam.canAccessCompany(user, companyId))) throw new ForbiddenException('No access to this company');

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
