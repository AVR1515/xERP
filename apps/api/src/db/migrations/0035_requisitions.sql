-- Purchase requisitions (internal requests to buy) with approval.
CREATE TABLE proc_requisitions (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  number         text NOT NULL,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'rejected', 'cancelled', 'ordered')),
  requester_id   uuid NOT NULL,
  department_id  uuid REFERENCES org_departments(id),
  request_date   date NOT NULL,
  required_date  date,
  currency       text NOT NULL,
  justification  text,
  total          numeric(24,2) NOT NULL DEFAULT 0,
  approval_id    uuid,
  approved_at    timestamptz,
  version        integer NOT NULL DEFAULT 1,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX proc_requisitions_number_uq ON proc_requisitions (company_id, number);
CREATE INDEX proc_requisitions_status_idx ON proc_requisitions (company_id, status, request_date DESC);

CREATE TABLE proc_requisition_lines (
  id               uuid PRIMARY KEY,
  requisition_id   uuid NOT NULL REFERENCES proc_requisitions(id) ON DELETE CASCADE,
  company_id       uuid NOT NULL REFERENCES org_companies(id),
  line_no          integer NOT NULL,
  product_id       uuid REFERENCES md_products(id),
  description      text NOT NULL,
  qty              numeric(24,6) NOT NULL CHECK (qty > 0),
  uom_id           uuid REFERENCES md_uoms(id),
  est_unit_price   numeric(24,6) NOT NULL DEFAULT 0 CHECK (est_unit_price >= 0),
  est_amount       numeric(24,2) NOT NULL DEFAULT 0,
  suggested_vendor_id uuid REFERENCES md_parties(id),
  warehouse_id     uuid REFERENCES inv_warehouses(id),
  account_id       uuid REFERENCES gl_accounts(id),
  needed_by        date,
  ordered_qty      numeric(24,6) NOT NULL DEFAULT 0 CHECK (ordered_qty >= 0),
  UNIQUE (requisition_id, line_no)
);

-- down
DROP TABLE proc_requisition_lines;
DROP TABLE proc_requisitions;
