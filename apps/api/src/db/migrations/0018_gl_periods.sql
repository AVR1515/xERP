CREATE TABLE gl_fiscal_years (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  code       text NOT NULL,
  start_date date NOT NULL,
  end_date   date NOT NULL,
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date > start_date)
);
CREATE UNIQUE INDEX gl_fiscal_years_code_uq ON gl_fiscal_years (company_id, lower(code));

CREATE TABLE gl_periods (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  fiscal_year_id uuid NOT NULL REFERENCES gl_fiscal_years(id),
  number         smallint NOT NULL,
  name           text NOT NULL,
  start_date     date NOT NULL,
  end_date       date NOT NULL,
  is_adjustment  boolean NOT NULL DEFAULT false,   -- year-end adjustment period: same dates as the last period, posted to explicitly
  status         text NOT NULL DEFAULT 'future' CHECK (status IN ('future', 'open', 'closed', 'locked')),
  changed_by     uuid,
  changed_at     timestamptz,
  CHECK (end_date >= start_date),
  UNIQUE (fiscal_year_id, number)
);
CREATE INDEX gl_periods_dates_idx ON gl_periods (company_id, start_date, end_date);

-- Per-module overrides: e.g. AP closed while GL is still open.
CREATE TABLE gl_period_modules (
  period_id  uuid NOT NULL REFERENCES gl_periods(id),
  module     text NOT NULL CHECK (module ~ '^[a-z][a-z0-9_]{1,19}$'),
  status     text NOT NULL CHECK (status IN ('open', 'closed')),
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (period_id, module)
);
-- down
DROP TABLE gl_period_modules; DROP TABLE gl_periods; DROP TABLE gl_fiscal_years;
