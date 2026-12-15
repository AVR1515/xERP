CREATE TABLE gl_journals (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  book_id         uuid NOT NULL REFERENCES gl_books(id),
  number          text,                                   -- assigned (gapless) when posted
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'rejected', 'posted')),
  entry_date      date NOT NULL,
  period_id       uuid REFERENCES gl_periods(id),         -- set when posted
  description     text NOT NULL,
  currency        char(3) NOT NULL,
  exchange_rate   numeric(20,10) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),   -- journal currency -> company base currency
  total_debit     numeric(24,6) NOT NULL DEFAULT 0,       -- base currency
  total_credit    numeric(24,6) NOT NULL DEFAULT 0,
  source          text NOT NULL DEFAULT 'manual',         -- 'manual' or the originating module/event (T3.4)
  source_ref      text,
  approval_id     uuid,
  reversed_by_id  uuid REFERENCES gl_journals(id),
  reverses_id     uuid REFERENCES gl_journals(id),
  created_by      uuid,
  posted_by       uuid,
  posted_at       timestamptz,
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);
CREATE UNIQUE INDEX gl_journals_number_uq ON gl_journals (company_id, number) WHERE number IS NOT NULL;
-- Idempotency for system-generated entries: one journal per (source, reference).
CREATE UNIQUE INDEX gl_journals_source_uq ON gl_journals (company_id, source, source_ref) WHERE source_ref IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX gl_journals_status_idx ON gl_journals (company_id, status, entry_date);

CREATE TABLE gl_journal_lines (
  id             uuid PRIMARY KEY,
  journal_id     uuid NOT NULL REFERENCES gl_journals(id),
  line_no        integer NOT NULL,
  account_id     uuid NOT NULL REFERENCES gl_accounts(id),
  description    text,
  debit          numeric(24,6) NOT NULL DEFAULT 0 CHECK (debit >= 0),    -- journal currency
  credit         numeric(24,6) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  debit_base     numeric(24,6) NOT NULL DEFAULT 0 CHECK (debit_base >= 0),   -- company base currency
  credit_base    numeric(24,6) NOT NULL DEFAULT 0 CHECK (credit_base >= 0),
  cost_center_id uuid REFERENCES gl_cost_centers(id),
  fund_id        uuid REFERENCES gl_funds(id),
  dimensions     jsonb NOT NULL DEFAULT '{}',
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0)),
  UNIQUE (journal_id, line_no)
);
CREATE INDEX gl_journal_lines_account_idx ON gl_journal_lines (account_id);

-- Posted journals are immutable: no edits, no deletes, no line changes.
CREATE FUNCTION gl_journal_guard() RETURNS trigger AS $$
BEGIN
  IF TG_TABLE_NAME = 'gl_journal_lines' THEN
    IF EXISTS (SELECT 1 FROM gl_journals j WHERE j.id = COALESCE(NEW.journal_id, OLD.journal_id) AND j.status = 'posted') THEN
      RAISE EXCEPTION 'Posted journal lines are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF OLD.status = 'posted' THEN
    IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Posted journals cannot be deleted' USING ERRCODE = '23514'; END IF;
    IF NEW.status <> 'posted' OR (to_jsonb(NEW) - 'reversed_by_id' - 'updated_at' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'reversed_by_id' - 'updated_at' - 'version') THEN
      RAISE EXCEPTION 'Posted journals are immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$ LANGUAGE plpgsql;
CREATE TRIGGER gl_journals_guard BEFORE UPDATE OR DELETE ON gl_journals FOR EACH ROW EXECUTE FUNCTION gl_journal_guard();
CREATE TRIGGER gl_journal_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON gl_journal_lines FOR EACH ROW EXECUTE FUNCTION gl_journal_guard();
-- down
DROP TRIGGER gl_journal_lines_guard ON gl_journal_lines; DROP TRIGGER gl_journals_guard ON gl_journals; DROP FUNCTION gl_journal_guard();
DROP TABLE gl_journal_lines; DROP TABLE gl_journals;
