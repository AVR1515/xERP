CREATE TABLE sales_portal_users (
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  user_id     uuid NOT NULL REFERENCES iam_users(id),
  customer_id uuid NOT NULL REFERENCES md_parties(id),
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id)
);
CREATE INDEX sales_portal_users_customer_ix ON sales_portal_users (company_id, customer_id);

ALTER TABLE sales_orders
  ADD COLUMN source         text NOT NULL DEFAULT 'internal' CHECK (source IN ('internal', 'portal')),
  ADD COLUMN portal_user_id uuid REFERENCES iam_users(id),
  ADD COLUMN external_ref   text;
CREATE UNIQUE INDEX sales_orders_external_ref_uq ON sales_orders (company_id, customer_id, external_ref) WHERE external_ref IS NOT NULL AND deleted_at IS NULL;

-- down
DROP INDEX sales_orders_external_ref_uq;
ALTER TABLE sales_orders DROP COLUMN external_ref, DROP COLUMN portal_user_id, DROP COLUMN source;
DROP TABLE sales_portal_users;
