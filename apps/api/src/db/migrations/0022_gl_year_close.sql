-- Year-end close: one record per closed fiscal year, pointing at the closing journals.
CREATE TABLE gl_year_closings (
  id                    uuid PRIMARY KEY,
  company_id            uuid NOT NULL REFERENCES org_companies(id),
  fiscal_year_id        uuid NOT NULL REFERENCES gl_fiscal_years(id),
  retained_account_id   uuid NOT NULL REFERENCES gl_accounts(id),
  net_income            numeric(24,6) NOT NULL,         -- company base currency, primary book
  journal_ids           uuid[] NOT NULL DEFAULT '{}',
  closed_by             uuid,
  closed_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (fiscal_year_id)
);
-- down
DROP TABLE gl_year_closings;
