CREATE TABLE org_companies (
  id                      uuid PRIMARY KEY,
  code                    text NOT NULL,
  name                    text NOT NULL,
  base_currency           char(3) NOT NULL DEFAULT 'USD',
  country                 char(2) NOT NULL DEFAULT 'US',
  timezone                text NOT NULL DEFAULT 'America/New_York',
  fiscal_year_start_month smallint NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  status                  text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version                 integer NOT NULL DEFAULT 1,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  deleted_at              timestamptz
);
CREATE UNIQUE INDEX org_companies_code_uq ON org_companies (lower(code)) WHERE deleted_at IS NULL;

CREATE TABLE org_legal_entities (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  legal_name text NOT NULL,
  tax_id     text,
  country    char(2) NOT NULL DEFAULT 'US',
  state      text,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version    integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX org_legal_entities_company_idx ON org_legal_entities (company_id);

CREATE TABLE org_branches (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  legal_entity_id uuid REFERENCES org_legal_entities(id),
  code            text NOT NULL,
  name            text NOT NULL,
  address         text,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);
CREATE UNIQUE INDEX org_branches_code_uq ON org_branches (company_id, lower(code)) WHERE deleted_at IS NULL;

CREATE TABLE org_departments (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  parent_id  uuid REFERENCES org_departments(id),
  code       text NOT NULL,
  name       text NOT NULL,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version    integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX org_departments_code_uq ON org_departments (company_id, lower(code)) WHERE deleted_at IS NULL;

-- Role assignments may now be scoped to one company (NULL = every company).
ALTER TABLE iam_user_roles DROP CONSTRAINT iam_user_roles_pkey;
ALTER TABLE iam_user_roles ADD COLUMN company_id uuid REFERENCES org_companies(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX iam_user_roles_uq ON iam_user_roles (user_id, role_id, COALESCE(company_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- down
DROP INDEX iam_user_roles_uq;
DELETE FROM iam_user_roles WHERE company_id IS NOT NULL;
ALTER TABLE iam_user_roles DROP COLUMN company_id;
ALTER TABLE iam_user_roles ADD PRIMARY KEY (user_id, role_id);
DROP TABLE org_departments;
DROP TABLE org_branches;
DROP TABLE org_legal_entities;
DROP TABLE org_companies;
