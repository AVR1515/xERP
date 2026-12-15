# Users, roles and permissions (admin guide)

- First start: set `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` (>= 12 chars, upper, lower, digit) in the environment.
  The first administrator is created once, with "must change password" set. Remove the variables afterwards.
- In production `JWT_SECRET` (>= 32 random characters) is mandatory; the API refuses to start without it.
- Sessions: access token 15 min, refresh token 30 days (rotated on every use). Disabling a user or resetting a password ends all their sessions.
- Five failed logins lock the account for 15 minutes.
- Roles are sets of permissions (`<module>.<resource>.<action>`). The built-in `admin` role always has every permission and cannot be edited.
- API reference: `/docs` (OpenAPI).
