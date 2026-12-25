CREATE TABLE plg_publishers (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  key_id     text NOT NULL,
  name       text NOT NULL,
  public_key text NOT NULL,
  created_by uuid REFERENCES iam_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, key_id)
);
CREATE TABLE plg_plugins (
  id                  uuid PRIMARY KEY,
  company_id          uuid NOT NULL REFERENCES org_companies(id),
  key                 text NOT NULL,
  name                text NOT NULL,
  version             text NOT NULL,
  manifest            jsonb NOT NULL,
  code                text NOT NULL,
  code_sha256         text NOT NULL,
  publisher_key_id    text,
  granted_permissions text[] NOT NULL DEFAULT '{}',
  license_expires_at  timestamptz,
  license_token       text,
  status              text NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled', 'disabled')),
  installed_by        uuid REFERENCES iam_users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, key)
);
CREATE TABLE plg_kv (
  plugin_id uuid NOT NULL REFERENCES plg_plugins(id) ON DELETE CASCADE,
  k         text NOT NULL,
  v         jsonb NOT NULL,
  PRIMARY KEY (plugin_id, k)
);
CREATE TABLE plg_runs (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  plugin_id   uuid NOT NULL REFERENCES plg_plugins(id) ON DELETE CASCADE,
  trigger     text NOT NULL,
  status      text NOT NULL CHECK (status IN ('ok', 'failed', 'timeout')),
  duration_ms integer NOT NULL,
  logs        jsonb,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX plg_runs_idx ON plg_runs (plugin_id, created_at DESC);

-- down
DROP TABLE plg_runs;
DROP TABLE plg_kv;
DROP TABLE plg_plugins;
DROP TABLE plg_publishers;
