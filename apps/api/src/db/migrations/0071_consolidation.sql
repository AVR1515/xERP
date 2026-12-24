-- Multi-entity consolidation: groups, members, account mapping, elimination rules and manual adjustments (T13.4).
CREATE TABLE con_groups (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), code text NOT NULL, name text NOT NULL, currency char(3) NOT NULL REFERENCES loc_currencies(code),
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1, UNIQUE (company_id, code)
);
CREATE TABLE con_members (
  group_id uuid NOT NULL REFERENCES con_groups(id), company_id uuid NOT NULL REFERENCES org_companies(id),
  ownership_pct numeric(7,4) NOT NULL DEFAULT 100 CHECK (ownership_pct > 0 AND ownership_pct <= 100), method text NOT NULL DEFAULT 'full' CHECK (method IN ('full', 'proportional')),
  PRIMARY KEY (group_id, company_id)
);
CREATE TABLE con_account_maps (
  id uuid PRIMARY KEY, group_id uuid NOT NULL REFERENCES con_groups(id), company_id uuid NOT NULL REFERENCES org_companies(id), account_id uuid NOT NULL REFERENCES gl_accounts(id), group_code text NOT NULL,
  UNIQUE (group_id, account_id)
);
CREATE TABLE con_elim_rules (
  id uuid PRIMARY KEY, group_id uuid NOT NULL REFERENCES con_groups(id), name text NOT NULL, debit_code text NOT NULL, credit_code text NOT NULL, CHECK (debit_code <> credit_code)
);
CREATE TABLE con_adjustments (
  id uuid PRIMARY KEY, group_id uuid NOT NULL REFERENCES con_groups(id), adj_date date NOT NULL, description text NOT NULL, lines jsonb NOT NULL, created_by uuid, created_at timestamptz NOT NULL DEFAULT now()
);

-- down
DROP TABLE con_adjustments; DROP TABLE con_elim_rules; DROP TABLE con_account_maps; DROP TABLE con_members; DROP TABLE con_groups;
