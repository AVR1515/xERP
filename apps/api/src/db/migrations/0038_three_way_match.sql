-- Three-way match (purchase order – receipt – supplier invoice): tolerances and per-invoice-line match results.
CREATE TABLE proc_match_settings (
  company_id          uuid PRIMARY KEY REFERENCES org_companies(id),
  qty_tolerance_pct   numeric(7,4) NOT NULL DEFAULT 0 CHECK (qty_tolerance_pct >= 0 AND qty_tolerance_pct <= 100),
  price_tolerance_pct numeric(7,4) NOT NULL DEFAULT 0 CHECK (price_tolerance_pct >= 0 AND price_tolerance_pct <= 100),
  amount_tolerance    numeric(24,2) NOT NULL DEFAULT 0 CHECK (amount_tolerance >= 0),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE proc_matches (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  document_id     uuid NOT NULL REFERENCES ap_documents(id),
  line_no         integer NOT NULL,
  po_line_id      uuid NOT NULL REFERENCES proc_po_lines(id),
  qty             numeric(24,6) NOT NULL CHECK (qty > 0),
  unit_price      numeric(24,6) NOT NULL,
  po_price        numeric(24,6) NOT NULL,
  line_total      numeric(24,2) NOT NULL,          -- invoice line amount plus tax, as debited
  variance_amount numeric(24,2) NOT NULL DEFAULT 0, -- line_total minus quantity × order price
  is_stock        boolean NOT NULL DEFAULT false,   -- goods line: debited to the clearing account
  status          text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'exception', 'overridden')),
  exceptions      jsonb NOT NULL DEFAULT '[]',
  override_by     uuid,
  override_reason text,
  override_at     timestamptz,
  variance_posted boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, line_no)
);
CREATE INDEX proc_matches_po_line_idx ON proc_matches (po_line_id);
CREATE INDEX proc_matches_status_idx ON proc_matches (company_id, status);

-- down
DROP TABLE proc_matches;
DROP TABLE proc_match_settings;
