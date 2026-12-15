-- Lot / serial tracking, expiry dates and traceability.
CREATE TABLE inv_product_tracking (
  product_id      uuid PRIMARY KEY REFERENCES md_products(id),
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  tracking        text NOT NULL DEFAULT 'none' CHECK (tracking IN ('none', 'lot', 'serial')),
  requires_expiry boolean NOT NULL DEFAULT false,
  shelf_life_days integer CHECK (shelf_life_days IS NULL OR shelf_life_days > 0),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE inv_lots (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  product_id  uuid NOT NULL REFERENCES md_products(id),
  lot_no      text NOT NULL,
  mfg_date    date,
  expiry_date date,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'quarantine')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX inv_lots_no_uq ON inv_lots (company_id, product_id, lower(lot_no));
CREATE INDEX inv_lots_expiry_idx ON inv_lots (company_id, expiry_date);

CREATE TABLE inv_serials (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  product_id  uuid NOT NULL REFERENCES md_products(id),
  serial_no   text NOT NULL,
  lot_id      uuid REFERENCES inv_lots(id),
  status      text NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock', 'out')),
  location_id uuid REFERENCES inv_locations(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX inv_serials_no_uq ON inv_serials (company_id, product_id, lower(serial_no));

ALTER TABLE inv_stock_moves ADD COLUMN lot_id uuid REFERENCES inv_lots(id);
CREATE INDEX inv_moves_lot_idx ON inv_stock_moves (lot_id) WHERE lot_id IS NOT NULL;
ALTER TABLE inv_stock_levels ADD COLUMN lot_id uuid REFERENCES inv_lots(id);
DROP INDEX inv_levels_uq;
CREATE UNIQUE INDEX inv_levels_uq ON inv_stock_levels (company_id, product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(lot_id, '00000000-0000-0000-0000-000000000000'::uuid), location_id);

CREATE TABLE inv_move_serials (
  move_id   uuid NOT NULL REFERENCES inv_stock_moves(id),
  serial_id uuid NOT NULL REFERENCES inv_serials(id),
  PRIMARY KEY (move_id, serial_id)
);
CREATE INDEX inv_move_serials_serial_idx ON inv_move_serials (serial_id);

ALTER TABLE inv_transfer_lines ADD COLUMN lot_id uuid REFERENCES inv_lots(id), ADD COLUMN serial_ids uuid[] NOT NULL DEFAULT '{}';
-- down
ALTER TABLE inv_transfer_lines DROP COLUMN serial_ids, DROP COLUMN lot_id;
DROP TABLE inv_move_serials;
DROP INDEX inv_levels_uq;
CREATE UNIQUE INDEX inv_levels_uq ON inv_stock_levels (company_id, product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), location_id);
ALTER TABLE inv_stock_levels DROP COLUMN lot_id;
ALTER TABLE inv_stock_moves DROP COLUMN lot_id;
DROP TABLE inv_serials;
DROP TABLE inv_lots;
DROP TABLE inv_product_tracking;
