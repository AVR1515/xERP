import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from './auth.guard';
import { IamService } from './iam.service';
import { ALL_PERMISSION_CODES, Authenticated, PERMISSIONS, Public, RequirePermission } from './permissions';

const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });
const mfaSchema = z.object({ mfaToken: z.string().min(1), code: z.string().optional(), recoveryCode: z.string().optional() }).refine((b) => b.code || b.recoveryCode, 'code or recoveryCode is required');
const codeSchema = z.object({ code: z.string().regex(/^\d{6}$/, 'must be 6 digits') });
const disable2faSchema = z.object({ password: z.string().optional(), code: z.string().optional(), recoveryCode: z.string().optional() });
const tokenSchema = z.object({ refreshToken: z.string().min(1) });
const createUserSchema = z.object({ email: z.string().email(), fullName: z.string().min(1).max(200), password: z.string(), mustChangePassword: z.boolean().optional() });
const updateUserSchema = z.object({ fullName: z.string().min(1).max(200).optional(), status: z.enum(['active', 'disabled']).optional(), version: z.number().int() });
const passwordSchema = z.object({ password: z.string() });
const userRolesSchema = z
  .object({
    roleIds: z.array(z.string().uuid()).optional(), // instance-wide assignments
    assignments: z.array(z.object({ roleId: z.string().uuid(), companyId: z.string().uuid().nullable().optional() })).optional(),
  })
  .refine((b) => b.roleIds || b.assignments, 'roleIds or assignments is required');
const createRoleSchema = z.object({ code: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), name: z.string().min(1).max(100), description: z.string().max(500).optional() });
const rolePermsSchema = z.object({ permissions: z.array(z.string()) });

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly iam: IamService) {}

  @Public() @Post('login')
  login(@Body() body: unknown) {
    const b = parse(loginSchema, body);
    return this.iam.login(b.email, b.password);
  }

  @Public() @Post('login/mfa')
  loginMfa(@Body() body: unknown) {
    const b = parse(mfaSchema, body);
    return this.iam.loginMfa(b.mfaToken, b);
  }

  @ApiBearerAuth() @Authenticated() @Post('2fa/setup')
  setup2fa(@Req() req: AuthedRequest) { return this.iam.beginTotpSetup(req.user!); }

  @ApiBearerAuth() @Authenticated() @Post('2fa/enable')
  enable2fa(@Req() req: AuthedRequest, @Body() body: unknown) { return this.iam.enableTotp(req.user!, parse(codeSchema, body).code); }

  @ApiBearerAuth() @Authenticated() @Post('2fa/disable')
  async disable2fa(@Req() req: AuthedRequest, @Body() body: unknown) {
    await this.iam.disableTotp(req.user!, parse(disable2faSchema, body));
    return { status: 'ok' };
  }

  @Public() @Post('refresh')
  refresh(@Body() body: unknown) {
    return this.iam.refresh(parse(tokenSchema, body).refreshToken);
  }

  @Public() @Post('logout')
  async logout(@Body() body: unknown) {
    await this.iam.logout(parse(tokenSchema, body).refreshToken);
    return { status: 'ok' };
  }

  @ApiBearerAuth() @Authenticated() @Get('me')
  me(@Req() req: AuthedRequest) {
    const u = req.user!;
    return { id: u.id, email: u.email, fullName: u.fullName, twoFactorEnabled: u.twoFactorEnabled, permissions: [...u.permissions].sort() };
  }
}

@ApiTags('iam')
@ApiBearerAuth()
@Controller('iam')
export class IamController {
  constructor(private readonly iam: IamService) {}

  @RequirePermission('iam.users.read') @Get('users')
  listUsers() { return this.iam.listUsers(); }

  @RequirePermission('iam.users.read') @Get('users/:id')
  getUser(@Param('id', ParseUUIDPipe) id: string) { return this.iam.getUser(id); }

  @RequirePermission('iam.users.create') @Post('users')
  createUser(@Body() body: unknown) { return this.iam.createUser(parse(createUserSchema, body)); }

  @RequirePermission('iam.users.update') @Patch('users/:id')
  updateUser(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.iam.updateUser(id, parse(updateUserSchema, body)); }

  @RequirePermission('iam.users.update') @Post('users/:id/reset-password')
  async resetPassword(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.iam.resetPassword(id, parse(passwordSchema, body).password);
    return { status: 'ok' };
  }

  @RequirePermission('iam.users.update') @Post('users/:id/reset-2fa')
  async reset2fa(@Param('id', ParseUUIDPipe) id: string) {
    await this.iam.adminResetTotp(id);
    return { status: 'ok' };
  }

  @RequirePermission('iam.users.update', 'iam.roles.read') @Put('users/:id/roles')
  setUserRoles(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(userRolesSchema, body);
    return this.iam.setUserRoles(id, [...(b.roleIds ?? []).map((roleId) => ({ roleId, companyId: null })), ...(b.assignments ?? [])]);
  }

  @RequirePermission('iam.roles.read') @Get('roles')
  listRoles() { return this.iam.listRoles(); }

  @RequirePermission('iam.roles.manage') @Post('roles')
  createRole(@Body() body: unknown) { return this.iam.createRole(parse(createRoleSchema, body)); }

  @RequirePermission('iam.roles.manage') @Put('roles/:id/permissions')
  setRolePermissions(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.iam.setRolePermissions(id, parse(rolePermsSchema, body).permissions, ALL_PERMISSION_CODES);
  }

  @RequirePermission('iam.roles.read') @Get('permissions')
  listPermissions() { return PERMISSIONS; }
}
