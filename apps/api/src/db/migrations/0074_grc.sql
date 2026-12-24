-- Governance, risk and compliance (T14.3): SoD, control matrix and tests, privacy requests, retention.
CREATE TABLE grc_sod_rules (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), code text NOT NULL, name text NOT NULL, description text,
  severity text NOT NULL CHECK (severity IN ('high', 'medium', 'low')), perms_a text[] NOT NULL, perms_b text[] NOT NULL, active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, code), CHECK (cardinality(perms_a) > 0 AND cardinality(perms_b) > 0)
);
CREATE TABLE grc_sod_exceptions (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), rule_id uuid NOT NULL REFERENCES grc_sod_rules(id), user_id uuid NOT NULL REFERENCES iam_users(id),
  reason text NOT NULL, approved_by uuid, expires_on date, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (rule_id, user_id)
);
CREATE TABLE grc_controls (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), code text NOT NULL, name text NOT NULL, process text NOT NULL, objective text,
  control_type text NOT NULL CHECK (control_type IN ('preventive', 'detective')), frequency text NOT NULL CHECK (frequency IN ('continuous', 'daily', 'weekly', 'monthly', 'quarterly', 'annual')),
  automated boolean NOT NULL DEFAULT false, owner text, status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')), created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, code)
);
CREATE TABLE grc_control_tests (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), control_id uuid NOT NULL REFERENCES grc_controls(id), tested_on date NOT NULL, tester_id uuid,
  result text NOT NULL CHECK (result IN ('pass', 'fail', 'not_applicable')), deficiency text CHECK (deficiency IN ('minor', 'significant', 'material')), notes text, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((result = 'fail') = (deficiency IS NOT NULL))
);
CREATE INDEX grc_control_tests_idx ON grc_control_tests (company_id, control_id, tested_on DESC);
CREATE TABLE grc_privacy_requests (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL, kind text NOT NULL CHECK (kind IN ('access', 'delete', 'correct', 'opt_out')),
  subject_type text NOT NULL CHECK (subject_type IN ('party', 'employee', 'other')), subject_id uuid, subject_name text NOT NULL, subject_email text,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'verified', 'completed', 'rejected')), received_on date NOT NULL, due_on date NOT NULL,
  verified_at timestamptz, completed_at timestamptz, resolution text, created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, number)
);
CREATE TABLE grc_retention_policies (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), category text NOT NULL CHECK (category IN ('audit_log', 'notifications', 'import_jobs')),
  retention_days integer NOT NULL CHECK (retention_days > 0), legal_hold boolean NOT NULL DEFAULT false, enabled boolean NOT NULL DEFAULT true, updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, category)
);
CREATE TABLE grc_retention_runs (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), category text NOT NULL, dry_run boolean NOT NULL, affected integer NOT NULL, skipped_reason text, run_by uuid, run_at timestamptz NOT NULL DEFAULT now()
);

-- down
DROP TABLE grc_retention_runs; DROP TABLE grc_retention_policies; DROP TABLE grc_privacy_requests; DROP TABLE grc_control_tests; DROP TABLE grc_controls; DROP TABLE grc_sod_exceptions; DROP TABLE grc_sod_rules;
