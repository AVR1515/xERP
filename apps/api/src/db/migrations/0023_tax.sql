CREATE TABLE tax_jurisdictions (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  code       text NOT NULL,                 -- US-FL, US-FL-MIAMI-DADE, US-PR ...
  name       text NOT NULL,
  level      text NOT NULL CHECK (level IN ('country', 'state', 'county', 'city', 'district')),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tax_jurisdictions_code_uq ON tax_jurisdictions (company_id, upper(code));

CREATE TABLE tax_codes (                    -- product/service tax categories
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  code       text NOT NULL,
  name       text NOT NULL,
  taxable    boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tax_codes_code_uq ON tax_codes (company_id, lower(code));

CREATE TABLE tax_rates (
  id                   uuid PRIMARY KEY,
  company_id           uuid NOT NULL REFERENCES org_companies(id),
  jurisdiction_id      uuid NOT NULL REFERENCES tax_jurisdictions(id),
  tax_type             text NOT NULL CHECK (tax_type IN ('sales', 'use', 'ivu')),
  name                 text NOT NULL,
  rate                 numeric(9,6) NOT NULL CHECK (rate >= 0 AND rate <= 1),   -- fraction: 0.0625 = 6.25%
  valid_from           date NOT NULL,
  valid_to             date,
  category_codes       text[],                                                  -- NULL: every taxable category
  liability_account_id uuid REFERENCES gl_accounts(id),
  active               boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX tax_rates_lookup_idx ON tax_rates (company_id, jurisdiction_id, tax_type);

CREATE TABLE tax_exemptions (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  party_id        uuid NOT NULL REFERENCES md_parties(id),
  jurisdiction_id uuid REFERENCES tax_jurisdictions(id),   -- NULL: every jurisdiction
  kind            text NOT NULL CHECK (kind IN ('resale', 'government', 'nonprofit', 'manufacturing', 'other')),
  certificate_no  text NOT NULL,
  valid_from      date NOT NULL,
  valid_to        date,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  notes           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX tax_exemptions_party_idx ON tax_exemptions (company_id, party_id);

CREATE TABLE tax_settings (
  company_id           uuid PRIMARY KEY REFERENCES org_companies(id),
  provider             text NOT NULL DEFAULT 'internal',
  fallback_to_internal boolean NOT NULL DEFAULT true,
  updated_at           timestamptz NOT NULL DEFAULT now()
);
-- down
DROP TABLE tax_settings, tax_exemptions, tax_rates, tax_codes, tax_jurisdictions;
