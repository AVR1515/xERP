CREATE TABLE num_series (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  doc_type   text NOT NULL,
  format     text NOT NULL,
  reset      text NOT NULL DEFAULT 'never' CHECK (reset IN ('never', 'yearly', 'monthly')),
  start_at   integer NOT NULL DEFAULT 1 CHECK (start_at >= 0),
  gapless    boolean NOT NULL DEFAULT false,
  version    integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, doc_type)
);

CREATE TABLE num_counters (
  series_id  uuid NOT NULL REFERENCES num_series(id),
  period     text NOT NULL,
  last_value integer NOT NULL,
  PRIMARY KEY (series_id, period)
);

-- down
DROP TABLE num_counters;
DROP TABLE num_series;
