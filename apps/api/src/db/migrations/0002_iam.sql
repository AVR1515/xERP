CREATE TABLE iam_users (
  id                   uuid PRIMARY KEY,
  email                text NOT NULL,
  full_name            text NOT NULL,
  password_hash        text NOT NULL,
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  failed_attempts      integer NOT NULL DEFAULT 0,
  locked_until         timestamptz,
  must_change_password boolean NOT NULL DEFAULT false,
  version              integer NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  deleted_at           timestamptz
);
CREATE UNIQUE INDEX iam_users_email_uq ON iam_users (lower(email)) WHERE deleted_at IS NULL;

CREATE TABLE iam_roles (
  id          uuid PRIMARY KEY,
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  description text,
  is_system   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE iam_role_permissions (
  role_id    uuid NOT NULL REFERENCES iam_roles(id) ON DELETE CASCADE,
  permission text NOT NULL CHECK (permission ~ '^[a-z0-9_]+\.[a-z0-9_]+\.[a-z0-9_]+$'),
  PRIMARY KEY (role_id, permission)
);

CREATE TABLE iam_user_roles (
  user_id uuid NOT NULL REFERENCES iam_users(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES iam_roles(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE iam_refresh_tokens (
  id         uuid PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES iam_users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX iam_refresh_tokens_user_idx ON iam_refresh_tokens (user_id);

-- down
DROP TABLE iam_refresh_tokens;
DROP TABLE iam_user_roles;
DROP TABLE iam_role_permissions;
DROP TABLE iam_roles;
DROP TABLE iam_users;
