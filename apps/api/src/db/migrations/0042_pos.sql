CREATE TABLE pos_settings (
  company_id           uuid PRIMARY KEY REFERENCES org_companies(id),
  cash_account_id      uuid REFERENCES gl_accounts(id),
  card_account_id      uuid REFERENCES gl_accounts(id),
  revenue_account_id   uuid REFERENCES gl_accounts(id),
  tax_account_id       uuid REFERENCES gl_accounts(id),
  over_short_account_id uuid REFERENCES gl_accounts(id),
  tax_rate             numeric(8,6) NOT NULL DEFAULT 0 CHECK (tax_rate BETWEEN 0 AND 1),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pos_registers (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  code         text NOT NULL,
  name         text NOT NULL,
  warehouse_id uuid NOT NULL REFERENCES inv_warehouses(id),
  location_id  uuid REFERENCES inv_locations(id),
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

CREATE TABLE pos_shifts (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  register_id   uuid NOT NULL REFERENCES pos_registers(id),
  number        text NOT NULL,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opened_by     uuid NOT NULL REFERENCES iam_users(id),
  opened_at     timestamptz NOT NULL DEFAULT now(),
  opening_cash  numeric(18,2) NOT NULL CHECK (opening_cash >= 0),
  closed_by     uuid REFERENCES iam_users(id),
  closed_at     timestamptz,
  counted_cash  numeric(18,2),
  expected_cash numeric(18,2),
  variance      numeric(18,2),
  close_notes   text,
  UNIQUE (company_id, number)
);
CREATE UNIQUE INDEX pos_one_open_shift ON pos_shifts (register_id) WHERE status = 'open';

CREATE TABLE pos_cash_movements (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  shift_id   uuid NOT NULL REFERENCES pos_shifts(id),
  kind       text NOT NULL CHECK (kind IN ('in', 'out')),
  amount     numeric(18,2) NOT NULL CHECK (amount > 0),
  reason     text NOT NULL,
  created_by uuid NOT NULL REFERENCES iam_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pos_sales (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  number         text NOT NULL,
  client_id      uuid NOT NULL,
  register_id    uuid NOT NULL REFERENCES pos_registers(id),
  shift_id       uuid NOT NULL REFERENCES pos_shifts(id),
  sold_at        timestamptz NOT NULL,
  sale_date      date NOT NULL,
  customer_id    uuid REFERENCES md_parties(id),
  subtotal       numeric(18,2) NOT NULL,
  tax            numeric(18,2) NOT NULL,
  total          numeric(18,2) NOT NULL,
  change_due     numeric(18,2) NOT NULL DEFAULT 0,
  status         text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'voided')),
  offline        boolean NOT NULL DEFAULT false,
  late           boolean NOT NULL DEFAULT false,
  warnings       jsonb NOT NULL DEFAULT '[]',
  void_reason    text,
  voided_at      timestamptz,
  voided_by      uuid REFERENCES iam_users(id),
  gl_posted      boolean NOT NULL DEFAULT false,
  gl_void_posted boolean NOT NULL DEFAULT false,
  created_by     uuid NOT NULL REFERENCES iam_users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, client_id)
);
CREATE INDEX pos_sales_shift ON pos_sales (shift_id);

CREATE TABLE pos_sale_lines (
  id          uuid PRIMARY KEY,
  sale_id     uuid NOT NULL REFERENCES pos_sales(id),
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  line_no     integer NOT NULL,
  product_id  uuid NOT NULL REFERENCES md_products(id),
  description text NOT NULL,
  qty         numeric(18,6) NOT NULL CHECK (qty > 0),
  unit_price  numeric(18,6) NOT NULL CHECK (unit_price >= 0),
  list_price  numeric(18,6),
  discount_pct numeric(7,4) NOT NULL DEFAULT 0,
  amount      numeric(18,2) NOT NULL,
  location_id uuid REFERENCES inv_locations(id),
  move_id     uuid,
  unit_cost   numeric(18,6),
  serials     text[]
);

CREATE TABLE pos_payments (
  id         uuid PRIMARY KEY,
  sale_id    uuid NOT NULL REFERENCES pos_sales(id),
  company_id uuid NOT NULL REFERENCES org_companies(id),
  method     text NOT NULL CHECK (method IN ('cash', 'card', 'other')),
  amount     numeric(18,2) NOT NULL CHECK (amount > 0)
);

-- down
DROP TABLE pos_payments; DROP TABLE pos_sale_lines; DROP TABLE pos_sales; DROP TABLE pos_cash_movements; DROP TABLE pos_shifts; DROP TABLE pos_registers; DROP TABLE pos_settings;
