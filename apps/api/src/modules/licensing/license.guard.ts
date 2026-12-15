import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { LicenseService } from './license.service';

export const MODULE_KEY = 'xerp:licensed-module';
/** Handler or controller belongs to a licensed module; 403 when the installation's licence does not include it. */
export const RequireModule = (module: string) => SetMetadata(MODULE_KEY, module);

/** Runs after AuthGuard (registered later), so unauthenticated callers still get 401 first. */
@Injectable()
export class LicenseGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly lic: LicenseService) {}
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const module = this.reflector.getAllAndOverride<string | undefined>(MODULE_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (module) await this.lic.assertModule(module);
    return true;
  }
}
