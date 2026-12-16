CREATE TABLE sales_settings (
  company_id           uuid PRIMARY KEY REFERENCES org_companies(id),
  max_discount_pct     numeric(7,4) NOT NULL DEFAULT 100 CHECK (max_discount_pct BETWEEN 0 AND 100),
  quote_validity_days  integer NOT NULL DEFAULT 30 CHECK (quote_validity_days BETWEEN 1 AND 365),
  default_warehouse_id uuid REFERENCES inv_warehouses(id),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sales_discount_rules (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  name        text NOT NULL,
  percent     numeric(7,4) NOT NULL CHECK (percent > 0 AND percent <= 100),
  product_id  uuid REFERENCES md_products(id),
  customer_id uuid REFERENCES md_parties(id),
  min_qty     numeric(24,6) NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
  valid_from  date,
  valid_to    date,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sales_discount_rules_company_ix ON sales_discount_rules (company_id, active);

CREATE TABLE sales_quotes (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  number         text NOT NULL,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'accepted', 'rejected', 'converted', 'cancelled')),
  customer_id    uuid NOT NULL REFERENCES md_parties(id),
  quote_date     date NOT NULL,
  valid_until    date NOT NULL,
  currency       text NOT NULL,
  warehouse_id   uuid REFERENCES inv_warehouses(id),
  salesperson_id uuid,
  notes          text,
  subtotal       numeric(24,2) NOT NULL DEFAULT 0,
  discount_total numeric(24,2) NOT NULL DEFAULT 0,
  total          numeric(24,2) NOT NULL DEFAULT 0,
  version        integer NOT NULL DEFAULT 1,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX sales_quotes_number_uq ON sales_quotes (company_id, number);
CREATE INDEX sales_quotes_customer_ix ON sales_quotes (company_id, customer_id);

CREATE TABLE sales_quote_lines (
  id               uuid PRIMARY KEY,
  quote_id         uuid NOT NULL REFERENCES sales_quotes(id) ON DELETE CASCADE,
  company_id       uuid NOT NULL REFERENCES org_companies(id),
  line_no          integer NOT NULL,
  product_id       uuid REFERENCES md_products(id),
  description      text NOT NULL,
  qty              numeric(24,6) NOT NULL CHECK (qty > 0),
  uom_id           uuid REFERENCES md_uoms(id),
  list_price       numeric(24,6) NOT NULL CHECK (list_price >= 0),
  discount_pct     numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  discount_rule_id uuid REFERENCES sales_discount_rules(id),
  unit_price       numeric(24,6) NOT NULL CHECK (unit_price >= 0),
  amount           numeric(24,2) NOT NULL,
  UNIQUE (quote_id, line_no)
);

CREATE TABLE sales_orders (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  number         text NOT NULL,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'rejected', 'partially_delivered', 'delivered', 'closed', 'cancelled')),
  customer_id    uuid NOT NULL REFERENCES md_parties(id),
  quote_id       uuid REFERENCES sales_quotes(id),
  order_date     date NOT NULL,
  promised_date  date,
  customer_po    text,
  currency       text NOT NULL,
  warehouse_id   uuid REFERENCES inv_warehouses(id),
  salesperson_id uuid,
  notes          text,
  subtotal       numeric(24,2) NOT NULL DEFAULT 0,
  discount_total numeric(24,2) NOT NULL DEFAULT 0,
  total          numeric(24,2) NOT NULL DEFAULT 0,
  approval_id    uuid,
  approved_at    timestamptz,
  version        integer NOT NULL DEFAULT 1,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX sales_orders_number_uq ON sales_orders (company_id, number);
CREATE INDEX sales_orders_customer_ix ON sales_orders (company_id, customer_id);
CREATE INDEX sales_orders_salesperson_ix ON sales_orders (company_id, salesperson_id, order_date);

CREATE TABLE sales_order_lines (
  id               uuid PRIMARY KEY,
  order_id         uuid NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
  company_id       uuid NOT NULL REFERENCES org_companies(id),
  line_no          integer NOT NULL,
  product_id       uuid REFERENCES md_products(id),
  description      text NOT NULL,
  qty              numeric(24,6) NOT NULL CHECK (qty > 0),
  uom_id           uuid REFERENCES md_uoms(id),
  list_price       numeric(24,6) NOT NULL CHECK (list_price >= 0),
  discount_pct     numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  discount_rule_id uuid REFERENCES sales_discount_rules(id),
  unit_price       numeric(24,6) NOT NULL CHECK (unit_price >= 0),
  amount           numeric(24,2) NOT NULL,
  warehouse_id     uuid REFERENCES inv_warehouses(id),
  promised_date    date,
  reservation_id   uuid REFERENCES inv_reservations(id),
  reserved_qty     numeric(24,6) NOT NULL DEFAULT 0,
  delivered_qty    numeric(24,6) NOT NULL DEFAULT 0 CHECK (delivered_qty >= 0),
  invoiced_qty     numeric(24,6) NOT NULL DEFAULT 0 CHECK (invoiced_qty >= 0),
  UNIQUE (order_id, line_no)
);

CREATE TABLE sales_commission_plans (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  name        text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('flat', 'tiered')),
  rate        numeric(9,6) NOT NULL DEFAULT 0 CHECK (rate BETWEEN 0 AND 1),
  tiers       jsonb NOT NULL DEFAULT '[]',
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX sales_commission_plans_name_uq ON sales_commission_plans (company_id, lower(name));

CREATE TABLE sales_commission_assignments (
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  user_id     uuid NOT NULL,
  plan_id     uuid NOT NULL REFERENCES sales_commission_plans(id),
  PRIMARY KEY (company_id, user_id)
);

-- down
DROP TABLE sales_commission_assignments;
DROP TABLE sales_commission_plans;
DROP TABLE sales_order_lines;
DROP TABLE sales_orders;
DROP TABLE sales_quote_lines;
DROP TABLE sales_quotes;
DROP TABLE sales_discount_rules;
DROP TABLE sales_settings;
