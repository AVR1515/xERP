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

## T1.3 — Organization (`modules/org`) — done
- Tables: `org_companies`, `org_legal_entities`, `org_branches`, `org_departments`; `iam_user_roles.company_id` (NULL = instance-wide).
- Active company comes from the `X-Company-Id` header, validated by the guard against the user's assignments and company status.
  Handlers marked `@CompanyScoped()` require it; permissions are evaluated only from roles that apply to that company.
- Every query on company-owned tables filters by the validated company id (never from the body); cross-company references are rejected.
- Endpoints: `GET|POST /org/companies`, `GET|PATCH /org/company`, CRUD for `/org/legal-entities`, `/org/branches`, `/org/departments` (soft delete, optimistic locking).
- Creating companies requires instance-wide access.

## T1.5 — Audit (`modules/audit`) — done
- `audit_log` is append-only (DB trigger); only the retention purge (`AuditService.purge(days)`) can delete, inside a transaction flagged for it.
- Services record create/update/delete/set_roles/set_permissions/reset_password/login/login_failed with actor, company, request id, IP, before/after.
  Secrets (`password_hash`, tokens, passwords) are stripped before storage.
- `GET /audit` (permission `audit.log.read`) filters by entity, actor, action, company, date range and paginates by cursor.
- UI: Organization and Audit log pages, company switcher, sign-in screen. UI strings are still hard-coded English until T1.4.

## T1.4 — Localization (`modules/locale`, `apps/web/src/i18n`) — done
- Currency catalogue (`loc_currencies`, with decimals per currency, JPY = 0); a company's base currency must exist in it.
- Exchange rates are per company (`loc_exchange_rates`): latest rate on or before the date, inverse fallback, `Decimal` math,
  half-even rounding to the target currency's decimals. API returns amounts/rates as strings (never floats).
- Fiscal calendar derived from the company's start month. Convention: fiscal year is named after the calendar year in which it ends.
  (GL periods with open/close status arrive in T3.2 and will build on these functions.)
- Personal preferences (`locale`: en-US | es-PR | es-US, `timezone`) on the user; UI falls back to the browser language.
- UI: catalogues `en.ts` / `es.ts` (a test enforces identical keys and placeholders), `useI18n()` with money/number/date helpers
  (calendar dates are formatted without timezone drift; timestamps use the user's time zone). All existing screens migrated.

## T1.2 Enterprise authentication
- **2FA (TOTP, RFC 6238)**: SHA-1/6 digits/30 s, ±1 step window, replay blocked via `totp_last_step`; 10 recovery codes stored hashed.
  Login returns `{mfaRequired, mfaToken}` (short-lived JWT, purpose `mfa`) and `POST /auth/login/mfa` completes it. Secrets encrypted at rest (AES-256-GCM).
- **Providers** (`iam_auth_providers`, admin-managed with `iam.auth.manage`; secrets never returned):
  OIDC (authorization code + PKCE + state + nonce, ID-token verified with JWKS), LDAP/AD (service bind → search → user bind, RFC 4515 escaping,
  empty passwords rejected, generic 401), SAML 2.0 (signed assertions required, SP-initiated only, assertion-ID replay protection).
- External identities link to a local user only by verified email from a trusted provider; auto-provisioning is optional per provider.
- Browser flows never put tokens in URLs: the callback redirects with a one-time exchange code redeemed through `POST /auth/sso/exchange`.
- Tests: mock OIDC IdP, ldapjs directory, SAML IdP with a generated certificate and xml-crypto signatures.

## T1.6 Common services (`modules/platform`)
Generic, attachable to any record by `(entityType, entityId)`; every query is confined to the active company and every change is audited.
- **Tags**: `/tags` (manage), `/records/:type/:id/tags[/:tagId]` (apply/remove). Names unique per company, case-insensitive.
- **Comments**: threaded (`parentId`), edit by author only, delete by author or holder of `platform.comments.moderate`; soft delete.
- **Attachments**: raw-body upload `POST /records/:type/:id/attachments?filename=…` (limit `MAX_UPLOAD_MB`, default 25), stored under `STORAGE_DIR`
  with SHA-256 verified on every download, sanitised names, served as `attachment` with `nosniff` and a sandbox CSP. Delete is soft.
- **Notifications**: in-app per user (`GET /notifications`, `POST /notifications/read`), plus optional e-mail through an outbox
  (`SMTP_URL`, `MAIL_FROM`) with retry/backoff (5 attempts). Modules call `PlatformService.notify({...})`.
- Record-level permission (can this user see invoice X?) is enforced by the owning module; these services check company and platform permissions only.

## T1.7 Document numbering (`/numbering`)
- One series per company and document type: format `INV-{YYYY}-{N:5}` (tokens `{YYYY}`, `{YY}`, `{MM}`, exactly one `{N}`/`{N:width}`), reset `never|yearly|monthly`, start value, `gapless`.
- Yearly/monthly resets require the matching date tokens, so numbers remain unique.
- `NumberingService.allocate(companyId, docType, date, client?)`: atomic upsert counter. **Gapless** series must receive the caller's transaction client —
  the counter row stays locked until commit, so a rollback returns the number and issuers are serialised. Non-gapless series are unique and increasing but may leave gaps.
- Reset policy and start value freeze after the first number is issued; the format may change (issued numbers are not rewritten). Optimistic locking on edits. Fiscal-year resets arrive with the GL calendar (T3.2).

## T1.8 Custom fields (`/custom-fields`)
- Definitions per company and record type (`entityType`): `text | number | date | boolean | select | multiselect`, `required`, constraints in `config`
  (`maxLength`, `min`/`max`, `options`). `key` and `type` are permanent; fields are deactivated, never deleted, so data is kept.
- Values: `GET|PUT /records/:type/:id/custom-fields` (PUT merges, `null` clears, unknown keys and invalid values give 400 with every error; required fields enforced).
  Values live in `cf_values` (jsonb), each write is audited with before/after.
- Modules read them with `CustomFieldsService.get/getMany` for API payloads, lists, exports and reports. The generic UI form arrives with T1.11.

## T1.9 Approval workflows (`/approvals`)
- **Policies** per company and record type: amount range (`minAmount`/`maxAmount`, exact decimals), priority (lowest wins), 1–10 ordered steps.
  Approver = a user or a role (holders in the company or instance-wide); optional escalation (`escalateAfterHours` → `escalateToUser`).
- **Requests**: `POST /approvals/requests` picks the first matching policy and snapshots its steps (later policy edits do not affect running requests).
  One open request per record. Approve/reject act on the current step; rejection needs a comment and ends the request; resubmission is allowed.
- **Controls**: the requester can never decide their own request; only eligible approvers (named user, role holder, escalation target after escalation,
  or an active delegate of one of them) can act; every action lands in `wf_history` and in the audit log.
- **Delegation**: a user delegates to another for a date range and can revoke it. **Escalation**: `escalateOverdue()` runs every 5 minutes, once per step.
- **Integration**: `ApprovalsService.onDecision(fn)` lets the owning module react to approved/rejected/cancelled; approvers and requesters get in-app + e-mail notifications.

## T1.10 Licensing (`/license`)
- Licence = `base64url(JSON).base64url(Ed25519 signature)`, verified **offline** against the vendor public key (`LICENSE_PUBLIC_KEY` or `LICENSE_PUBLIC_KEY_FILE`).
  Payload: customer, licensed `modules`, `maxUsers`, `maxCompanies`, `issuedAt`, `expiresAt`, `graceDays` (default 30).
- Vendor tooling: `node scripts/license-tool.mjs keygen|sign|inspect`. The private key never ships with the product.
- States: `valid`, `grace` (past expiry, still works, warns), `expired` (licensed modules and user/company changes blocked), `evaluation` (no licence: core only, 25 users / 5 companies), `invalid` (bad signature/missing key/clock turned back).
- Core platform modules (iam, org, locale, audit, platform, workflow, licensing) never need a licence entry. Business modules mark controllers with `@RequireModule('gl')`; the global `LicenseGuard` answers 403 when not licensed.
- Caps enforced on create/enable user, external provisioning and create company; installing a licence smaller than current usage is refused. `GET /license/modules` feeds the UI.
- `lic_clock` remembers the latest time seen; a clock more than a day behind marks the licence invalid.

## T1.11 UI shell / T1.12 Admin UI (`apps/web/src`)
- **Registering a module = one file**: `src/modules/<name>.module.tsx` default-exports `defineModule({ id, group, label, permission?, licenseModule?, shortcut?, component })`.
  The shell auto-discovers it (`import.meta.glob`); nav hides pages the user lacks permission for, locks unlicensed modules, lists roadmap modules as "coming soon".
- Shell: hash routing, command palette (Ctrl/Cmd+K), `g`+letter shortcuts and `?` help, light/dark/system theme, notification bell, company switcher.
- Shared building blocks: `DataTable` (filter, natural sort, column chooser, pagination, CSV export with formula-injection protection) and form fields.
- Admin pages: Users & roles (create, enable/disable, role assignment, reset password/2FA, permission editor), Organization (create company), Licence (status, install), Audit log (DataTable).
- Tests cover registry rules, permission/licence filtering, shortcuts, sorting/filtering/pagination and CSV export.
