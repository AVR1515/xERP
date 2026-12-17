-- Visual designer: the block design a template was built from (source/css stay the rendered truth).
ALTER TABLE doc_templates ADD COLUMN design jsonb;
-- down
ALTER TABLE doc_templates DROP COLUMN design;
