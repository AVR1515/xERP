-- Budgets, forecasts, budget control and encumbrances (T13.2).
CREATE TABLE bud_budgets (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), name text NOT NULL, year integer NOT NULL CHECK (year BETWEEN 2000 AND 2200),
  kind text NOT NULL DEFAULT 'budget' CHECK (kind IN ('budget', 'forecast')), status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'archived')),
  control_mode text NOT NULL DEFAULT 'none' CHECK (control_mode IN ('none', 'warn', 'block')), notes text,
  approved_by uuid, approved_at timestamptz, created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1, UNIQUE (company_id, year, name)
);
CREATE TABLE bud_lines (
  id uuid PRIMARY KEY, budget_id uuid NOT NULL REFERENCES bud_budgets(id) ON DELETE CASCADE, account_id uuid NOT NULL REFERENCES gl_accounts(id),
  cost_center_id uuid REFERENCES gl_cost_centers(id), month integer NOT NULL CHECK (month BETWEEN 1 AND 12), amount numeric(18,2) NOT NULL CHECK (amount >= 0)
);
CREATE UNIQUE INDEX bud_lines_uq ON bud_lines (budget_id, account_id, COALESCE(cost_center_id, '00000000-0000-0000-0000-000000000000'::uuid), month);
CREATE INDEX bud_lines_account_ix ON bud_lines (account_id);
CREATE TABLE bud_encumbrances (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), source_type text NOT NULL CHECK (source_type IN ('manual', 'po')), source_ref text NOT NULL,
  description text NOT NULL, account_id uuid NOT NULL REFERENCES gl_accounts(id), cost_center_id uuid REFERENCES gl_cost_centers(id), enc_date date NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0), liquidated numeric(18,2) NOT NULL DEFAULT 0 CHECK (liquidated >= 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'cancelled')), created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, source_type, source_ref), CHECK (liquidated <= amount)
);
CREATE INDEX bud_enc_account_ix ON bud_encumbrances (company_id, account_id, status);

-- down
DROP TABLE bud_encumbrances; DROP TABLE bud_lines; DROP TABLE bud_budgets;
