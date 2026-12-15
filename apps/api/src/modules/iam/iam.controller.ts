import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { parse } from '../../common/validate';
import type { AuthedRequest } from './auth.guard';
import { IamService } from './iam.service';
import { ALL_PERMISSION_CODES, Authenticated, PERMISSIONS, Public, RequirePermission } from './permissions';

const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });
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
    return { id: u.id, email: u.email, fullName: u.fullName, permissions: [...u.permissions].sort() };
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
