ALTER TABLE gl_journals
  ADD COLUMN kind text NOT NULL DEFAULT 'standard' CHECK (kind IN ('standard', 'adjusting', 'reclass', 'reversal', 'recurring', 'revaluation', 'closing')),
  ADD COLUMN adjustment_period boolean NOT NULL DEFAULT false,   -- post into the year-end adjustment period
  ADD COLUMN auto_reverse_on date;                               -- a reversal is posted automatically on this date
CREATE INDEX gl_journals_autoreverse_idx ON gl_journals (auto_reverse_on) WHERE auto_reverse_on IS NOT NULL AND reversed_by_id IS NULL AND status = 'posted';

ALTER TABLE gl_accounts ADD COLUMN is_fx_revalue boolean NOT NULL DEFAULT false;   -- monetary account revalued at period end

CREATE TABLE gl_recurring_templates (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  name           text NOT NULL,
  active         boolean NOT NULL DEFAULT true,
  frequency      text NOT NULL CHECK (frequency IN ('weekly', 'monthly', 'quarterly', 'yearly')),
  anchor_day     smallint NOT NULL CHECK (anchor_day BETWEEN 1 AND 31),   -- day of month kept across short months
  next_run       date NOT NULL,
  end_date       date,
  auto_post      boolean NOT NULL DEFAULT true,   -- false: creates a draft for review/approval
  auto_reverse   boolean NOT NULL DEFAULT false,  -- accruals: reverse on the first day after the next period starts
  description    text NOT NULL,
  currency       char(3) NOT NULL,
  lines          jsonb NOT NULL,                  -- [{accountId, debit?, credit?, description?, costCenterId?, fundId?, dimensions?}]
  runs_count     integer NOT NULL DEFAULT 0,
  last_run_at    timestamptz,
  last_journal_id uuid REFERENCES gl_journals(id),
  last_error     text,
  created_by     uuid,
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
-- down
DROP TABLE gl_recurring_templates;
ALTER TABLE gl_accounts DROP COLUMN is_fx_revalue;
DROP INDEX gl_journals_autoreverse_idx;
ALTER TABLE gl_journals DROP COLUMN auto_reverse_on, DROP COLUMN adjustment_period, DROP COLUMN kind;
