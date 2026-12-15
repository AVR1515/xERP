-- Accounts payable: supplier invoices, debit/credit notes, prepayments (advances), withholding, applications.
CREATE TABLE ap_settings (
  company_id             uuid PRIMARY KEY REFERENCES org_companies(id),
  control_account_id     uuid REFERENCES gl_accounts(id),   -- Accounts payable (control)
  advances_account_id    uuid REFERENCES gl_accounts(id),   -- Advances to suppliers (asset)
  withholding_account_id uuid REFERENCES gl_accounts(id),   -- Withholding payable (liability)
  updated_at             timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ap_documents (
  id               uuid PRIMARY KEY,
  company_id       uuid NOT NULL REFERENCES org_companies(id),
  supplier_id      uuid NOT NULL REFERENCES md_parties(id),
  kind             text NOT NULL CHECK (kind IN ('invoice', 'debit_note', 'credit_note', 'prepayment')),
  supplier_ref     text NOT NULL,                      -- the supplier's own document number
  number           text,                               -- internal gapless number, assigned when posted
  doc_date         date NOT NULL,
  gl_date          date NOT NULL,
  due_date         date NOT NULL,
  currency         char(3) NOT NULL,
  exchange_rate    numeric(20,10) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  payment_terms_id uuid REFERENCES md_payment_terms(id),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'rejected', 'posted', 'void')),
  subtotal         numeric(24,6) NOT NULL DEFAULT 0,
  tax_total        numeric(24,6) NOT NULL DEFAULT 0,   -- tax charged by the supplier (part of the payable)
  use_tax_total    numeric(24,6) NOT NULL DEFAULT 0,   -- self-assessed use tax (payable to the state, not the supplier)
  withholding_rate numeric(9,6) NOT NULL DEFAULT 0 CHECK (withholding_rate >= 0 AND withholding_rate <= 1),
  withholding_total numeric(24,6) NOT NULL DEFAULT 0,
  total            numeric(24,6) NOT NULL DEFAULT 0,   -- subtotal + supplier tax (gross)
  amount_applied   numeric(24,6) NOT NULL DEFAULT 0 CHECK (amount_applied >= 0),   -- consumed by credit/advance applications
  amount_paid      numeric(24,6) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),      -- payments (T4.3)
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
CREATE UNIQUE INDEX ap_documents_number_uq ON ap_documents (company_id, number) WHERE number IS NOT NULL;
-- Duplicate-invoice guard: the same supplier cannot send the same document number twice.
CREATE UNIQUE INDEX ap_documents_supplier_ref_uq ON ap_documents (company_id, supplier_id, kind, lower(supplier_ref)) WHERE deleted_at IS NULL AND status <> 'void';
CREATE INDEX ap_documents_status_idx ON ap_documents (company_id, status, due_date);

CREATE TABLE ap_document_lines (
  id             uuid PRIMARY KEY,
  document_id    uuid NOT NULL REFERENCES ap_documents(id),
  line_no        integer NOT NULL,
  description    text,
  account_id     uuid REFERENCES gl_accounts(id),
  quantity       numeric(18,6) NOT NULL DEFAULT 1,
  unit_price     numeric(24,6),
  amount         numeric(24,6) NOT NULL CHECK (amount > 0),
  tax_amount     numeric(24,6) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  tax_code       text,
  cost_center_id uuid REFERENCES gl_cost_centers(id),
  fund_id        uuid REFERENCES gl_funds(id),
  dimensions     jsonb NOT NULL DEFAULT '{}',
  UNIQUE (document_id, line_no)
);

CREATE TABLE ap_document_taxes (            -- self-assessed use tax per line and rate
  id           uuid PRIMARY KEY,
  document_id  uuid NOT NULL REFERENCES ap_documents(id),
  line_no      integer NOT NULL,
  jurisdiction text NOT NULL,
  name         text NOT NULL,
  rate         numeric(9,6) NOT NULL,
  base         numeric(24,6) NOT NULL,
  amount       numeric(24,6) NOT NULL,
  account_id   uuid REFERENCES gl_accounts(id)
);

CREATE TABLE ap_applications (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  credit_id   uuid NOT NULL REFERENCES ap_documents(id),   -- credit note or prepayment
  invoice_id  uuid NOT NULL REFERENCES ap_documents(id),
  amount      numeric(24,6) NOT NULL CHECK (amount > 0),
  applied_on  date NOT NULL,
  journal_id  uuid REFERENCES gl_journals(id),             -- prepayments move Advances -> AP
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ap_applications_credit_idx ON ap_applications (credit_id);
CREATE INDEX ap_applications_invoice_idx ON ap_applications (invoice_id);
-- down
DROP TABLE ap_applications, ap_document_taxes, ap_document_lines, ap_documents, ap_settings;
