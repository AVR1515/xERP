CREATE TABLE rpt_reports (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  name        text NOT NULL,
  description text,
  dataset     text NOT NULL,
  definition  jsonb NOT NULL,
  shared      boolean NOT NULL DEFAULT true,
  created_by  uuid NOT NULL REFERENCES iam_users(id),
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE UNIQUE INDEX rpt_reports_name_uq ON rpt_reports (company_id, lower(name)) WHERE deleted_at IS NULL;

-- down
DROP TABLE rpt_reports;
