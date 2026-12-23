-- Foreign trade: tariff schedule, import files with incoterm, customs documents, duties and landed cost (T11.3).
CREATE TABLE trade_tariffs (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id),
  hts_code text NOT NULL, description text NOT NULL, origin_country text, -- null = any origin (ISO 3166 alpha-2)
  duty_rate numeric(9,6) NOT NULL CHECK (duty_rate >= 0 AND duty_rate <= 5), -- fraction of customs value
  valid_from date NOT NULL, valid_to date, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX trade_tariffs_hts_ix ON trade_tariffs (company_id, hts_code);
CREATE TABLE trade_imports (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL,
  supplier_id uuid REFERENCES md_parties(id), po_id uuid REFERENCES proc_purchase_orders(id),
  incoterm text NOT NULL, mode text NOT NULL DEFAULT 'sea' CHECK (mode IN ('sea', 'air', 'road', 'rail')),
  currency text NOT NULL DEFAULT 'USD', fx_rate numeric(18,8) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  origin_country text NOT NULL, port text, expected_arrival date, entry_no text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'filed', 'cleared', 'landed', 'cancelled')),
  landed_cost_id uuid REFERENCES inv_landed_costs(id), created_by uuid, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);
CREATE TABLE trade_import_lines (
  id uuid PRIMARY KEY, import_id uuid NOT NULL REFERENCES trade_imports(id), product_id uuid NOT NULL REFERENCES md_products(id),
  hts_code text NOT NULL, qty numeric(24,6) NOT NULL CHECK (qty > 0), unit_value numeric(18,6) NOT NULL CHECK (unit_value >= 0), -- in the import currency
  value_base numeric(18,2) NOT NULL DEFAULT 0, duty_rate numeric(9,6), duty numeric(18,2) NOT NULL DEFAULT 0 -- rate and duty are frozen when filed
);
CREATE TABLE trade_import_costs (
  id uuid PRIMARY KEY, import_id uuid NOT NULL REFERENCES trade_imports(id),
  kind text NOT NULL CHECK (kind IN ('origin', 'freight', 'insurance', 'destination', 'brokerage', 'other')),
  description text NOT NULL, amount numeric(18,2) NOT NULL CHECK (amount > 0), -- company currency
  borne_by text NOT NULL CHECK (borne_by IN ('buyer', 'seller'))
);
CREATE TABLE trade_import_docs (
  import_id uuid NOT NULL REFERENCES trade_imports(id), doc_type text NOT NULL, reference text, received boolean NOT NULL DEFAULT false,
  PRIMARY KEY (import_id, doc_type)
);

-- down
DROP TABLE trade_import_docs; DROP TABLE trade_import_costs; DROP TABLE trade_import_lines; DROP TABLE trade_imports; DROP TABLE trade_tariffs;
