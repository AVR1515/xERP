-- Country-pack framework (T14.1): which packs are installed per company, and the catalogue entries they contribute.
CREATE TABLE cp_installs (
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  pack_code    text NOT NULL,
  version      text NOT NULL,
  components   jsonb NOT NULL DEFAULT '{}'::jsonb,   -- component -> { version, at, counts }
  installed_by uuid,
  installed_at timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, pack_code)
);
CREATE TABLE cp_items (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  pack_code   text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('report', 'payment_format', 'document', 'setting')),
  code        text NOT NULL,
  name        text NOT NULL,
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (company_id, pack_code, kind, code)
);
CREATE INDEX cp_items_kind_idx ON cp_items (company_id, kind);

-- down
DROP TABLE cp_items; DROP TABLE cp_installs;
