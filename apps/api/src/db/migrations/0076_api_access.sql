-- Public API access (T15.1): service clients with API keys / OAuth2 client credentials, scopes, rate limits and usage.
CREATE TABLE api_clients (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), name text NOT NULL, client_id text NOT NULL UNIQUE, secret_hash text NOT NULL UNIQUE, secret_hint text NOT NULL,
  scopes text[] NOT NULL CHECK (cardinality(scopes) > 0), rate_limit_per_min integer NOT NULL DEFAULT 600 CHECK (rate_limit_per_min BETWEEN 10 AND 100000),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')), expires_at timestamptz, last_used_at timestamptz, created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), rotated_at timestamptz
);
CREATE INDEX api_clients_company_idx ON api_clients (company_id);
CREATE TABLE api_usage (client_id uuid NOT NULL REFERENCES api_clients(id) ON DELETE CASCADE, day date NOT NULL, requests integer NOT NULL DEFAULT 0, rate_limited integer NOT NULL DEFAULT 0, PRIMARY KEY (client_id, day));

-- down
DROP TABLE api_usage; DROP TABLE api_clients;
