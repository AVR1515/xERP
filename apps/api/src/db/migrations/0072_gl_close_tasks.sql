-- Period-close checklist: automatic checks plus manual sign-off tasks (T13.5).
CREATE TABLE gl_close_tasks (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  period_id  uuid NOT NULL REFERENCES gl_periods(id),
  seq        integer NOT NULL,
  title      text NOT NULL,
  check_code text CHECK (check_code IN ('journals_posted', 'events_clear', 'books_synced')),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  note       text,
  done_by    uuid,
  done_at    timestamptz,
  UNIQUE (period_id, seq)
);
CREATE INDEX gl_close_tasks_period_idx ON gl_close_tasks (company_id, period_id);

-- down
DROP TABLE gl_close_tasks;
