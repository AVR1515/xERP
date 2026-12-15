# Phase 1 — Platform, identity and security (spec)

Status legend follows ROADMAP.md. This spec is updated as tasks land.

## T1.1 — IAM module (`apps/api/src/modules/iam`)

**Data model** (migration `0002_iam.sql`)
- `iam_users` (id uuid v7, email unique case-insensitive among non-deleted, full_name, password_hash, status active|disabled,
  failed_attempts, locked_until, must_change_password, version, created_at, updated_at, deleted_at)
- `iam_roles` (id, code unique, name, description, is_system)
- `iam_role_permissions` (role_id, permission) — permission format `<module>.<resource>.<action>`
- `iam_user_roles` (user_id, role_id) — gains `company_id` (nullable = all companies) in T1.3
- `iam_refresh_tokens` (id, user_id, token_hash, expires_at, revoked_at) — opaque random tokens, stored hashed, rotated on use;
  presenting an already-revoked token revokes every token of that user (theft detection)

**Auth**
- Passwords: scrypt (N=16384, r=8, p=1), policy: >= 12 chars, upper, lower, digit. Lockout: 5 failures -> 15 minutes.
- Access token: HS256 JWT, 15 min (`sub`, `iat`, `exp`, `iss=xerp`). Permissions are NOT in the token: they are loaded per
  request so role changes and disabling take effect immediately.
- Login failures return one generic message and run a dummy hash to keep timing uniform.

**Authorization (deny by default)**
- Global guard. Every handler must declare exactly one of `@Public()`, `@Authenticated()`, `@RequirePermission(...)`.
  A handler with no declaration answers 403. An automated test walks every route and fails if one is undeclared.
- Permission catalog lives in code (`permissions.ts`); the system role `admin` is re-synced with the full catalog at startup.
- Bootstrap: when no users exist and `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` are set, create the first admin.

**Endpoints** (`/api/v1`)
- `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me`
- `GET|POST /iam/users`, `GET|PATCH /iam/users/:id`, `POST /iam/users/:id/reset-password`, `PUT /iam/users/:id/roles`
- `GET|POST /iam/roles`, `PUT /iam/roles/:id/permissions`, `GET /iam/permissions`

**Tests**: login/refresh/logout, lockout, policy, token tampering/expiry, permission matrix (limited role vs admin),
undeclared-route detector, refresh reuse detection.

## Later tasks (details added when started)
T1.2 enterprise auth, T1.3 org, T1.4 localization, T1.5 audit, T1.6 common services, T1.7 numbering, T1.8 custom fields,
T1.9 approvals, T1.10 licensing, T1.11 UI shell, T1.12 admin UI.
