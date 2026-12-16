-- Inventory valuation: costing method per product, running positions, FIFO layers, valuation sub-ledger and landed costs.
CREATE TABLE inv_product_valuation (
  product_id    uuid PRIMARY KEY REFERENCES md_products(id),
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  method        text NOT NULL DEFAULT 'avg' CHECK (method IN ('fifo', 'avg', 'standard')),
  standard_cost numeric(24,6) CHECK (standard_cost IS NULL OR standard_cost >= 0),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (method <> 'standard' OR standard_cost IS NOT NULL)
);

-- One row per product: total quantity across all locations (incl. in transit) and its book value in base currency.
CREATE TABLE inv_valuation_positions (
  product_id uuid PRIMARY KEY REFERENCES md_products(id),
  company_id uuid NOT NULL REFERENCES org_companies(id),
  qty        numeric(24,6) NOT NULL DEFAULT 0,
  value      numeric(24,2) NOT NULL DEFAULT 0,
  last_cost  numeric(24,6),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE inv_cost_layers (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  product_id      uuid NOT NULL REFERENCES md_products(id),
  move_id         uuid REFERENCES inv_stock_moves(id),
  received_date   date NOT NULL,
  qty_in          numeric(24,6) NOT NULL CHECK (qty_in > 0),
  qty_remaining   numeric(24,6) NOT NULL CHECK (qty_remaining >= 0),
  value_remaining numeric(24,2) NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inv_layers_fifo_idx ON inv_cost_layers (company_id, product_id, received_date, created_at) WHERE qty_remaining > 0;
CREATE UNIQUE INDEX inv_layers_move_uq ON inv_cost_layers (move_id) WHERE move_id IS NOT NULL;

-- Valuation sub-ledger (append-only). `value` changes inventory; `variance` is the P&L side (PPV, landed cost on consumed units).
CREATE TABLE inv_cost_entries (
  id             uuid PRIMARY KEY,
  entry_no       bigint GENERATED ALWAYS AS IDENTITY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  product_id     uuid NOT NULL REFERENCES md_products(id),
  move_id        uuid REFERENCES inv_stock_moves(id),
  kind           text NOT NULL CHECK (kind IN ('receipt', 'issue', 'adjust_in', 'adjust_out', 'landed', 'revaluation', 'opening')),
  entry_date     date NOT NULL,
  qty            numeric(24,6) NOT NULL DEFAULT 0,
  unit_cost      numeric(24,6),
  value          numeric(24,2) NOT NULL DEFAULT 0,
  variance       numeric(24,2) NOT NULL DEFAULT 0,
  reference_type text,
  reference_id   uuid,
  memo           text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inv_cost_entries_idx ON inv_cost_entries (company_id, product_id, entry_no);
CREATE FUNCTION inv_cost_entries_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'inv_cost_entries is append-only'; END $$;
CREATE TRIGGER inv_cost_entries_no_change BEFORE UPDATE OR DELETE ON inv_cost_entries FOR EACH ROW EXECUTE FUNCTION inv_cost_entries_guard();
CREATE TRIGGER inv_cost_entries_no_truncate BEFORE TRUNCATE ON inv_cost_entries FOR EACH STATEMENT EXECUTE FUNCTION inv_cost_entries_guard();

CREATE TABLE inv_landed_costs (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  number     text,
  cost_date  date NOT NULL,
  basis      text NOT NULL CHECK (basis IN ('qty', 'value')),
  total      numeric(24,2) NOT NULL CHECK (total > 0),
  memo       text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX inv_landed_number_uq ON inv_landed_costs (company_id, number) WHERE number IS NOT NULL;
CREATE TABLE inv_landed_cost_charges (
  id          uuid PRIMARY KEY,
  landed_id   uuid NOT NULL REFERENCES inv_landed_costs(id),
  description text NOT NULL,
  amount      numeric(24,2) NOT NULL CHECK (amount > 0)
);
CREATE TABLE inv_landed_cost_targets (
  landed_id      uuid NOT NULL REFERENCES inv_landed_costs(id),
  move_id        uuid NOT NULL REFERENCES inv_stock_moves(id),
  product_id     uuid NOT NULL REFERENCES md_products(id),
  allocated      numeric(24,2) NOT NULL,
  inventory_part numeric(24,2) NOT NULL,
  expensed_part  numeric(24,2) NOT NULL,
  PRIMARY KEY (landed_id, move_id)
);

-- Opening positions for stock that existed before valuation (valued at zero until revalued).
INSERT INTO inv_valuation_positions (product_id, company_id, qty, value)
  SELECT product_id, company_id, sum(qty), 0 FROM inv_stock_levels GROUP BY product_id, company_id HAVING sum(qty) > 0;
INSERT INTO inv_cost_layers (id, company_id, product_id, received_date, qty_in, qty_remaining, value_remaining)
  SELECT gen_random_uuid(), p.company_id, p.product_id, CURRENT_DATE, p.qty, p.qty, 0 FROM inv_valuation_positions p;
-- down
DROP TABLE inv_landed_cost_targets;
DROP TABLE inv_landed_cost_charges;
DROP TABLE inv_landed_costs;
DROP TABLE inv_cost_entries;
DROP FUNCTION inv_cost_entries_guard();
DROP TABLE inv_cost_layers;
DROP TABLE inv_valuation_positions;
DROP TABLE inv_product_valuation;
