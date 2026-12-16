ALTER TABLE sales_settings ADD COLUMN revenue_account_id uuid REFERENCES gl_accounts(id);

CREATE TABLE sales_deliveries (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  number        text NOT NULL,
  order_id      uuid NOT NULL REFERENCES sales_orders(id),
  customer_id   uuid NOT NULL REFERENCES md_parties(id),
  delivery_date date NOT NULL,
  carrier       text,
  tracking_no   text,
  reference     text,
  notes         text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX sales_deliveries_number_uq ON sales_deliveries (company_id, number);
CREATE INDEX sales_deliveries_order_ix ON sales_deliveries (company_id, order_id);

CREATE TABLE sales_delivery_lines (
  id            uuid PRIMARY KEY,
  delivery_id   uuid NOT NULL REFERENCES sales_deliveries(id),
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  line_no       integer NOT NULL,
  order_line_id uuid NOT NULL REFERENCES sales_order_lines(id),
  product_id    uuid REFERENCES md_products(id),
  description   text NOT NULL,
  qty           numeric(24,6) NOT NULL CHECK (qty > 0),
  uom_id        uuid REFERENCES md_uoms(id),
  location_id   uuid REFERENCES inv_locations(id),
  lot_id        uuid REFERENCES inv_lots(id),
  serials       text[],
  move_id       uuid REFERENCES inv_stock_moves(id),
  unit_cost     numeric(24,6),
  returned_qty  numeric(24,6) NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
  UNIQUE (delivery_id, line_no)
);

CREATE TABLE sales_returns (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  number         text NOT NULL,
  delivery_id    uuid NOT NULL REFERENCES sales_deliveries(id),
  order_id       uuid NOT NULL REFERENCES sales_orders(id),
  customer_id    uuid NOT NULL REFERENCES md_parties(id),
  return_date    date NOT NULL,
  reason         text NOT NULL,
  restock        boolean NOT NULL DEFAULT true,
  credit_note_id uuid REFERENCES ar_documents(id),
  notes          text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX sales_returns_number_uq ON sales_returns (company_id, number);

CREATE TABLE sales_return_lines (
  id               uuid PRIMARY KEY,
  return_id        uuid NOT NULL REFERENCES sales_returns(id),
  company_id       uuid NOT NULL REFERENCES org_companies(id),
  line_no          integer NOT NULL,
  delivery_line_id uuid NOT NULL REFERENCES sales_delivery_lines(id),
  order_line_id    uuid NOT NULL REFERENCES sales_order_lines(id),
  qty              numeric(24,6) NOT NULL CHECK (qty > 0),
  location_id      uuid REFERENCES inv_locations(id),
  move_id          uuid REFERENCES inv_stock_moves(id),
  UNIQUE (return_id, line_no)
);

CREATE TABLE sales_order_invoices (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  order_id    uuid NOT NULL REFERENCES sales_orders(id),
  document_id uuid NOT NULL UNIQUE REFERENCES ar_documents(id),
  kind        text NOT NULL CHECK (kind IN ('invoice', 'credit_note')),
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sales_order_invoices_order_ix ON sales_order_invoices (company_id, order_id);

CREATE TABLE sales_order_invoice_lines (
  link_id       uuid NOT NULL REFERENCES sales_order_invoices(id) ON DELETE CASCADE,
  line_no       integer NOT NULL,
  order_line_id uuid NOT NULL REFERENCES sales_order_lines(id),
  qty           numeric(24,6) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (link_id, line_no)
);

-- down
DROP TABLE sales_order_invoice_lines;
DROP TABLE sales_order_invoices;
DROP TABLE sales_return_lines;
DROP TABLE sales_returns;
DROP TABLE sales_delivery_lines;
DROP TABLE sales_deliveries;
ALTER TABLE sales_settings DROP COLUMN revenue_account_id;
