-- Transportation: carriers, routes, rate cards, shipments with tracking events and freight cost (T11.2).
CREATE TABLE tms_carriers (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id),
  code text NOT NULL, name text NOT NULL,
  mode text NOT NULL DEFAULT 'road' CHECK (mode IN ('road', 'air', 'sea', 'rail', 'courier')),
  tracking_url text, active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, code)
);
CREATE TABLE tms_routes (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id),
  code text NOT NULL, name text NOT NULL, origin text NOT NULL, destination text NOT NULL,
  distance_km numeric(12,2) NOT NULL DEFAULT 0 CHECK (distance_km >= 0), transit_days integer NOT NULL DEFAULT 1 CHECK (transit_days >= 0),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, code)
);
CREATE TABLE tms_rates (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id),
  carrier_id uuid NOT NULL REFERENCES tms_carriers(id), route_id uuid REFERENCES tms_routes(id),
  basis text NOT NULL CHECK (basis IN ('flat', 'per_kg', 'per_km')),
  rate numeric(18,6) NOT NULL CHECK (rate >= 0), min_charge numeric(18,4) NOT NULL DEFAULT 0 CHECK (min_charge >= 0),
  valid_from date NOT NULL, valid_to date, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE TABLE tms_shipments (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL,
  delivery_id uuid REFERENCES sales_deliveries(id), carrier_id uuid NOT NULL REFERENCES tms_carriers(id), route_id uuid REFERENCES tms_routes(id),
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'in_transit', 'delivered', 'exception', 'cancelled')),
  tracking_no text, weight_kg numeric(12,3) NOT NULL DEFAULT 0 CHECK (weight_kg >= 0),
  planned_date date NOT NULL, delivered_date date,
  freight_estimated numeric(18,4), freight_actual numeric(18,4) CHECK (freight_actual IS NULL OR freight_actual >= 0),
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, number)
);
CREATE INDEX tms_shipments_delivery_ix ON tms_shipments (company_id, delivery_id);
CREATE TABLE tms_shipment_events (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, shipment_id uuid NOT NULL REFERENCES tms_shipments(id), company_id uuid NOT NULL REFERENCES org_companies(id),
  status text NOT NULL, location text, note text, occurred_at timestamptz NOT NULL DEFAULT now(), created_by uuid
);
CREATE FUNCTION tms_events_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'tms_shipment_events is append-only'; END $$;
CREATE TRIGGER tms_events_no_change BEFORE UPDATE OR DELETE ON tms_shipment_events FOR EACH ROW EXECUTE FUNCTION tms_events_guard();

-- down
DROP TABLE tms_shipment_events; DROP FUNCTION tms_events_guard(); DROP TABLE tms_shipments; DROP TABLE tms_rates; DROP TABLE tms_routes; DROP TABLE tms_carriers;
