-- Quality: inspection plans, inspections, nonconformances (NCR) and corrective/preventive actions (CAPA) (T10.5).
CREATE TABLE qa_plans (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  code          text NOT NULL,
  name          text NOT NULL,
  product_id    uuid NOT NULL REFERENCES md_products(id),
  blocking      boolean NOT NULL DEFAULT false, -- a production order of the product cannot complete without a passed inspection
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version       integer NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX qa_plans_code_uq ON qa_plans (company_id, lower(code));
CREATE TABLE qa_plan_chars (
  id        uuid PRIMARY KEY,
  plan_id   uuid NOT NULL REFERENCES qa_plans(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  seq       integer NOT NULL,
  name      text NOT NULL,
  kind      text NOT NULL CHECK (kind IN ('measure', 'pass_fail')),
  unit      text,
  min_value numeric(20,6),
  max_value numeric(20,6),
  critical  boolean NOT NULL DEFAULT false,
  UNIQUE (plan_id, seq),
  CHECK (kind = 'pass_fail' OR min_value IS NOT NULL OR max_value IS NOT NULL),
  CHECK (min_value IS NULL OR max_value IS NULL OR min_value <= max_value)
);

CREATE TABLE qa_inspections (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  number       text NOT NULL,
  plan_id      uuid NOT NULL REFERENCES qa_plans(id),
  product_id   uuid NOT NULL REFERENCES md_products(id),
  order_id     uuid REFERENCES mfg_orders(id),
  lot_ref      text,
  qty_inspected numeric(20,6) NOT NULL CHECK (qty_inspected > 0),
  qty_rejected  numeric(20,6) NOT NULL DEFAULT 0 CHECK (qty_rejected >= 0 AND qty_rejected <= qty_inspected),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'passed', 'failed')),
  notes        text,
  inspected_by uuid,
  closed_at    timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);
CREATE INDEX qa_inspections_order_idx ON qa_inspections (order_id) WHERE order_id IS NOT NULL;
CREATE TABLE qa_results (
  id            uuid PRIMARY KEY,
  inspection_id uuid NOT NULL REFERENCES qa_inspections(id),
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  char_id       uuid NOT NULL REFERENCES qa_plan_chars(id),
  value         numeric(20,6),
  passed        boolean NOT NULL,
  note          text,
  UNIQUE (inspection_id, char_id)
);

CREATE TABLE qa_ncrs (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  number        text NOT NULL,
  product_id    uuid NOT NULL REFERENCES md_products(id),
  inspection_id uuid REFERENCES qa_inspections(id),
  order_id      uuid REFERENCES mfg_orders(id),
  description   text NOT NULL,
  severity      text NOT NULL CHECK (severity IN ('minor', 'major', 'critical')),
  quantity      numeric(20,6) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  disposition   text CHECK (disposition IN ('use_as_is', 'rework', 'scrap', 'return_to_vendor')),
  cause         text,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dispositioned', 'closed')),
  closed_at     timestamptz,
  version       integer NOT NULL DEFAULT 1,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);
CREATE TABLE qa_capas (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  number        text NOT NULL,
  ncr_id        uuid REFERENCES qa_ncrs(id),
  kind          text NOT NULL CHECK (kind IN ('corrective', 'preventive')),
  title         text NOT NULL,
  root_cause    text,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'verified', 'closed')),
  due_date      date,
  effectiveness text,
  closed_at     timestamptz,
  version       integer NOT NULL DEFAULT 1,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);
CREATE TABLE qa_capa_actions (
  id          uuid PRIMARY KEY,
  capa_id     uuid NOT NULL REFERENCES qa_capas(id),
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  description text NOT NULL,
  assignee    text,
  due_date    date,
  done_at     timestamptz
);

-- down
DROP TABLE qa_capa_actions; DROP TABLE qa_capas; DROP TABLE qa_ncrs; DROP TABLE qa_results; DROP TABLE qa_inspections; DROP TABLE qa_plan_chars; DROP TABLE qa_plans;
