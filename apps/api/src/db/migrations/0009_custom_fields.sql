CREATE TABLE cf_definitions (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  entity_type text NOT NULL,
  key         text NOT NULL,
  label       text NOT NULL,
  type        text NOT NULL CHECK (type IN ('text', 'number', 'date', 'boolean', 'select', 'multiselect')),
  required    boolean NOT NULL DEFAULT false,
  config      jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort_order  integer NOT NULL DEFAULT 0,
  active      boolean NOT NULL DEFAULT true,
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, entity_type, key)
);

CREATE TABLE cf_values (
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  entity_type   text NOT NULL,
  entity_id     uuid NOT NULL,
  definition_id uuid NOT NULL REFERENCES cf_definitions(id),
  value         jsonb NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_type, entity_id, definition_id)
);
CREATE INDEX cf_values_company_idx ON cf_values (company_id, entity_type, entity_id);

-- down
DROP TABLE cf_values;
DROP TABLE cf_definitions;
