-- RFQs and vendor quotes, purchase orders, blanket agreements.
CREATE TABLE proc_agreements (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  number        text NOT NULL,
  vendor_id     uuid NOT NULL REFERENCES md_parties(id),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'closed')),
  start_date    date NOT NULL,
  end_date      date NOT NULL CHECK (end_date >= start_date),
  currency      text NOT NULL,
  total_limit   numeric(24,2) CHECK (total_limit IS NULL OR total_limit > 0),
  released_amount numeric(24,2) NOT NULL DEFAULT 0,
  payment_terms_id uuid REFERENCES md_payment_terms(id),
  notes         text,
  version       integer NOT NULL DEFAULT 1,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz
);
CREATE UNIQUE INDEX proc_agreements_number_uq ON proc_agreements (company_id, number);

CREATE TABLE proc_agreement_lines (
  id            uuid PRIMARY KEY,
  agreement_id  uuid NOT NULL REFERENCES proc_agreements(id) ON DELETE CASCADE,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  line_no       integer NOT NULL,
  product_id    uuid NOT NULL REFERENCES md_products(id),
  unit_price    numeric(24,6) NOT NULL CHECK (unit_price >= 0),
  max_qty       numeric(24,6) CHECK (max_qty IS NULL OR max_qty > 0),
  released_qty  numeric(24,6) NOT NULL DEFAULT 0 CHECK (released_qty >= 0),
  UNIQUE (agreement_id, product_id)
);

CREATE TABLE proc_rfqs (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  number         text NOT NULL,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'awarded', 'closed', 'cancelled')),
  title          text NOT NULL,
  requisition_id uuid REFERENCES proc_requisitions(id),
  rfq_date       date NOT NULL,
  due_date       date,
  currency       text NOT NULL,
  notes          text,
  version        integer NOT NULL DEFAULT 1,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX proc_rfqs_number_uq ON proc_rfqs (company_id, number);

CREATE TABLE proc_rfq_lines (
  id                  uuid PRIMARY KEY,
  rfq_id              uuid NOT NULL REFERENCES proc_rfqs(id) ON DELETE CASCADE,
  company_id          uuid NOT NULL REFERENCES org_companies(id),
  line_no             integer NOT NULL,
  product_id          uuid REFERENCES md_products(id),
  description         text NOT NULL,
  qty                 numeric(24,6) NOT NULL CHECK (qty > 0),
  uom_id              uuid REFERENCES md_uoms(id),
  needed_by           date,
  requisition_line_id uuid REFERENCES proc_requisition_lines(id),
  UNIQUE (rfq_id, line_no)
);

CREATE TABLE proc_rfq_vendors (
  rfq_id     uuid NOT NULL REFERENCES proc_rfqs(id) ON DELETE CASCADE,
  vendor_id  uuid NOT NULL REFERENCES md_parties(id),
  PRIMARY KEY (rfq_id, vendor_id)
);

CREATE TABLE proc_quotes (
  id            uuid PRIMARY KEY,
  rfq_id        uuid NOT NULL REFERENCES proc_rfqs(id) ON DELETE CASCADE,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  vendor_id     uuid NOT NULL REFERENCES md_parties(id),
  status        text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'awarded', 'rejected')),
  quote_date    date NOT NULL,
  valid_until   date,
  lead_time_days integer CHECK (lead_time_days IS NULL OR lead_time_days >= 0),
  payment_terms_id uuid REFERENCES md_payment_terms(id),
  notes         text,
  total         numeric(24,2) NOT NULL DEFAULT 0,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rfq_id, vendor_id)
);

CREATE TABLE proc_quote_lines (
  id          uuid PRIMARY KEY,
  quote_id    uuid NOT NULL REFERENCES proc_quotes(id) ON DELETE CASCADE,
  rfq_line_id uuid NOT NULL REFERENCES proc_rfq_lines(id) ON DELETE CASCADE,
  unit_price  numeric(24,6) NOT NULL CHECK (unit_price >= 0),
  amount      numeric(24,2) NOT NULL,
  lead_time_days integer CHECK (lead_time_days IS NULL OR lead_time_days >= 0),
  UNIQUE (quote_id, rfq_line_id)
);

CREATE TABLE proc_purchase_orders (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  number         text NOT NULL,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'rejected', 'partially_received', 'received', 'closed', 'cancelled')),
  vendor_id      uuid NOT NULL REFERENCES md_parties(id),
  order_date     date NOT NULL,
  expected_date  date,
  currency       text NOT NULL,
  warehouse_id   uuid REFERENCES inv_warehouses(id),
  payment_terms_id uuid REFERENCES md_payment_terms(id),
  agreement_id   uuid REFERENCES proc_agreements(id),
  rfq_id         uuid REFERENCES proc_rfqs(id),
  notes          text,
  total          numeric(24,2) NOT NULL DEFAULT 0,
  approval_id    uuid,
  approved_at    timestamptz,
  version        integer NOT NULL DEFAULT 1,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX proc_po_number_uq ON proc_purchase_orders (company_id, number);
CREATE INDEX proc_po_status_idx ON proc_purchase_orders (company_id, status, order_date DESC);

CREATE TABLE proc_po_lines (
  id                  uuid PRIMARY KEY,
  po_id               uuid NOT NULL REFERENCES proc_purchase_orders(id) ON DELETE CASCADE,
  company_id          uuid NOT NULL REFERENCES org_companies(id),
  line_no             integer NOT NULL,
  product_id          uuid REFERENCES md_products(id),
  description         text NOT NULL,
  qty                 numeric(24,6) NOT NULL CHECK (qty > 0),
  uom_id              uuid REFERENCES md_uoms(id),
  unit_price          numeric(24,6) NOT NULL CHECK (unit_price >= 0),
  amount              numeric(24,2) NOT NULL,
  received_qty        numeric(24,6) NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  invoiced_qty        numeric(24,6) NOT NULL DEFAULT 0 CHECK (invoiced_qty >= 0),
  warehouse_id        uuid REFERENCES inv_warehouses(id),
  account_id          uuid REFERENCES gl_accounts(id),
  needed_by           date,
  requisition_line_id uuid REFERENCES proc_requisition_lines(id),
  rfq_line_id         uuid REFERENCES proc_rfq_lines(id),
  UNIQUE (po_id, line_no)
);

-- down
DROP TABLE proc_po_lines;
DROP TABLE proc_purchase_orders;
DROP TABLE proc_quote_lines;
DROP TABLE proc_quotes;
DROP TABLE proc_rfq_vendors;
DROP TABLE proc_rfq_lines;
DROP TABLE proc_rfqs;
DROP TABLE proc_agreement_lines;
DROP TABLE proc_agreements;
