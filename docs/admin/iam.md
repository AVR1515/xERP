# Users, roles and permissions (admin guide)

- First start: set `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` (>= 12 chars, upper, lower, digit) in the environment.
  The first administrator is created once, with "must change password" set. Remove the variables afterwards.
- In production `JWT_SECRET` (>= 32 random characters) is mandatory; the API refuses to start without it.
- Sessions: access token 15 min, refresh token 30 days (rotated on every use). Disabling a user or resetting a password ends all their sessions.
- Five failed logins lock the account for 15 minutes.
- Roles are sets of permissions (`<module>.<resource>.<action>`). The built-in `admin` role always has every permission and cannot be edited.
- API reference: `/docs` (OpenAPI).

## Two-step verification and single sign-on
- Users enable TOTP under *Administration → Account security* (QR code + 10 one-time recovery codes). An administrator with `iam.users.update` can reset a user's 2FA.
- Administrators configure OIDC, SAML and LDAP/Active Directory providers via `/api/v1/iam/auth-providers` (permission `iam.auth.manage`).
  Set `PUBLIC_URL` to the externally visible address: it forms the redirect/ACS URLs (`/api/v1/auth/sso/callback`, `/api/v1/auth/saml/<id>/acs`) registered at the identity provider.
- Set `SECRETS_KEY` (32+ random characters) to encrypt provider and TOTP secrets; otherwise `JWT_SECRET` is used. Changing it makes stored secrets unreadable.
- Enabled providers appear as buttons on the sign-in page; LDAP providers switch the form to directory credentials.

## Licence
Install the licence under *Administration → Licence* (or `POST /api/v1/license`). The installation must carry the vendor public key
(`LICENSE_PUBLIC_KEY_FILE=/path/license-public.pem`). Without a licence the system runs in evaluation mode (core modules only).
