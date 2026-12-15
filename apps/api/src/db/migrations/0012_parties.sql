CREATE TABLE md_parties (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  code         text NOT NULL,
  person_type  text NOT NULL DEFAULT 'company' CHECK (person_type IN ('company', 'individual')),
  legal_name   text NOT NULL,
  trade_name   text,
  is_customer  boolean NOT NULL DEFAULT false,
  is_supplier  boolean NOT NULL DEFAULT false,
  is_employee  boolean NOT NULL DEFAULT false,
  is_other     boolean NOT NULL DEFAULT false,
  tax_id_type  text CHECK (tax_id_type IN ('ein', 'ssn', 'other')),
  tax_id_enc   text,
  tax_id_last4 text,
  tax_id_hash  text,
  country      char(2) NOT NULL DEFAULT 'US',
  email        text,
  phone        text,
  website      text,
  notes        text,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version      integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  CHECK (is_customer OR is_supplier OR is_employee OR is_other)
);
CREATE UNIQUE INDEX md_parties_code_uq ON md_parties (company_id, lower(code)) WHERE deleted_at IS NULL;
CREATE INDEX md_parties_name_idx ON md_parties (company_id, lower(legal_name));
CREATE INDEX md_parties_taxhash_idx ON md_parties (company_id, tax_id_hash) WHERE tax_id_hash IS NOT NULL;

CREATE TABLE md_party_contacts (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  party_id   uuid NOT NULL REFERENCES md_parties(id),
  name       text NOT NULL,
  role       text,
  email      text,
  phone      text,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX md_party_contacts_idx ON md_party_contacts (party_id);

CREATE TABLE md_party_addresses (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  party_id    uuid NOT NULL REFERENCES md_parties(id),
  type        text NOT NULL DEFAULT 'billing' CHECK (type IN ('billing', 'shipping', 'legal', 'other')),
  line1       text NOT NULL,
  line2       text,
  city        text NOT NULL,
  state       text,
  postal_code text,
  country     char(2) NOT NULL DEFAULT 'US',
  is_primary  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE INDEX md_party_addresses_idx ON md_party_addresses (party_id);

CREATE TABLE md_party_bank_accounts (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  party_id       uuid NOT NULL REFERENCES md_parties(id),
  bank_name      text NOT NULL,
  holder_name    text NOT NULL,
  routing_number text,
  account_enc    text NOT NULL,
  account_last4  text NOT NULL,
  currency       char(3) NOT NULL DEFAULT 'USD',
  is_primary     boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE INDEX md_party_bank_idx ON md_party_bank_accounts (party_id);

-- down
DROP TABLE md_party_bank_accounts;
DROP TABLE md_party_addresses;
DROP TABLE md_party_contacts;
DROP TABLE md_parties;
