-- Webhooks (transactional outbox over the audit trail) and connectors (T15.2).
CREATE TABLE wh_endpoints (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), name text NOT NULL, url text NOT NULL, secret_enc text NOT NULL, events text[] NOT NULL CHECK (cardinality(events) > 0),
  active boolean NOT NULL DEFAULT true, consecutive_failures integer NOT NULL DEFAULT 0, disabled_reason text, created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, name)
);
CREATE INDEX wh_endpoints_active_idx ON wh_endpoints (company_id) WHERE active;
CREATE TABLE wh_deliveries (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), endpoint_id uuid NOT NULL REFERENCES wh_endpoints(id) ON DELETE CASCADE, event_id uuid NOT NULL, event_type text NOT NULL, payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')), attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(), last_status integer, last_error text,
  delivered_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (endpoint_id, event_id)
);
CREATE INDEX wh_deliveries_due_idx ON wh_deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX wh_deliveries_endpoint_idx ON wh_deliveries (endpoint_id, created_at DESC);
CREATE TABLE conn_connections (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), type text NOT NULL CHECK (type IN ('s3', 'smtp', 'shopify', 'woocommerce')), name text NOT NULL, config jsonb NOT NULL DEFAULT '{}', secret_enc text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')), last_test_at timestamptz, last_test_ok boolean, last_test_message text, created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, name)
);
CREATE TABLE conn_logs (id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), connection_id uuid NOT NULL REFERENCES conn_connections(id) ON DELETE CASCADE, action text NOT NULL, ok boolean NOT NULL, message text, ref text, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX conn_logs_idx ON conn_logs (connection_id, created_at DESC);

ALTER TABLE sales_orders DROP CONSTRAINT sales_orders_source_check;
ALTER TABLE sales_orders ADD CONSTRAINT sales_orders_source_check CHECK (source IN ('internal', 'portal', 'ecommerce'));

-- down
ALTER TABLE sales_orders DROP CONSTRAINT sales_orders_source_check;
ALTER TABLE sales_orders ADD CONSTRAINT sales_orders_source_check CHECK (source IN ('internal', 'portal'));
DROP TABLE conn_logs; DROP TABLE conn_connections; DROP TABLE wh_deliveries; DROP TABLE wh_endpoints;
