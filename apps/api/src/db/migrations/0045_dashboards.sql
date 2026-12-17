CREATE TABLE rpt_dashboards (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  name        text NOT NULL,
  description text,
  widgets     jsonb NOT NULL DEFAULT '[]',
  shared      boolean NOT NULL DEFAULT true,
  position    integer NOT NULL DEFAULT 0,
  created_by  uuid NOT NULL REFERENCES iam_users(id),
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE UNIQUE INDEX rpt_dashboards_name_uq ON rpt_dashboards (company_id, lower(name)) WHERE deleted_at IS NULL;

-- A dashboard with no rows here is for everyone; otherwise only for users holding one of these roles.
CREATE TABLE rpt_dashboard_roles (
  dashboard_id uuid NOT NULL REFERENCES rpt_dashboards(id) ON DELETE CASCADE,
  role_id      uuid NOT NULL REFERENCES iam_roles(id) ON DELETE CASCADE,
  PRIMARY KEY (dashboard_id, role_id)
);

-- down
DROP TABLE rpt_dashboard_roles; DROP TABLE rpt_dashboards;
