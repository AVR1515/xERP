-- Manufacturing master data: work centers, multi-level BOMs and routings with versions (T10.1).
CREATE TABLE mfg_work_centers (
  id                  uuid PRIMARY KEY,
  company_id          uuid NOT NULL REFERENCES org_companies(id),
  code                text NOT NULL,
  name                text NOT NULL,
  warehouse_id        uuid REFERENCES inv_warehouses(id),
  capacity_hours_day  numeric(8,2) NOT NULL DEFAULT 8 CHECK (capacity_hours_day > 0 AND capacity_hours_day <= 24),
  efficiency_pct      numeric(6,2) NOT NULL DEFAULT 100 CHECK (efficiency_pct > 0 AND efficiency_pct <= 200),
  labor_rate_hour     numeric(20,4) NOT NULL DEFAULT 0 CHECK (labor_rate_hour >= 0),
  overhead_rate_hour  numeric(20,4) NOT NULL DEFAULT 0 CHECK (overhead_rate_hour >= 0),
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version             integer NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mfg_work_centers_code_uq ON mfg_work_centers (company_id, lower(code));

CREATE TABLE mfg_boms (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  product_id     uuid NOT NULL REFERENCES md_products(id),
  version_no     integer NOT NULL,
  description    text,
  base_quantity  numeric(20,6) NOT NULL DEFAULT 1 CHECK (base_quantity > 0),
  routing_id     uuid,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'obsolete')),
  effective_from date,
  effective_to   date,
  released_by    uuid,
  version        integer NOT NULL DEFAULT 1,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, product_id, version_no)
);
CREATE UNIQUE INDEX mfg_boms_one_active_uq ON mfg_boms (company_id, product_id) WHERE status = 'active';

CREATE TABLE mfg_bom_lines (
  id            uuid PRIMARY KEY,
  bom_id        uuid NOT NULL REFERENCES mfg_boms(id),
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  line_no       integer NOT NULL,
  component_id  uuid NOT NULL REFERENCES md_products(id),
  quantity      numeric(20,6) NOT NULL CHECK (quantity > 0),
  scrap_pct     numeric(6,2) NOT NULL DEFAULT 0 CHECK (scrap_pct >= 0 AND scrap_pct < 100),
  phantom       boolean NOT NULL DEFAULT false,
  note          text,
  UNIQUE (bom_id, line_no)
);

CREATE TABLE mfg_routings (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  product_id  uuid NOT NULL REFERENCES md_products(id),
  version_no  integer NOT NULL,
  description text,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'obsolete')),
  version     integer NOT NULL DEFAULT 1,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, product_id, version_no)
);
CREATE UNIQUE INDEX mfg_routings_one_active_uq ON mfg_routings (company_id, product_id) WHERE status = 'active';
ALTER TABLE mfg_boms ADD CONSTRAINT mfg_boms_routing_fk FOREIGN KEY (routing_id) REFERENCES mfg_routings(id);

CREATE TABLE mfg_routing_ops (
  id              uuid PRIMARY KEY,
  routing_id      uuid NOT NULL REFERENCES mfg_routings(id),
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  seq             integer NOT NULL CHECK (seq > 0),
  name            text NOT NULL,
  work_center_id  uuid NOT NULL REFERENCES mfg_work_centers(id),
  setup_minutes   numeric(12,2) NOT NULL DEFAULT 0 CHECK (setup_minutes >= 0),
  run_minutes     numeric(12,4) NOT NULL DEFAULT 0 CHECK (run_minutes >= 0),
  UNIQUE (routing_id, seq)
);

-- Released (active/obsolete) BOMs and routings are immutable apart from the status transition itself.
CREATE FUNCTION mfg_children_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_status text; parent uuid;
BEGIN
  IF TG_TABLE_NAME = 'mfg_bom_lines' THEN
    parent := COALESCE(NEW.bom_id, OLD.bom_id); SELECT status INTO parent_status FROM mfg_boms WHERE id = parent;
  ELSE
    parent := COALESCE(NEW.routing_id, OLD.routing_id); SELECT status INTO parent_status FROM mfg_routings WHERE id = parent;
  END IF;
  IF parent_status IS NOT NULL AND parent_status <> 'draft' THEN RAISE EXCEPTION 'A released BOM or routing cannot change; create a new version'; END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER mfg_bom_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON mfg_bom_lines FOR EACH ROW EXECUTE FUNCTION mfg_children_guard();
CREATE TRIGGER mfg_routing_ops_guard BEFORE INSERT OR UPDATE OR DELETE ON mfg_routing_ops FOR EACH ROW EXECUTE FUNCTION mfg_children_guard();

-- down
DROP TABLE mfg_routing_ops; ALTER TABLE mfg_boms DROP CONSTRAINT mfg_boms_routing_fk; DROP TABLE mfg_routings; DROP TABLE mfg_bom_lines; DROP TABLE mfg_boms; DROP FUNCTION mfg_children_guard(); DROP TABLE mfg_work_centers;
