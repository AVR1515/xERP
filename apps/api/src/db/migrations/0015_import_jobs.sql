CREATE TABLE md_import_jobs (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  entity       text NOT NULL CHECK (entity IN ('parties', 'products')),
  filename     text,
  format       text NOT NULL CHECK (format IN ('csv', 'xlsx')),
  status       text NOT NULL DEFAULT 'previewed' CHECK (status IN ('previewed', 'committed', 'undone', 'cancelled')),
  total        integer NOT NULL,
  valid_count  integer NOT NULL,
  error_count  integer NOT NULL,
  rows         jsonb NOT NULL,
  result       jsonb,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  undone_at    timestamptz
);
CREATE INDEX md_import_jobs_company ON md_import_jobs (company_id, created_at DESC);
-- down
DROP TABLE md_import_jobs;
