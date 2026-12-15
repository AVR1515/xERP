CREATE TABLE lic_license (
  id           uuid PRIMARY KEY,
  token        text NOT NULL,
  license_id   text NOT NULL,
  customer     text NOT NULL,
  installed_by uuid REFERENCES iam_users(id),
  installed_at timestamptz NOT NULL DEFAULT now(),
  active       boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX lic_license_one_active ON lic_license ((true)) WHERE active;

-- Highest wall-clock time ever observed, to notice a clock turned back to stretch an expiring licence.
CREATE TABLE lic_clock (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  last_seen timestamptz NOT NULL
);

-- down
DROP TABLE lic_clock;
DROP TABLE lic_license;
