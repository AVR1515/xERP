-- Production costing: labor and overhead absorption, standard cost snapshots and WIP settlement (T10.4).
ALTER TABLE mfg_settings
  ADD COLUMN labor_applied_account_id    uuid REFERENCES gl_accounts(id),
  ADD COLUMN overhead_applied_account_id uuid REFERENCES gl_accounts(id),
  ADD COLUMN variance_account_id         uuid REFERENCES gl_accounts(id);

ALTER TABLE mfg_orders
  ADD COLUMN labor_value     numeric(24,2) NOT NULL DEFAULT 0,
  ADD COLUMN overhead_value  numeric(24,2) NOT NULL DEFAULT 0,
  ADD COLUMN variance_value  numeric(24,2) NOT NULL DEFAULT 0,
  ADD COLUMN std_material    numeric(24,6) NOT NULL DEFAULT 0,
  ADD COLUMN std_labor       numeric(24,6) NOT NULL DEFAULT 0,
  ADD COLUMN std_overhead    numeric(24,6) NOT NULL DEFAULT 0,
  ADD COLUMN settled_at      timestamptz;

ALTER TABLE mfg_order_materials ADD COLUMN std_unit_cost numeric(24,6) NOT NULL DEFAULT 0;

ALTER TABLE mfg_order_events DROP CONSTRAINT mfg_order_events_kind_check;
ALTER TABLE mfg_order_events ADD CONSTRAINT mfg_order_events_kind_check CHECK (kind IN ('release', 'issue', 'scrap', 'output', 'byproduct', 'progress', 'complete', 'cancel', 'conversion', 'settle'));

-- down
ALTER TABLE mfg_order_events DROP CONSTRAINT mfg_order_events_kind_check;
ALTER TABLE mfg_order_events ADD CONSTRAINT mfg_order_events_kind_check CHECK (kind IN ('release', 'issue', 'scrap', 'output', 'byproduct', 'progress', 'complete', 'cancel'));
ALTER TABLE mfg_order_materials DROP COLUMN std_unit_cost;
ALTER TABLE mfg_orders DROP COLUMN labor_value, DROP COLUMN overhead_value, DROP COLUMN variance_value, DROP COLUMN std_material, DROP COLUMN std_labor, DROP COLUMN std_overhead, DROP COLUMN settled_at;
ALTER TABLE mfg_settings DROP COLUMN labor_applied_account_id, DROP COLUMN overhead_applied_account_id, DROP COLUMN variance_account_id;
