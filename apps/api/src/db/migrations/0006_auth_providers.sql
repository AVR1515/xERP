-- Users that sign in only through an external identity provider have no local password.
ALTER TABLE iam_users ALTER COLUMN password_hash DROP NOT NULL;

-- TOTP second factor (RFC 6238). The secret is stored encrypted; recovery codes only as SHA-256 hashes.
ALTER TABLE iam_users ADD COLUMN totp_secret_enc text;
ALTER TABLE iam_users ADD COLUMN totp_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE iam_users ADD COLUMN totp_last_step bigint;
ALTER TABLE iam_users ADD COLUMN totp_recovery_hashes text[] NOT NULL DEFAULT '{}';

CREATE TABLE iam_auth_providers (
  id              uuid PRIMARY KEY,
  type            text NOT NULL CHECK (type IN ('oidc', 'ldap', 'saml')),
  name            text NOT NULL,
  enabled         boolean NOT NULL DEFAULT true,
  config          jsonb NOT NULL,
  secret_enc      text,
  auto_provision  boolean NOT NULL DEFAULT false,
  default_role_id uuid REFERENCES iam_roles(id) ON DELETE SET NULL,
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE iam_external_identities (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES iam_users(id) ON DELETE CASCADE,
  provider_id uuid NOT NULL REFERENCES iam_auth_providers(id) ON DELETE CASCADE,
  subject     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, subject)
);
CREATE INDEX iam_external_identities_user_idx ON iam_external_identities (user_id);

-- Short-lived state for browser redirect flows (OIDC / SAML). Only hashes of the secrets are stored.
CREATE TABLE iam_sso_states (
  state_hash    text PRIMARY KEY,
  provider_id   uuid NOT NULL REFERENCES iam_auth_providers(id) ON DELETE CASCADE,
  nonce         text,
  code_verifier text,
  expires_at    timestamptz NOT NULL
);

-- One-time codes that let the SPA swap a completed SSO login for tokens without putting tokens in a URL.
CREATE TABLE iam_sso_exchange (
  code_hash  text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES iam_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);

-- down
DROP TABLE iam_sso_exchange;
DROP TABLE iam_sso_states;
DROP TABLE iam_external_identities;
DROP TABLE iam_auth_providers;
ALTER TABLE iam_users DROP COLUMN totp_recovery_hashes;
ALTER TABLE iam_users DROP COLUMN totp_last_step;
ALTER TABLE iam_users DROP COLUMN totp_enabled;
ALTER TABLE iam_users DROP COLUMN totp_secret_enc;
UPDATE iam_users SET password_hash = '!' WHERE password_hash IS NULL;
ALTER TABLE iam_users ALTER COLUMN password_hash SET NOT NULL;
