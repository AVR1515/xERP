-- Fixed assets: classes, multiple depreciation books, monthly depreciation runs, transfers, revaluation, disposal (T13.1).
CREATE TABLE fa_books (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), code text NOT NULL, name text NOT NULL,
  is_primary boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, code)
);
CREATE UNIQUE INDEX fa_books_one_primary ON fa_books (company_id) WHERE is_primary;
CREATE TABLE fa_classes (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), code text NOT NULL, name text NOT NULL,
  asset_account_id uuid NOT NULL REFERENCES gl_accounts(id), accum_account_id uuid NOT NULL REFERENCES gl_accounts(id),
  expense_account_id uuid NOT NULL REFERENCES gl_accounts(id), gain_loss_account_id uuid NOT NULL REFERENCES gl_accounts(id),
  method text NOT NULL DEFAULT 'straight_line' CHECK (method IN ('straight_line', 'declining_balance', 'sum_of_digits')),
  life_months integer NOT NULL CHECK (life_months BETWEEN 1 AND 1200), salvage_pct numeric(6,3) NOT NULL DEFAULT 0 CHECK (salvage_pct BETWEEN 0 AND 100),
  db_factor numeric(4,2) NOT NULL DEFAULT 2.00 CHECK (db_factor > 0 AND db_factor <= 4), active boolean NOT NULL DEFAULT true, UNIQUE (company_id, code)
);
CREATE TABLE fa_assets (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL, name text NOT NULL, class_id uuid NOT NULL REFERENCES fa_classes(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_service', 'disposed')),
  acquisition_date date NOT NULL, in_service_date date, cost numeric(18,2) NOT NULL CHECK (cost > 0), serial_no text, location text, cost_center_id uuid REFERENCES gl_cost_centers(id),
  disposed_on date, proceeds numeric(18,2), disposal_journal_id uuid, created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1, UNIQUE (company_id, number)
);
CREATE TABLE fa_asset_books (
  id uuid PRIMARY KEY, asset_id uuid NOT NULL REFERENCES fa_assets(id), book_id uuid NOT NULL REFERENCES fa_books(id),
  method text NOT NULL, life_months integer NOT NULL CHECK (life_months > 0), db_factor numeric(4,2) NOT NULL DEFAULT 2.00,
  cost numeric(18,2) NOT NULL, salvage_value numeric(18,2) NOT NULL DEFAULT 0 CHECK (salvage_value >= 0), start_period date NOT NULL, UNIQUE (asset_id, book_id), CHECK (salvage_value <= cost)
);
CREATE TABLE fa_runs (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), period date NOT NULL, created_by uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE fa_depreciation (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), asset_id uuid NOT NULL REFERENCES fa_assets(id), book_id uuid NOT NULL REFERENCES fa_books(id),
  period date NOT NULL, amount numeric(18,2) NOT NULL CHECK (amount >= 0), accumulated numeric(18,2) NOT NULL, run_id uuid NOT NULL REFERENCES fa_runs(id), journal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (asset_id, book_id, period)
);
CREATE TABLE fa_transactions (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, company_id uuid NOT NULL, asset_id uuid NOT NULL REFERENCES fa_assets(id), type text NOT NULL,
  tx_date date NOT NULL, amount numeric(18,2), detail jsonb NOT NULL DEFAULT '{}', journal_id uuid, actor_id uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fa_tx_asset_ix ON fa_transactions (asset_id, seq);
CREATE FUNCTION fa_append_only() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER fa_transactions_no_change BEFORE UPDATE OR DELETE ON fa_transactions FOR EACH ROW EXECUTE FUNCTION fa_append_only();
CREATE TRIGGER fa_depreciation_no_change BEFORE UPDATE OR DELETE ON fa_depreciation FOR EACH ROW EXECUTE FUNCTION fa_append_only();

-- down
DROP TABLE fa_transactions; DROP TABLE fa_depreciation; DROP FUNCTION fa_append_only(); DROP TABLE fa_runs; DROP TABLE fa_asset_books; DROP TABLE fa_assets; DROP TABLE fa_classes; DROP TABLE fa_books;
