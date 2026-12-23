-- Production orders: material issue, scrap, by-products, output and operation progress (T10.2).
CREATE TABLE mfg_settings (
  company_id     uuid PRIMARY KEY REFERENCES org_companies(id),
  wip_account_id uuid REFERENCES gl_accounts(id),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- By-products / co-products a BOM yields per base quantity (same release rules as the BOM lines).
CREATE TABLE mfg_bom_outputs (
  id          uuid PRIMARY KEY,
  bom_id      uuid NOT NULL REFERENCES mfg_boms(id),
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  product_id  uuid NOT NULL REFERENCES md_products(id),
  quantity    numeric(20,6) NOT NULL CHECK (quantity > 0),
  UNIQUE (bom_id, product_id)
);
CREATE OR REPLACE FUNCTION mfg_children_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_status text; parent uuid;
BEGIN
  IF TG_TABLE_NAME IN ('mfg_bom_lines', 'mfg_bom_outputs') THEN
    parent := COALESCE(NEW.bom_id, OLD.bom_id); SELECT status INTO parent_status FROM mfg_boms WHERE id = parent;
  ELSE
    parent := COALESCE(NEW.routing_id, OLD.routing_id); SELECT status INTO parent_status FROM mfg_routings WHERE id = parent;
  END IF;
  IF parent_status IS NOT NULL AND parent_status <> 'draft' THEN RAISE EXCEPTION 'A released BOM or routing cannot change; create a new version'; END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER mfg_bom_outputs_guard BEFORE INSERT OR UPDATE OR DELETE ON mfg_bom_outputs FOR EACH ROW EXECUTE FUNCTION mfg_children_guard();

CREATE TABLE mfg_orders (
  id                  uuid PRIMARY KEY,
  company_id          uuid NOT NULL REFERENCES org_companies(id),
  number              text NOT NULL,
  product_id          uuid NOT NULL REFERENCES md_products(id),
  bom_id              uuid REFERENCES mfg_boms(id),
  routing_id          uuid REFERENCES mfg_routings(id),
  quantity            numeric(20,6) NOT NULL CHECK (quantity > 0),
  qty_good            numeric(20,6) NOT NULL DEFAULT 0,
  qty_scrap           numeric(20,6) NOT NULL DEFAULT 0,
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'released', 'in_progress', 'completed', 'cancelled')),
  planned_start       date,
  planned_end         date,
  source_location_id  uuid NOT NULL REFERENCES inv_locations(id),
  output_location_id  uuid NOT NULL REFERENCES inv_locations(id),
  material_value      numeric(24,2) NOT NULL DEFAULT 0,
  received_value      numeric(24,2) NOT NULL DEFAULT 0,
  released_at         timestamptz,
  completed_at        timestamptz,
  notes               text,
  version             integer NOT NULL DEFAULT 1,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);
CREATE INDEX mfg_orders_status_idx ON mfg_orders (company_id, status);

CREATE TABLE mfg_order_materials (
  id            uuid PRIMARY KEY,
  order_id      uuid NOT NULL REFERENCES mfg_orders(id),
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  component_id  uuid NOT NULL REFERENCES md_products(id),
  qty_required  numeric(20,6) NOT NULL CHECK (qty_required > 0),
  qty_issued    numeric(20,6) NOT NULL DEFAULT 0,
  qty_scrapped  numeric(20,6) NOT NULL DEFAULT 0,
  UNIQUE (order_id, component_id)
);
CREATE TABLE mfg_order_ops (
  id             uuid PRIMARY KEY,
  order_id       uuid NOT NULL REFERENCES mfg_orders(id),
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  seq            integer NOT NULL,
  name           text NOT NULL,
  work_center_id uuid NOT NULL REFERENCES mfg_work_centers(id),
  setup_minutes  numeric(12,2) NOT NULL DEFAULT 0,
  run_minutes    numeric(12,4) NOT NULL DEFAULT 0,
  qty_good       numeric(20,6) NOT NULL DEFAULT 0,
  qty_scrap      numeric(20,6) NOT NULL DEFAULT 0,
  actual_minutes numeric(12,2) NOT NULL DEFAULT 0,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
  UNIQUE (order_id, seq)
);
CREATE TABLE mfg_order_outputs (
  id          uuid PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES mfg_orders(id),
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  product_id  uuid NOT NULL REFERENCES md_products(id),
  qty_planned numeric(20,6) NOT NULL,
  qty_received numeric(20,6) NOT NULL DEFAULT 0,
  UNIQUE (order_id, product_id)
);

-- Append-only history of everything that happened to an order.
CREATE TABLE mfg_order_events (
  id          uuid PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES mfg_orders(id),
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  kind        text NOT NULL CHECK (kind IN ('release', 'issue', 'scrap', 'output', 'byproduct', 'progress', 'complete', 'cancel')),
  event_date  date NOT NULL,
  product_id  uuid REFERENCES md_products(id),
  qty         numeric(20,6),
  value       numeric(24,2),
  memo        text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mfg_order_events_idx ON mfg_order_events (order_id, created_at);
CREATE FUNCTION mfg_order_events_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'mfg_order_events is append-only'; END $$;
CREATE TRIGGER mfg_order_events_no_change BEFORE UPDATE OR DELETE ON mfg_order_events FOR EACH ROW EXECUTE FUNCTION mfg_order_events_guard();

-- down
DROP TABLE mfg_order_events; DROP FUNCTION mfg_order_events_guard(); DROP TABLE mfg_order_outputs; DROP TABLE mfg_order_ops; DROP TABLE mfg_order_materials; DROP TABLE mfg_orders;
DROP TABLE mfg_bom_outputs; DROP TABLE mfg_settings;
