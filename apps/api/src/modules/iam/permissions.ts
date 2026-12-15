import { SetMetadata } from '@nestjs/common';

/** Permission catalog. Format: <module>.<resource>.<action>. Modules append their own entries. */
export const PERMISSIONS = [
  { code: 'iam.users.read', description: 'View users' },
  { code: 'iam.users.create', description: 'Create users' },
  { code: 'iam.users.update', description: 'Update, disable and reset users' },
  { code: 'iam.roles.read', description: 'View roles and permissions' },
  { code: 'iam.roles.manage', description: 'Create roles and edit their permissions' },
] as const;

export const ALL_PERMISSION_CODES: string[] = PERMISSIONS.map((p) => p.code);

export const PUBLIC_KEY = 'xerp:public';
export const AUTHENTICATED_KEY = 'xerp:authenticated';
export const PERMISSIONS_KEY = 'xerp:permissions';

/** No authentication required. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Any signed-in user. */
export const Authenticated = () => SetMetadata(AUTHENTICATED_KEY, true);
/** Signed-in user holding ALL listed permissions. */
export const RequirePermission = (...codes: string[]) => SetMetadata(PERMISSIONS_KEY, codes);
