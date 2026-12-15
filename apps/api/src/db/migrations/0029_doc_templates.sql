-- Printable document templates (invoices, receipts, checks), customizable per company.
CREATE TABLE doc_templates (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  doc_type    text NOT NULL CHECK (doc_type IN ('ar_invoice', 'ar_receipt', 'ap_check')),
  name        text NOT NULL,
  locale      text NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'es')),
  source      text NOT NULL,
  css         text NOT NULL DEFAULT '',
  is_default  boolean NOT NULL DEFAULT false,
  version     integer NOT NULL DEFAULT 1,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE UNIQUE INDEX doc_templates_name_uq ON doc_templates (company_id, doc_type, lower(name)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX doc_templates_default_uq ON doc_templates (company_id, doc_type, locale) WHERE is_default AND deleted_at IS NULL;
-- down
DROP TABLE doc_templates;
