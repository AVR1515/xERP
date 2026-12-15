CREATE TABLE gl_posting_rules (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  event_type   text NOT NULL CHECK (event_type ~ '^[a-z][a-z0-9_.]{1,59}$'),
  name         text NOT NULL,
  priority     integer NOT NULL DEFAULT 100,
  active       boolean NOT NULL DEFAULT true,
  conditions   jsonb NOT NULL DEFAULT '[]',     -- [{path, op, value}] all must hold
  description  text NOT NULL DEFAULT '',        -- template, {payload.path} placeholders
  lines        jsonb NOT NULL,                  -- see posting-rules.ts
  version      integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz
);
CREATE INDEX gl_posting_rules_event_idx ON gl_posting_rules (company_id, event_type, priority) WHERE deleted_at IS NULL;

CREATE TABLE gl_events (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  event_type     text NOT NULL,
  source_module  text NOT NULL,
  source_ref     text NOT NULL,                 -- idempotency key supplied by the emitting module (e.g. invoice id)
  entry_date     date NOT NULL,
  currency       char(3),
  exchange_rate  text,
  payload        jsonb NOT NULL,
  payload_hash   text NOT NULL,
  status         text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'posted', 'failed', 'skipped')),
  rule_id        uuid REFERENCES gl_posting_rules(id),
  journal_id     uuid REFERENCES gl_journals(id),
  error          text,
  attempts       integer NOT NULL DEFAULT 0,
  received_at    timestamptz NOT NULL DEFAULT now(),
  processed_at   timestamptz,
  UNIQUE (company_id, event_type, source_ref)
);
CREATE INDEX gl_events_status_idx ON gl_events (company_id, status, received_at);
-- down
DROP TABLE gl_events; DROP TABLE gl_posting_rules;
