-- Accounts receivable: customer invoices, credit/debit notes, cash receipts, applications, statements.
CREATE TABLE ar_settings (
  company_id         uuid PRIMARY KEY REFERENCES org_companies(id),
  control_account_id uuid REFERENCES gl_accounts(id),      -- Accounts receivable (control)
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ar_documents (
  id               uuid PRIMARY KEY,
  company_id       uuid NOT NULL REFERENCES org_companies(id),
  customer_id      uuid NOT NULL REFERENCES md_parties(id),
  kind             text NOT NULL CHECK (kind IN ('invoice', 'debit_note', 'credit_note')),
  number           text,                               -- gapless, assigned when posted
  po_number        text,
  doc_date         date NOT NULL,
  gl_date          date NOT NULL,
  due_date         date NOT NULL,
  currency         char(3) NOT NULL,
  exchange_rate    numeric(20,10) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  payment_terms_id uuid REFERENCES md_payment_terms(id),
  ship_to          jsonb NOT NULL DEFAULT '{}',        -- { state, county, city }: drives the sales tax
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'rejected', 'posted', 'void')),
  subtotal         numeric(24,6) NOT NULL DEFAULT 0,
  tax_total        numeric(24,6) NOT NULL DEFAULT 0,
  total            numeric(24,6) NOT NULL DEFAULT 0,
  amount_applied   numeric(24,6) NOT NULL DEFAULT 0 CHECK (amount_applied >= 0),
  memo             text,
  approval_id      uuid,
  journal_id       uuid REFERENCES gl_journals(id),
  created_by       uuid,
  posted_by        uuid,
  posted_at        timestamptz,
  version          integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz
);
CREATE UNIQUE INDEX ar_documents_number_uq ON ar_documents (company_id, number) WHERE number IS NOT NULL;
CREATE INDEX ar_documents_customer_idx ON ar_documents (company_id, customer_id, status);

CREATE TABLE ar_document_lines (
  id             uuid PRIMARY KEY,
  document_id    uuid NOT NULL REFERENCES ar_documents(id),
  line_no        integer NOT NULL,
  description    text,
  product_id     uuid REFERENCES md_products(id),
  account_id     uuid NOT NULL REFERENCES gl_accounts(id),
  quantity       numeric(18,6) NOT NULL DEFAULT 1,
  unit_price     numeric(24,6),
  amount         numeric(24,6) NOT NULL CHECK (amount > 0),
  tax_code       text,
  cost_center_id uuid REFERENCES gl_cost_centers(id),
  fund_id        uuid REFERENCES gl_funds(id),
  dimensions     jsonb NOT NULL DEFAULT '{}',
  UNIQUE (document_id, line_no)
);

CREATE TABLE ar_document_taxes (
  id           uuid PRIMARY KEY,
  document_id  uuid NOT NULL REFERENCES ar_documents(id),
  line_no      integer NOT NULL,
  jurisdiction text NOT NULL,
  tax_type     text NOT NULL,
  name         text NOT NULL,
  rate         numeric(9,6) NOT NULL,
  base         numeric(24,6) NOT NULL,
  amount       numeric(24,6) NOT NULL,
  exempt_certificate text,
  account_id   uuid REFERENCES gl_accounts(id)
);

CREATE TABLE ar_receipts (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  customer_id     uuid NOT NULL REFERENCES md_parties(id),
  number          text,
  receipt_date    date NOT NULL,
  method          text NOT NULL CHECK (method IN ('cash', 'check', 'ach', 'wire', 'card', 'other')),
  reference       text,
  bank_account_id uuid NOT NULL REFERENCES bank_accounts(id),
  currency        char(3) NOT NULL,
  exchange_rate   numeric(20,10) NOT NULL DEFAULT 1,
  amount          numeric(24,6) NOT NULL CHECK (amount > 0),
  amount_applied  numeric(24,6) NOT NULL DEFAULT 0 CHECK (amount_applied >= 0),
  status          text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'void')),
  journal_id      uuid REFERENCES gl_journals(id),
  memo            text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ar_receipts_number_uq ON ar_receipts (company_id, number) WHERE number IS NOT NULL;
CREATE INDEX ar_receipts_customer_idx ON ar_receipts (company_id, customer_id);

CREATE TABLE ar_applications (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  source_type text NOT NULL CHECK (source_type IN ('receipt', 'credit_note')),
  source_id   uuid NOT NULL,                                   -- ar_receipts.id or ar_documents.id
  invoice_id  uuid NOT NULL REFERENCES ar_documents(id),
  amount      numeric(24,6) NOT NULL CHECK (amount > 0),
  applied_on  date NOT NULL,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ar_applications_invoice_idx ON ar_applications (invoice_id);
CREATE INDEX ar_applications_source_idx ON ar_applications (source_id);
-- down
DROP TABLE ar_applications, ar_receipts, ar_document_taxes, ar_document_lines, ar_documents, ar_settings;
