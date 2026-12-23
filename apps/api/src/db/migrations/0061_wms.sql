-- Warehouse management: putaway rules, pick waves, pick tasks, packing and an append-only log of warehouse moves (T11.1).
CREATE TABLE wms_settings (
  warehouse_id        uuid PRIMARY KEY REFERENCES inv_warehouses(id),
  company_id          uuid NOT NULL REFERENCES org_companies(id),
  staging_location_id uuid NOT NULL REFERENCES inv_locations(id), -- picked stock waits here until it ships
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE wms_putaway_rules (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  warehouse_id uuid NOT NULL REFERENCES inv_warehouses(id),
  product_id   uuid REFERENCES md_products(id), -- null = any product
  location_id  uuid NOT NULL REFERENCES inv_locations(id),
  priority     integer NOT NULL DEFAULT 100,
  max_qty      numeric(24,6) CHECK (max_qty IS NULL OR max_qty > 0),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wms_putaway_idx ON wms_putaway_rules (company_id, warehouse_id, priority);

CREATE TABLE wms_waves (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  number       text NOT NULL,
  warehouse_id uuid NOT NULL REFERENCES inv_warehouses(id),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'picking', 'picked', 'packed', 'cancelled')),
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);
CREATE TABLE wms_wave_orders (
  wave_id  uuid NOT NULL REFERENCES wms_waves(id),
  order_id uuid NOT NULL REFERENCES sales_orders(id),
  PRIMARY KEY (wave_id, order_id)
);
-- an order line can be in only one active wave at a time (see service); tasks are the picker's work list
CREATE TABLE wms_pick_tasks (
  id               uuid PRIMARY KEY,
  wave_id          uuid NOT NULL REFERENCES wms_waves(id),
  company_id       uuid NOT NULL REFERENCES org_companies(id),
  order_id         uuid NOT NULL REFERENCES sales_orders(id),
  order_line_id    uuid NOT NULL REFERENCES sales_order_lines(id),
  product_id       uuid NOT NULL REFERENCES md_products(id),
  from_location_id uuid NOT NULL REFERENCES inv_locations(id),
  to_location_id   uuid NOT NULL REFERENCES inv_locations(id),
  qty              numeric(24,6) NOT NULL CHECK (qty > 0),
  qty_picked       numeric(24,6) NOT NULL DEFAULT 0 CHECK (qty_picked >= 0),
  qty_packed       numeric(24,6) NOT NULL DEFAULT 0 CHECK (qty_packed >= 0 AND qty_packed <= qty_picked),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'short', 'cancelled')),
  seq              integer NOT NULL
);
CREATE INDEX wms_tasks_wave_idx ON wms_pick_tasks (wave_id, seq);
CREATE TABLE wms_packages (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  number     text NOT NULL,
  wave_id    uuid NOT NULL REFERENCES wms_waves(id),
  order_id   uuid NOT NULL REFERENCES sales_orders(id),
  weight_kg  numeric(12,3) CHECK (weight_kg IS NULL OR weight_kg > 0),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);
CREATE TABLE wms_package_lines (
  id         uuid PRIMARY KEY,
  package_id uuid NOT NULL REFERENCES wms_packages(id),
  task_id    uuid NOT NULL REFERENCES wms_pick_tasks(id),
  product_id uuid NOT NULL REFERENCES md_products(id),
  qty        numeric(24,6) NOT NULL CHECK (qty > 0)
);
CREATE TABLE wms_moves (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  kind        text NOT NULL CHECK (kind IN ('pick', 'putaway')),
  product_id  uuid NOT NULL REFERENCES md_products(id),
  from_location_id uuid NOT NULL REFERENCES inv_locations(id),
  to_location_id   uuid NOT NULL REFERENCES inv_locations(id),
  qty         numeric(24,6) NOT NULL CHECK (qty > 0),
  ref_id      uuid,
  scanned     boolean NOT NULL DEFAULT false,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION wms_moves_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'wms_moves is append-only'; END $$;
CREATE TRIGGER wms_moves_no_change BEFORE UPDATE OR DELETE ON wms_moves FOR EACH ROW EXECUTE FUNCTION wms_moves_guard();

-- down
DROP TABLE wms_moves; DROP FUNCTION wms_moves_guard(); DROP TABLE wms_package_lines; DROP TABLE wms_packages; DROP TABLE wms_pick_tasks; DROP TABLE wms_wave_orders; DROP TABLE wms_waves; DROP TABLE wms_putaway_rules; DROP TABLE wms_settings;
