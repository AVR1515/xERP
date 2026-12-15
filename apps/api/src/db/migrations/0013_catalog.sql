CREATE TABLE md_uoms (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  code        text NOT NULL,
  name        text NOT NULL,
  base_uom_id uuid REFERENCES md_uoms(id),
  factor      numeric(24,10) NOT NULL DEFAULT 1 CHECK (factor > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((base_uom_id IS NULL AND factor = 1) OR base_uom_id IS NOT NULL)
);
CREATE UNIQUE INDEX md_uoms_code_uq ON md_uoms (company_id, upper(code));

CREATE TABLE md_categories (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  parent_id  uuid REFERENCES md_categories(id),
  code       text NOT NULL,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX md_categories_code_uq ON md_categories (company_id, lower(code)) WHERE deleted_at IS NULL;

CREATE TABLE md_attributes (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  code       text NOT NULL,
  name       text NOT NULL,
  options    text[] NOT NULL CHECK (cardinality(options) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX md_attributes_code_uq ON md_attributes (company_id, lower(code));

CREATE TABLE md_products (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  sku            text NOT NULL,
  name           text NOT NULL,
  description    text,
  type           text NOT NULL DEFAULT 'goods' CHECK (type IN ('goods', 'service', 'non_stock')),
  category_id    uuid REFERENCES md_categories(id),
  base_uom_id    uuid NOT NULL REFERENCES md_uoms(id),
  is_purchasable boolean NOT NULL DEFAULT true,
  is_sellable    boolean NOT NULL DEFAULT true,
  variant_attrs  text[] NOT NULL DEFAULT '{}',
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX md_products_sku_uq ON md_products (company_id, lower(sku)) WHERE deleted_at IS NULL;
CREATE INDEX md_products_name_idx ON md_products (company_id, lower(name));

CREATE TABLE md_product_variants (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  product_id uuid NOT NULL REFERENCES md_products(id),
  sku        text NOT NULL,
  attributes jsonb NOT NULL,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX md_variants_sku_uq ON md_product_variants (company_id, lower(sku)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX md_variants_attrs_uq ON md_product_variants (product_id, attributes) WHERE deleted_at IS NULL;

CREATE TABLE md_product_uoms (
  product_id uuid NOT NULL REFERENCES md_products(id),
  uom_id     uuid NOT NULL REFERENCES md_uoms(id),
  factor     numeric(24,10) NOT NULL CHECK (factor > 0),
  PRIMARY KEY (product_id, uom_id)
);

CREATE TABLE md_barcodes (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  product_id uuid NOT NULL REFERENCES md_products(id),
  variant_id uuid REFERENCES md_product_variants(id),
  code       text NOT NULL,
  symbology  text NOT NULL CHECK (symbology IN ('ean13', 'upca', 'code128')),
  uom_id     uuid REFERENCES md_uoms(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX md_barcodes_code_uq ON md_barcodes (company_id, code);

-- down
DROP TABLE md_barcodes;
DROP TABLE md_product_uoms;
DROP TABLE md_product_variants;
DROP TABLE md_products;
DROP TABLE md_attributes;
DROP TABLE md_categories;
DROP TABLE md_uoms;
