-- Events written in one transaction share created_at, so order them by an explicit sequence (fixes unstable timelines).
ALTER TABLE mfg_order_events ADD COLUMN seq bigint GENERATED ALWAYS AS IDENTITY;
CREATE INDEX mfg_order_events_seq_idx ON mfg_order_events (order_id, seq);

-- down
DROP INDEX mfg_order_events_seq_idx;
ALTER TABLE mfg_order_events DROP COLUMN seq;
