-- Contracts and subscriptions: recurring lines, scheduled billing into AR, renewals with price escalation (T12.4).
CREATE TABLE ctr_contracts (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL, name text NOT NULL,
  customer_id uuid NOT NULL REFERENCES md_parties(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'suspended', 'cancelled', 'expired')),
  start_date date NOT NULL, end_date date NOT NULL, billing_period text NOT NULL CHECK (billing_period IN ('monthly', 'quarterly', 'annual')),
  periods_billed integer NOT NULL DEFAULT 0, auto_renew boolean NOT NULL DEFAULT false, renewal_months integer NOT NULL DEFAULT 12 CHECK (renewal_months BETWEEN 1 AND 120),
  notice_days integer NOT NULL DEFAULT 30 CHECK (notice_days BETWEEN 0 AND 365), escalator_pct numeric(6,3) NOT NULL DEFAULT 0 CHECK (escalator_pct BETWEEN 0 AND 100),
  renewals integer NOT NULL DEFAULT 0, revenue_account_id uuid REFERENCES gl_accounts(id), tax_state text,
  cancel_reason text, created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, number), CHECK (end_date >= start_date)
);
CREATE TABLE ctr_lines (
  id uuid PRIMARY KEY, contract_id uuid NOT NULL REFERENCES ctr_contracts(id) ON DELETE CASCADE, line_no integer NOT NULL,
  description text NOT NULL, quantity numeric(14,4) NOT NULL CHECK (quantity > 0), unit_price numeric(14,4) NOT NULL CHECK (unit_price >= 0), UNIQUE (contract_id, line_no)
);
CREATE TABLE ctr_invoices (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), contract_id uuid NOT NULL REFERENCES ctr_contracts(id),
  ar_document_id uuid NOT NULL, period_start date NOT NULL, period_end date NOT NULL, amount numeric(18,2) NOT NULL, prorated boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (contract_id, period_start)
);
CREATE TABLE ctr_events (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, company_id uuid NOT NULL, contract_id uuid NOT NULL REFERENCES ctr_contracts(id),
  type text NOT NULL, detail jsonb NOT NULL DEFAULT '{}', actor_id uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ctr_events_contract_ix ON ctr_events (contract_id, seq);
CREATE FUNCTION ctr_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'ctr_events is append-only'; END $$;
CREATE TRIGGER ctr_events_no_change BEFORE UPDATE OR DELETE ON ctr_events FOR EACH ROW EXECUTE FUNCTION ctr_events_append_only();

-- down
DROP TABLE ctr_events; DROP FUNCTION ctr_events_append_only(); DROP TABLE ctr_invoices; DROP TABLE ctr_lines; DROP TABLE ctr_contracts;
