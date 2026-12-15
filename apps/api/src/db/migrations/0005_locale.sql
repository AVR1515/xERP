CREATE TABLE loc_currencies (
  code     char(3) PRIMARY KEY,
  name     text NOT NULL,
  symbol   text NOT NULL,
  decimals smallint NOT NULL DEFAULT 2 CHECK (decimals BETWEEN 0 AND 6),
  active   boolean NOT NULL DEFAULT true
);

INSERT INTO loc_currencies (code, name, symbol, decimals) VALUES
  ('USD', 'US Dollar', '$', 2),
  ('EUR', 'Euro', '€', 2),
  ('GBP', 'Pound Sterling', '£', 2),
  ('CAD', 'Canadian Dollar', 'CA$', 2),
  ('MXN', 'Mexican Peso', 'MX$', 2),
  ('DOP', 'Dominican Peso', 'RD$', 2),
  ('COP', 'Colombian Peso', 'COL$', 2),
  ('BRL', 'Brazilian Real', 'R$', 2),
  ('JPY', 'Japanese Yen', '¥', 0),
  ('CNY', 'Chinese Yuan', 'CN¥', 2);

-- Exchange rates are per company. rate = units of `to_currency` per 1 unit of `from_currency`.
CREATE TABLE loc_exchange_rates (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  from_currency char(3) NOT NULL REFERENCES loc_currencies(code),
  to_currency   char(3) NOT NULL REFERENCES loc_currencies(code),
  rate_date     date NOT NULL,
  rate          numeric(20, 10) NOT NULL CHECK (rate > 0),
  source        text NOT NULL DEFAULT 'manual',
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (from_currency <> to_currency),
  UNIQUE (company_id, from_currency, to_currency, rate_date)
);
CREATE INDEX loc_exchange_rates_lookup_idx ON loc_exchange_rates (company_id, from_currency, to_currency, rate_date DESC);

-- A company's base currency must exist in the catalogue.
ALTER TABLE org_companies ADD CONSTRAINT org_companies_base_currency_fk FOREIGN KEY (base_currency) REFERENCES loc_currencies(code);

-- Personal preferences (NULL = follow company / browser defaults).
ALTER TABLE iam_users ADD COLUMN locale text CHECK (locale IN ('en-US', 'es-PR', 'es-US'));
ALTER TABLE iam_users ADD COLUMN timezone text;

-- down
ALTER TABLE iam_users DROP COLUMN timezone;
ALTER TABLE iam_users DROP COLUMN locale;
ALTER TABLE org_companies DROP CONSTRAINT org_companies_base_currency_fk;
DROP TABLE loc_exchange_rates;
DROP TABLE loc_currencies;
