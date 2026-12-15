-- Inventory: warehouses, locations, movement types, append-only stock ledger, stock levels and transfers.
CREATE TABLE inv_warehouses (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  code           text NOT NULL,
  name           text NOT NULL,
  address        jsonb NOT NULL DEFAULT '{}',
  allow_negative boolean NOT NULL DEFAULT false,
  is_transit     boolean NOT NULL DEFAULT false,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX inv_warehouses_code_uq ON inv_warehouses (company_id, lower(code)) WHERE deleted_at IS NULL;

CREATE TABLE inv_locations (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  warehouse_id uuid NOT NULL REFERENCES inv_warehouses(id),
  parent_id    uuid REFERENCES inv_locations(id),
  code         text NOT NULL,
  name         text NOT NULL,
  kind         text NOT NULL DEFAULT 'bin' CHECK (kind IN ('zone', 'aisle', 'rack', 'bin', 'receiving', 'shipping', 'quarantine', 'transit')),
  is_storable  boolean NOT NULL DEFAULT true,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version      integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz
);
CREATE UNIQUE INDEX inv_locations_code_uq ON inv_locations (warehouse_id, lower(code)) WHERE deleted_at IS NULL;
CREATE INDEX inv_locations_wh_idx ON inv_locations (company_id, warehouse_id);

CREATE TABLE inv_movement_types (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  code       text NOT NULL,
  name       text NOT NULL,
  direction  text NOT NULL CHECK (direction IN ('in', 'out', 'transfer', 'adjust')),
  is_system  boolean NOT NULL DEFAULT false,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

-- Append-only ledger: one row per product/location effect; qty is signed and expressed in the product's base unit.
CREATE TABLE inv_stock_moves (
  id               uuid PRIMARY KEY,
  company_id       uuid NOT NULL REFERENCES org_companies(id),
  move_no          bigint GENERATED ALWAYS AS IDENTITY,
  movement_type_id uuid NOT NULL REFERENCES inv_movement_types(id),
  product_id       uuid NOT NULL REFERENCES md_products(id),
  variant_id       uuid REFERENCES md_product_variants(id),
  location_id      uuid NOT NULL REFERENCES inv_locations(id),
  qty              numeric(24,6) NOT NULL CHECK (qty <> 0),
  move_date        date NOT NULL,
  source_type      text,
  source_id        uuid,
  memo             text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inv_moves_product_idx ON inv_stock_moves (company_id, product_id, move_date);
CREATE INDEX inv_moves_loc_idx ON inv_stock_moves (company_id, location_id);
CREATE INDEX inv_moves_source_idx ON inv_stock_moves (company_id, source_type, source_id);

CREATE FUNCTION inv_moves_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'inv_stock_moves is append-only'; END $$;
CREATE TRIGGER inv_moves_no_change BEFORE UPDATE OR DELETE ON inv_stock_moves FOR EACH ROW EXECUTE FUNCTION inv_moves_guard();
CREATE TRIGGER inv_moves_no_truncate BEFORE TRUNCATE ON inv_stock_moves FOR EACH STATEMENT EXECUTE FUNCTION inv_moves_guard();

CREATE TABLE inv_stock_levels (
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  product_id  uuid NOT NULL REFERENCES md_products(id),
  variant_id  uuid REFERENCES md_product_variants(id),
  location_id uuid NOT NULL REFERENCES inv_locations(id),
  qty         numeric(24,6) NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX inv_levels_uq ON inv_stock_levels (company_id, product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), location_id);
CREATE INDEX inv_levels_loc_idx ON inv_stock_levels (company_id, location_id);

CREATE TABLE inv_transfers (
  id                 uuid PRIMARY KEY,
  company_id         uuid NOT NULL REFERENCES org_companies(id),
  number             text,
  from_warehouse_id  uuid NOT NULL REFERENCES inv_warehouses(id),
  to_warehouse_id    uuid NOT NULL REFERENCES inv_warehouses(id),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_transit', 'received', 'cancelled')),
  memo               text,
  shipped_at         timestamptz,
  received_at        timestamptz,
  created_by         uuid,
  version            integer NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (from_warehouse_id <> to_warehouse_id)
);
CREATE UNIQUE INDEX inv_transfers_number_uq ON inv_transfers (company_id, number) WHERE number IS NOT NULL;

CREATE TABLE inv_transfer_lines (
  id               uuid PRIMARY KEY,
  transfer_id      uuid NOT NULL REFERENCES inv_transfers(id) ON DELETE CASCADE,
  company_id       uuid NOT NULL REFERENCES org_companies(id),
  line_no          integer NOT NULL,
  product_id       uuid NOT NULL REFERENCES md_products(id),
  variant_id       uuid REFERENCES md_product_variants(id),
  qty              numeric(24,6) NOT NULL CHECK (qty > 0),
  from_location_id uuid NOT NULL REFERENCES inv_locations(id),
  to_location_id   uuid NOT NULL REFERENCES inv_locations(id),
  received_qty     numeric(24,6) NOT NULL DEFAULT 0
);
CREATE INDEX inv_transfer_lines_idx ON inv_transfer_lines (transfer_id);
-- down
DROP TABLE inv_transfer_lines;
DROP TABLE inv_transfers;
DROP TABLE inv_stock_levels;
DROP TABLE inv_stock_moves;
DROP FUNCTION inv_moves_guard();
DROP TABLE inv_movement_types;
DROP TABLE inv_locations;
DROP TABLE inv_warehouses;
