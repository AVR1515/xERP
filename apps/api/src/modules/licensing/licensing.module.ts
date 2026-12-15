import { Body, Controller, Get, Global, Module, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { APP_GUARD } from '@nestjs/core';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { Authenticated, RequirePermission } from '../iam/permissions';
import { LicenseGuard } from './license.guard';
import { LicenseService } from './license.service';

@ApiTags('licensing')
@ApiBearerAuth()
@Controller('license')
export class LicenseController {
  constructor(private readonly lic: LicenseService) {}

  /** Used by the UI to decide which modules to show. */
  @Authenticated() @Get('modules')
  async modules() { const s = await this.lic.status(); return { state: s.state, modules: s.modules, expiresAt: s.expiresAt ?? null, daysLeft: s.daysLeft ?? null }; }

  @RequirePermission('licensing.license.read') @Get()
  status() { return this.lic.status(); }

  @RequirePermission('licensing.license.manage') @Post()
  install(@Req() r: AuthedRequest, @Body() b: unknown) { return this.lic.install(parse(z.object({ token: z.string().min(20).max(20_000) }), b).token, r.user!.id); }
}

@Global()
@Module({
  controllers: [LicenseController],
  providers: [LicenseService, { provide: APP_GUARD, useClass: LicenseGuard }],
  exports: [LicenseService],
})
export class LicensingModule {}
