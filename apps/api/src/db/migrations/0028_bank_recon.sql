-- Bank statements, reconciliation matches and bank rules.
CREATE TABLE bank_statements (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  bank_account_id uuid NOT NULL REFERENCES bank_accounts(id),
  format          text NOT NULL CHECK (format IN ('ofx', 'csv', 'bai2')),
  file_name       text,
  file_hash       text NOT NULL,
  period_start    date,
  period_end      date NOT NULL,
  opening_balance numeric(24,6),
  closing_balance numeric(24,6),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reconciled')),
  line_count      integer NOT NULL DEFAULT 0,
  skipped_count   integer NOT NULL DEFAULT 0,
  warnings        jsonb NOT NULL DEFAULT '[]',
  imported_by     uuid,
  reconciled_by   uuid,
  reconciled_at   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bank_account_id, file_hash)
);
CREATE INDEX bank_statements_account_idx ON bank_statements (company_id, bank_account_id, period_end);

CREATE TABLE bank_statement_lines (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  statement_id    uuid NOT NULL REFERENCES bank_statements(id),
  bank_account_id uuid NOT NULL REFERENCES bank_accounts(id),
  line_no         integer NOT NULL,
  tx_date         date NOT NULL,
  description     text NOT NULL,
  reference       text,
  amount          numeric(24,6) NOT NULL CHECK (amount <> 0),    -- + deposit, - withdrawal
  fitid           text,
  tx_type         text,
  fingerprint     text NOT NULL,
  status          text NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched', 'matched', 'ignored')),
  UNIQUE (bank_account_id, fingerprint)
);
CREATE INDEX bank_lines_statement_idx ON bank_statement_lines (statement_id, line_no);
CREATE INDEX bank_lines_status_idx ON bank_statement_lines (company_id, bank_account_id, status);

CREATE TABLE bank_matches (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  line_id         uuid NOT NULL REFERENCES bank_statement_lines(id),
  journal_line_id uuid NOT NULL REFERENCES gl_journal_lines(id),
  method          text NOT NULL CHECK (method IN ('manual', 'auto', 'rule', 'adjustment')),
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (journal_line_id)
);
CREATE INDEX bank_matches_line_idx ON bank_matches (line_id);

CREATE TABLE bank_rules (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  bank_account_id uuid REFERENCES bank_accounts(id),             -- NULL = every bank account
  name            text NOT NULL,
  priority        integer NOT NULL DEFAULT 100,
  match_text      text,
  direction       text NOT NULL DEFAULT 'any' CHECK (direction IN ('any', 'debit', 'credit')),
  amount_min      numeric(24,6),
  amount_max      numeric(24,6),
  account_id      uuid NOT NULL REFERENCES gl_accounts(id),
  memo            text,
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  CHECK (match_text IS NOT NULL OR amount_min IS NOT NULL OR amount_max IS NOT NULL)
);
-- down
DROP TABLE bank_rules, bank_matches, bank_statement_lines, bank_statements;
