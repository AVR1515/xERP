-- Stock reservations (availability promising) and physical / cycle counts.
CREATE TABLE inv_reservations (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  product_id    uuid NOT NULL REFERENCES md_products(id),
  warehouse_id  uuid NOT NULL REFERENCES inv_warehouses(id),
  lot_id        uuid REFERENCES inv_lots(id),
  qty           numeric(24,6) NOT NULL CHECK (qty > 0),
  fulfilled_qty numeric(24,6) NOT NULL DEFAULT 0 CHECK (fulfilled_qty >= 0 AND fulfilled_qty <= qty),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'fulfilled', 'released', 'expired')),
  source_type   text,
  source_id     uuid,
  reference     text,
  expires_on    date,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inv_reservations_active_idx ON inv_reservations (company_id, product_id, warehouse_id) WHERE status = 'active';
CREATE INDEX inv_reservations_source_idx ON inv_reservations (company_id, source_type, source_id);

CREATE TABLE inv_counts (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  number       text,
  kind         text NOT NULL CHECK (kind IN ('full', 'cycle')),
  warehouse_id uuid NOT NULL REFERENCES inv_warehouses(id),
  location_id  uuid REFERENCES inv_locations(id),
  status       text NOT NULL DEFAULT 'counting' CHECK (status IN ('counting', 'posted', 'cancelled')),
  blind        boolean NOT NULL DEFAULT false,
  count_date   date NOT NULL,
  memo         text,
  created_by   uuid,
  posted_by    uuid,
  posted_at    timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX inv_counts_number_uq ON inv_counts (company_id, number) WHERE number IS NOT NULL;

CREATE TABLE inv_count_lines (
  id                 uuid PRIMARY KEY,
  count_id           uuid NOT NULL REFERENCES inv_counts(id),
  company_id         uuid NOT NULL REFERENCES org_companies(id),
  product_id         uuid NOT NULL REFERENCES md_products(id),
  variant_id         uuid REFERENCES md_product_variants(id),
  lot_id             uuid REFERENCES inv_lots(id),
  location_id        uuid NOT NULL REFERENCES inv_locations(id),
  system_qty         numeric(24,6) NOT NULL,
  counted_qty        numeric(24,6) CHECK (counted_qty IS NULL OR counted_qty >= 0),
  counted_by         uuid,
  counted_at         timestamptz,
  adjustment_move_id uuid REFERENCES inv_stock_moves(id)
);
CREATE INDEX inv_count_lines_idx ON inv_count_lines (count_id);
CREATE UNIQUE INDEX inv_count_lines_key_uq ON inv_count_lines (count_id, product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(lot_id, '00000000-0000-0000-0000-000000000000'::uuid), location_id);
-- down
DROP TABLE inv_count_lines;
DROP TABLE inv_counts;
DROP TABLE inv_reservations;
