-- Goods receipts against purchase orders, and returns to vendor.
CREATE TABLE proc_receipts (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  number        text NOT NULL,
  po_id         uuid NOT NULL REFERENCES proc_purchase_orders(id),
  vendor_id     uuid NOT NULL REFERENCES md_parties(id),
  receipt_date  date NOT NULL,
  reference     text,
  notes         text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX proc_receipts_number_uq ON proc_receipts (company_id, number);
CREATE INDEX proc_receipts_po_idx ON proc_receipts (po_id);

CREATE TABLE proc_receipt_lines (
  id            uuid PRIMARY KEY,
  receipt_id    uuid NOT NULL REFERENCES proc_receipts(id),
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  line_no       integer NOT NULL,
  po_line_id    uuid NOT NULL REFERENCES proc_po_lines(id),
  product_id    uuid REFERENCES md_products(id),
  description   text NOT NULL,
  qty           numeric(24,6) NOT NULL CHECK (qty > 0),
  uom_id        uuid REFERENCES md_uoms(id),
  unit_cost     numeric(24,6) NOT NULL,
  location_id   uuid REFERENCES inv_locations(id),
  lot_id        uuid REFERENCES inv_lots(id),
  serials       text[],
  move_id       uuid REFERENCES inv_stock_moves(id),
  returned_qty  numeric(24,6) NOT NULL DEFAULT 0 CHECK (returned_qty >= 0 AND returned_qty <= qty),
  UNIQUE (receipt_id, line_no)
);

CREATE TABLE proc_returns (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  number        text NOT NULL,
  receipt_id    uuid NOT NULL REFERENCES proc_receipts(id),
  po_id         uuid NOT NULL REFERENCES proc_purchase_orders(id),
  vendor_id     uuid NOT NULL REFERENCES md_parties(id),
  return_date   date NOT NULL,
  reason        text NOT NULL,
  notes         text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX proc_returns_number_uq ON proc_returns (company_id, number);

CREATE TABLE proc_return_lines (
  id               uuid PRIMARY KEY,
  return_id        uuid NOT NULL REFERENCES proc_returns(id),
  company_id       uuid NOT NULL REFERENCES org_companies(id),
  line_no          integer NOT NULL,
  receipt_line_id  uuid NOT NULL REFERENCES proc_receipt_lines(id),
  po_line_id       uuid NOT NULL REFERENCES proc_po_lines(id),
  qty              numeric(24,6) NOT NULL CHECK (qty > 0),
  location_id      uuid REFERENCES inv_locations(id),
  move_id          uuid REFERENCES inv_stock_moves(id),
  UNIQUE (return_id, line_no)
);

-- down
DROP TABLE proc_return_lines;
DROP TABLE proc_returns;
DROP TABLE proc_receipt_lines;
DROP TABLE proc_receipts;
