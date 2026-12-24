CREATE TABLE fb_forms (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  code        text NOT NULL,
  name        text NOT NULL,
  description text,
  fields      jsonb NOT NULL DEFAULT '[]'::jsonb,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  version     integer NOT NULL DEFAULT 1,
  created_by  uuid REFERENCES iam_users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);
CREATE TABLE fb_submissions (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  form_id      uuid NOT NULL REFERENCES fb_forms(id),
  form_version integer NOT NULL,
  data         jsonb NOT NULL,
  submitted_by uuid REFERENCES iam_users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fb_submissions_form_idx ON fb_submissions (form_id, created_at DESC);

CREATE TABLE br_rules (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  name        text NOT NULL,
  description text,
  trigger     text NOT NULL,
  conditions  jsonb,
  actions     jsonb NOT NULL,
  active      boolean NOT NULL DEFAULT true,
  paused_reason text,
  created_by  uuid REFERENCES iam_users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);
CREATE TABLE br_cursor (
  company_id  uuid PRIMARY KEY REFERENCES org_companies(id),
  occurred_at timestamptz NOT NULL,
  audit_id    uuid NOT NULL
);
CREATE TABLE br_runs (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  rule_id    uuid NOT NULL REFERENCES br_rules(id) ON DELETE CASCADE,
  audit_id   uuid NOT NULL,
  event_type text NOT NULL,
  status     text NOT NULL CHECK (status IN ('ok', 'failed')),
  detail     jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX br_runs_rule_idx ON br_runs (rule_id, created_at DESC);

-- down
DROP TABLE br_runs;
DROP TABLE br_cursor;
DROP TABLE br_rules;
DROP TABLE fb_submissions;
DROP TABLE fb_forms;
