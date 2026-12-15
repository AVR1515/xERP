CREATE TABLE gl_books (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  code       text NOT NULL,
  name       text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('gaap', 'ifrs', 'fiscal', 'management', 'other')),
  currency   char(3) NOT NULL DEFAULT 'USD',
  is_primary boolean NOT NULL DEFAULT false,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX gl_books_code_uq ON gl_books (company_id, lower(code));
CREATE UNIQUE INDEX gl_books_primary_uq ON gl_books (company_id) WHERE is_primary;

CREATE TABLE gl_accounts (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  code           text NOT NULL,
  name           text NOT NULL,
  parent_id      uuid REFERENCES gl_accounts(id),
  type           text NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  normal_balance text NOT NULL CHECK (normal_balance IN ('debit', 'credit')),
  is_postable    boolean NOT NULL DEFAULT true,
  is_control     boolean NOT NULL DEFAULT false,   -- subledger control account: no manual postings (enforced in T3.3)
  description    text,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX gl_accounts_code_uq ON gl_accounts (company_id, lower(code)) WHERE deleted_at IS NULL;
CREATE INDEX gl_accounts_parent_idx ON gl_accounts (parent_id);

CREATE TABLE gl_dimensions (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  code       text NOT NULL,
  name       text NOT NULL,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX gl_dimensions_code_uq ON gl_dimensions (company_id, lower(code));

CREATE TABLE gl_dimension_values (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  dimension_id uuid NOT NULL REFERENCES gl_dimensions(id),
  code         text NOT NULL,
  name         text NOT NULL,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX gl_dimension_values_uq ON gl_dimension_values (dimension_id, lower(code));

-- Which dimensions an account demands or forbids on postings.
CREATE TABLE gl_account_dimensions (
  account_id   uuid NOT NULL REFERENCES gl_accounts(id),
  dimension_id uuid NOT NULL REFERENCES gl_dimensions(id),
  requirement  text NOT NULL CHECK (requirement IN ('required', 'forbidden')),
  PRIMARY KEY (account_id, dimension_id)
);

CREATE TABLE gl_cost_centers (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  code       text NOT NULL,
  name       text NOT NULL,
  parent_id  uuid REFERENCES gl_cost_centers(id),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX gl_cost_centers_code_uq ON gl_cost_centers (company_id, lower(code)) WHERE deleted_at IS NULL;

CREATE TABLE gl_funds (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  code        text NOT NULL,
  name        text NOT NULL,
  restriction text NOT NULL DEFAULT 'unrestricted' CHECK (restriction IN ('unrestricted', 'temporarily_restricted', 'permanently_restricted')),
  purpose     text,
  valid_from  date,
  valid_to    date,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from)
);
CREATE UNIQUE INDEX gl_funds_code_uq ON gl_funds (company_id, lower(code));
-- down
DROP TABLE gl_funds; DROP TABLE gl_cost_centers; DROP TABLE gl_account_dimensions; DROP TABLE gl_dimension_values; DROP TABLE gl_dimensions; DROP TABLE gl_accounts; DROP TABLE gl_books;
