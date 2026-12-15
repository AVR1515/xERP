CREATE TABLE md_payment_terms (
  id               uuid PRIMARY KEY,
  company_id       uuid NOT NULL REFERENCES org_companies(id),
  code             text NOT NULL,
  name             text NOT NULL,
  due_days         integer NOT NULL DEFAULT 0 CHECK (due_days BETWEEN 0 AND 730),
  end_of_month     boolean NOT NULL DEFAULT false,
  discount_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent < 100),
  discount_days    integer NOT NULL DEFAULT 0 CHECK (discount_days >= 0),
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (discount_percent = 0 OR discount_days <= due_days)
);
CREATE UNIQUE INDEX md_payment_terms_code_uq ON md_payment_terms (company_id, lower(code));

CREATE TABLE md_payment_methods (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  code       text NOT NULL,
  name       text NOT NULL,
  type       text NOT NULL CHECK (type IN ('cash', 'check', 'ach', 'wire', 'card', 'other')),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX md_payment_methods_code_uq ON md_payment_methods (company_id, lower(code));

CREATE TABLE md_delivery_terms (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  code        text NOT NULL,
  name        text NOT NULL,
  description text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX md_delivery_terms_code_uq ON md_delivery_terms (company_id, upper(code));

CREATE TABLE md_price_lists (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  code        text NOT NULL,
  name        text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('sales', 'purchase')),
  currency    char(3) NOT NULL DEFAULT 'USD',
  valid_from  date,
  valid_to    date,
  is_default  boolean NOT NULL DEFAULT false,
  active      boolean NOT NULL DEFAULT true,
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_from <= valid_to)
);
CREATE UNIQUE INDEX md_price_lists_code_uq ON md_price_lists (company_id, lower(code));
CREATE UNIQUE INDEX md_price_lists_default_uq ON md_price_lists (company_id, kind) WHERE is_default;

CREATE TABLE md_price_list_items (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  price_list_id uuid NOT NULL REFERENCES md_price_lists(id),
  product_id    uuid NOT NULL REFERENCES md_products(id),
  variant_id    uuid REFERENCES md_product_variants(id),
  uom_id        uuid NOT NULL REFERENCES md_uoms(id),
  min_qty       numeric(20,6) NOT NULL DEFAULT 1 CHECK (min_qty > 0),
  price         numeric(20,6) NOT NULL CHECK (price >= 0),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX md_price_items_uq ON md_price_list_items (price_list_id, product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), uom_id, min_qty);

ALTER TABLE md_parties ADD COLUMN payment_terms_id uuid REFERENCES md_payment_terms(id);
ALTER TABLE md_parties ADD COLUMN payment_method_id uuid REFERENCES md_payment_methods(id);
ALTER TABLE md_parties ADD COLUMN sales_price_list_id uuid REFERENCES md_price_lists(id);
ALTER TABLE md_parties ADD COLUMN purchase_price_list_id uuid REFERENCES md_price_lists(id);
ALTER TABLE md_parties ADD COLUMN delivery_terms_id uuid REFERENCES md_delivery_terms(id);

-- down
ALTER TABLE md_parties DROP COLUMN delivery_terms_id;
ALTER TABLE md_parties DROP COLUMN purchase_price_list_id;
ALTER TABLE md_parties DROP COLUMN sales_price_list_id;
ALTER TABLE md_parties DROP COLUMN payment_method_id;
ALTER TABLE md_parties DROP COLUMN payment_terms_id;
DROP TABLE md_price_list_items;
DROP TABLE md_price_lists;
DROP TABLE md_delivery_terms;
DROP TABLE md_payment_methods;
DROP TABLE md_payment_terms;
