-- Equipment maintenance: assets, preventive plans, work orders with spare parts and downtime (T10.6).
CREATE TABLE mnt_assets (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  code           text NOT NULL,
  name           text NOT NULL,
  work_center_id uuid REFERENCES mfg_work_centers(id),
  serial_no      text,
  location_note  text,
  labor_rate_hour numeric(20,4) NOT NULL DEFAULT 0 CHECK (labor_rate_hour >= 0),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mnt_assets_code_uq ON mnt_assets (company_id, lower(code));

CREATE TABLE mnt_plans (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  asset_id      uuid NOT NULL REFERENCES mnt_assets(id),
  name          text NOT NULL,
  instructions  text,
  interval_days integer NOT NULL CHECK (interval_days BETWEEN 1 AND 3650),
  next_due      date NOT NULL,
  last_done     date,
  active        boolean NOT NULL DEFAULT true,
  version       integer NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mnt_orders (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  number          text NOT NULL,
  asset_id        uuid NOT NULL REFERENCES mnt_assets(id),
  plan_id         uuid REFERENCES mnt_plans(id),
  kind            text NOT NULL CHECK (kind IN ('preventive', 'corrective')),
  priority        text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  title           text NOT NULL,
  description     text,
  stopped         boolean NOT NULL DEFAULT false, -- the asset is out of service while the order is open
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'completed', 'cancelled')),
  due_date        date,
  reported_at     timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  completed_at    timestamptz,
  downtime_minutes integer NOT NULL DEFAULT 0 CHECK (downtime_minutes >= 0),
  labor_minutes   integer NOT NULL DEFAULT 0 CHECK (labor_minutes >= 0),
  labor_cost      numeric(24,2) NOT NULL DEFAULT 0,
  parts_cost      numeric(24,2) NOT NULL DEFAULT 0,
  resolution      text,
  version         integer NOT NULL DEFAULT 1,
  created_by      uuid,
  UNIQUE (company_id, number)
);
CREATE INDEX mnt_orders_asset_idx ON mnt_orders (asset_id, completed_at);
CREATE UNIQUE INDEX mnt_orders_open_plan_uq ON mnt_orders (plan_id) WHERE plan_id IS NOT NULL AND status IN ('open', 'in_progress');

CREATE TABLE mnt_order_parts (
  id         uuid PRIMARY KEY,
  order_id   uuid NOT NULL REFERENCES mnt_orders(id),
  company_id uuid NOT NULL REFERENCES org_companies(id),
  product_id uuid NOT NULL REFERENCES md_products(id),
  quantity   numeric(20,6) NOT NULL CHECK (quantity > 0),
  cost       numeric(24,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- down
DROP TABLE mnt_order_parts; DROP TABLE mnt_orders; DROP TABLE mnt_plans; DROP TABLE mnt_assets;
