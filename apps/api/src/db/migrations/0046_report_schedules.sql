-- Scheduled report delivery (email attachments + in-app inbox).
ALTER TABLE platform_email_outbox
  ADD COLUMN attachment_name text,
  ADD COLUMN attachment_type text,
  ADD COLUMN attachment      bytea;

CREATE TABLE rpt_schedules (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  report_id    uuid NOT NULL REFERENCES rpt_reports(id),
  name         text NOT NULL,
  frequency    text NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  weekday      smallint CHECK (weekday BETWEEN 0 AND 6),
  month_day    smallint CHECK (month_day BETWEEN 1 AND 28),
  hour_utc     smallint NOT NULL DEFAULT 7 CHECK (hour_utc BETWEEN 0 AND 23),
  format       text NOT NULL CHECK (format IN ('csv', 'xlsx', 'pdf')),
  recipients   jsonb NOT NULL DEFAULT '[]',
  to_inbox     boolean NOT NULL DEFAULT true,
  enabled      boolean NOT NULL DEFAULT true,
  next_run_at  timestamptz NOT NULL,
  last_run_at  timestamptz,
  last_status  text,
  last_error   text,
  created_by   uuid NOT NULL REFERENCES iam_users(id),
  version      integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz
);
CREATE INDEX rpt_schedules_due_idx ON rpt_schedules (next_run_at) WHERE enabled AND deleted_at IS NULL;

CREATE TABLE rpt_inbox (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  user_id       uuid NOT NULL REFERENCES iam_users(id),
  schedule_id   uuid REFERENCES rpt_schedules(id),
  title         text NOT NULL,
  format        text NOT NULL,
  filename      text NOT NULL,
  content_type  text NOT NULL,
  size_bytes    integer NOT NULL,
  row_count     integer NOT NULL,
  truncated     boolean NOT NULL DEFAULT false,
  content       bytea NOT NULL,
  generated_at  timestamptz NOT NULL DEFAULT now(),
  read_at       timestamptz
);
CREATE INDEX rpt_inbox_user_idx ON rpt_inbox (company_id, user_id, generated_at DESC);

-- down
DROP TABLE rpt_inbox;
DROP TABLE rpt_schedules;
ALTER TABLE platform_email_outbox DROP COLUMN attachment, DROP COLUMN attachment_type, DROP COLUMN attachment_name;
