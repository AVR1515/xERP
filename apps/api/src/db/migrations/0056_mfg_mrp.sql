-- MRP, master production schedule and capacity (T10.3).
CREATE TABLE mfg_planning_params (
  product_id     uuid PRIMARY KEY REFERENCES md_products(id),
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  procurement    text NOT NULL DEFAULT 'buy' CHECK (procurement IN ('make', 'buy')),
  lead_time_days integer NOT NULL DEFAULT 0 CHECK (lead_time_days >= 0 AND lead_time_days <= 365),
  safety_stock   numeric(20,6) NOT NULL DEFAULT 0 CHECK (safety_stock >= 0),
  lot_min        numeric(20,6) NOT NULL DEFAULT 0 CHECK (lot_min >= 0),
  lot_multiple   numeric(20,6) NOT NULL DEFAULT 0 CHECK (lot_multiple >= 0),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mfg_mps (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  product_id  uuid NOT NULL REFERENCES md_products(id),
  due_date    date NOT NULL,
  quantity    numeric(20,6) NOT NULL CHECK (quantity > 0),
  note        text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mfg_mps_idx ON mfg_mps (company_id, due_date);

CREATE TABLE mfg_mrp_runs (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  number        text NOT NULL,
  start_date    date NOT NULL,
  horizon_days  integer NOT NULL CHECK (horizon_days BETWEEN 1 AND 730),
  warehouse_id  uuid REFERENCES inv_warehouses(id),
  include_sales boolean NOT NULL DEFAULT true,
  include_mps   boolean NOT NULL DEFAULT true,
  summary       jsonb NOT NULL DEFAULT '{}',
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);
CREATE TABLE mfg_mrp_items (
  id            uuid PRIMARY KEY,
  run_id        uuid NOT NULL REFERENCES mfg_mrp_runs(id),
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  product_id    uuid NOT NULL REFERENCES md_products(id),
  kind          text NOT NULL CHECK (kind IN ('make', 'buy')),
  quantity      numeric(20,6) NOT NULL CHECK (quantity > 0),
  due_date      date NOT NULL,
  release_date  date NOT NULL,
  low_level     integer NOT NULL DEFAULT 0,
  status        text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'converted', 'dismissed')),
  converted_ref text,
  decided_by    uuid,
  decided_at    timestamptz
);
CREATE INDEX mfg_mrp_items_run_idx ON mfg_mrp_items (run_id, low_level, due_date);
CREATE TABLE mfg_mrp_messages (
  id          uuid PRIMARY KEY,
  run_id      uuid NOT NULL REFERENCES mfg_mrp_runs(id),
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  product_id  uuid REFERENCES md_products(id),
  code        text NOT NULL,
  message     text NOT NULL,
  ref_date    date
);

-- down
DROP TABLE mfg_mrp_messages; DROP TABLE mfg_mrp_items; DROP TABLE mfg_mrp_runs; DROP TABLE mfg_mps; DROP TABLE mfg_planning_params;
