ALTER TABLE md_parties ADD COLUMN merged_into uuid REFERENCES md_parties(id);

CREATE TABLE md_merge_log (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  entity      text NOT NULL CHECK (entity IN ('party')),
  survivor_id uuid NOT NULL,
  merged_id   uuid NOT NULL,
  snapshot    jsonb NOT NULL,   -- the absorbed record as it was (no secrets)
  moved       jsonb NOT NULL,   -- { "table.column": [ids repointed] }
  filled      jsonb NOT NULL,   -- survivor fields filled from the absorbed record
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX md_merge_log_survivor ON md_merge_log (company_id, survivor_id);
CREATE INDEX md_merge_log_merged ON md_merge_log (company_id, merged_id);
-- down
DROP TABLE md_merge_log;
ALTER TABLE md_parties DROP COLUMN merged_into;
