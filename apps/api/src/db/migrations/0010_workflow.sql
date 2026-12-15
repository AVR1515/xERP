CREATE TABLE wf_policies (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  entity_type text NOT NULL,
  name        text NOT NULL,
  min_amount  numeric(20,4),
  max_amount  numeric(20,4),
  priority    integer NOT NULL DEFAULT 100,
  active      boolean NOT NULL DEFAULT true,
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (min_amount IS NULL OR max_amount IS NULL OR min_amount <= max_amount)
);
CREATE INDEX wf_policies_lookup_idx ON wf_policies (company_id, entity_type, active, priority);

CREATE TABLE wf_policy_steps (
  policy_id            uuid NOT NULL REFERENCES wf_policies(id),
  seq                  integer NOT NULL,
  name                 text NOT NULL,
  approver_type        text NOT NULL CHECK (approver_type IN ('user', 'role')),
  approver_id          uuid NOT NULL,
  escalate_after_hours integer CHECK (escalate_after_hours IS NULL OR escalate_after_hours > 0),
  escalate_to_user     uuid REFERENCES iam_users(id),
  PRIMARY KEY (policy_id, seq)
);

CREATE TABLE wf_delegations (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  from_user  uuid NOT NULL REFERENCES iam_users(id),
  to_user    uuid NOT NULL REFERENCES iam_users(id),
  starts_on  date NOT NULL,
  ends_on    date NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_on <= ends_on AND from_user <> to_user)
);
CREATE INDEX wf_delegations_to_idx ON wf_delegations (company_id, to_user);

CREATE TABLE wf_requests (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  entity_type  text NOT NULL,
  entity_id    uuid NOT NULL,
  policy_id    uuid NOT NULL REFERENCES wf_policies(id),
  amount       numeric(20,4) NOT NULL DEFAULT 0,
  summary      text,
  requested_by uuid NOT NULL REFERENCES iam_users(id),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  current_step integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
-- one open request per record
CREATE UNIQUE INDEX wf_requests_open_uq ON wf_requests (company_id, entity_type, entity_id) WHERE status = 'pending';
CREATE INDEX wf_requests_status_idx ON wf_requests (company_id, status, created_at DESC);

CREATE TABLE wf_request_steps (
  request_id    uuid NOT NULL REFERENCES wf_requests(id),
  seq           integer NOT NULL,
  name          text NOT NULL,
  approver_type text NOT NULL,
  approver_id   uuid NOT NULL,
  status        text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'pending', 'approved', 'rejected', 'escalated')),
  due_at        timestamptz,
  escalate_to   uuid REFERENCES iam_users(id),
  escalated_at  timestamptz,
  acted_by      uuid REFERENCES iam_users(id),
  acted_at      timestamptz,
  comment       text,
  PRIMARY KEY (request_id, seq)
);

CREATE TABLE wf_history (
  id         uuid PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES wf_requests(id),
  at         timestamptz NOT NULL DEFAULT now(),
  actor_id   uuid REFERENCES iam_users(id),
  action     text NOT NULL,
  step_seq   integer,
  comment    text,
  detail     jsonb
);
CREATE INDEX wf_history_request_idx ON wf_history (request_id, at);

-- down
DROP TABLE wf_history;
DROP TABLE wf_request_steps;
DROP TABLE wf_requests;
DROP TABLE wf_delegations;
DROP TABLE wf_policy_steps;
DROP TABLE wf_policies;
