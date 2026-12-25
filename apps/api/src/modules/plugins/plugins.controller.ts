import { Body, Controller, Delete, Get, Param, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { parse } from '../../common/validate';
import type { AuthedRequest } from '../iam/auth.guard';
import { CompanyScoped, RequirePermission } from '../iam/permissions';
import { installIn, invokeIn, licenseIn, publisherIn, PluginsService } from './plugins.service';

@ApiTags('plugins')
@ApiBearerAuth()
@Controller('plugins')
export class PluginsController {
  constructor(private readonly s: PluginsService) {}
  @CompanyScoped() @RequirePermission('plugins.items.read') @Get() list(@Req() r: AuthedRequest) { return this.s.list(r.companyId!); }
  @CompanyScoped() @RequirePermission('plugins.items.manage') @Post('install') install(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.install(r.companyId!, r.user!, parse(installIn, b)); }
  @CompanyScoped() @RequirePermission('plugins.publishers.manage') @Get('publishers') publishers(@Req() r: AuthedRequest) { return this.s.publishers(r.companyId!); }
  @CompanyScoped() @RequirePermission('plugins.publishers.manage') @Post('publishers') addPublisher(@Req() r: AuthedRequest, @Body() b: unknown) { return this.s.addPublisher(r.companyId!, r.user!, parse(publisherIn, b)); }
  @CompanyScoped() @RequirePermission('plugins.publishers.manage') @Delete('publishers/:keyId') removePublisher(@Req() r: AuthedRequest, @Param('keyId') keyId: string) { return this.s.removePublisher(r.companyId!, r.user!, keyId); }
  @CompanyScoped() @RequirePermission('plugins.items.manage') @Post(':key/enable') enable(@Req() r: AuthedRequest, @Param('key') key: string) { return this.s.setStatus(r.companyId!, r.user!, key, 'enabled'); }
  @CompanyScoped() @RequirePermission('plugins.items.manage') @Post(':key/disable') disable(@Req() r: AuthedRequest, @Param('key') key: string) { return this.s.setStatus(r.companyId!, r.user!, key, 'disabled'); }
  @CompanyScoped() @RequirePermission('plugins.items.manage') @Post(':key/license') license(@Req() r: AuthedRequest, @Param('key') key: string, @Body() b: unknown) { return this.s.setLicense(r.companyId!, r.user!, key, parse(licenseIn, b).token); }
  @CompanyScoped() @RequirePermission('plugins.items.manage') @Post(':key/invoke') invoke(@Req() r: AuthedRequest, @Param('key') key: string, @Body() b: unknown) { return this.s.invoke(r.companyId!, key, parse(invokeIn, b ?? {}).event, 'manual'); }
  @CompanyScoped() @RequirePermission('plugins.items.read') @Get(':key/runs') runs(@Req() r: AuthedRequest, @Param('key') key: string) { return this.s.runs(r.companyId!, key); }
  @CompanyScoped() @RequirePermission('plugins.items.manage') @Delete(':key') remove(@Req() r: AuthedRequest, @Param('key') key: string) { return this.s.uninstall(r.companyId!, r.user!, key); }
}
