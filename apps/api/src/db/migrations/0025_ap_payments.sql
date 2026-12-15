-- Company bank accounts (minimal; extended by the banking module, T4.6) and supplier payments.
CREATE TABLE bank_accounts (
  id                 uuid PRIMARY KEY,
  company_id         uuid NOT NULL REFERENCES org_companies(id),
  code               text NOT NULL,
  name               text NOT NULL,
  bank_name          text NOT NULL,
  gl_account_id      uuid NOT NULL REFERENCES gl_accounts(id),
  currency           char(3) NOT NULL DEFAULT 'USD',
  routing_number     text,
  account_enc        text,
  account_last4      text,
  ach_company_id     text,                 -- 10-char NACHA company identification (e.g. 1 + EIN)
  ach_company_name   text,
  next_check_number  integer NOT NULL DEFAULT 1001 CHECK (next_check_number > 0),
  active             boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz
);
CREATE UNIQUE INDEX bank_accounts_code_uq ON bank_accounts (company_id, lower(code)) WHERE deleted_at IS NULL;

CREATE TABLE ap_supplier_profiles (
  party_id       uuid PRIMARY KEY REFERENCES md_parties(id),
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  form_1099      text CHECK (form_1099 IN ('1099-NEC', '1099-MISC')),
  box_1099       text,
  form_480       text CHECK (form_480 IN ('480.6A', '480.6B')),
  concept_480    text,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ap_payment_batches (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  number          text,
  bank_account_id uuid NOT NULL REFERENCES bank_accounts(id),
  method          text NOT NULL CHECK (method IN ('ach', 'check', 'wire', 'other')),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'rejected', 'released', 'void')),
  pay_date        date NOT NULL,
  currency        char(3) NOT NULL,
  total           numeric(24,6) NOT NULL DEFAULT 0,
  memo            text,
  approval_id     uuid,
  ach_file_at     timestamptz,
  released_at     timestamptz,
  released_by     uuid,
  created_by      uuid,
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);
CREATE UNIQUE INDEX ap_payment_batches_number_uq ON ap_payment_batches (company_id, number) WHERE number IS NOT NULL;

CREATE TABLE ap_payments (
  id                uuid PRIMARY KEY,
  company_id        uuid NOT NULL REFERENCES org_companies(id),
  batch_id          uuid NOT NULL REFERENCES ap_payment_batches(id),
  supplier_id       uuid NOT NULL REFERENCES md_parties(id),
  supplier_bank_id  uuid REFERENCES md_party_bank_accounts(id),
  amount            numeric(24,6) NOT NULL CHECK (amount > 0),
  check_number      integer,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'issued', 'void')),
  journal_id        uuid REFERENCES gl_journals(id),
  voided_at         timestamptz,
  void_reason       text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ap_payments_batch_idx ON ap_payments (batch_id);
CREATE INDEX ap_payments_supplier_idx ON ap_payments (company_id, supplier_id);
CREATE UNIQUE INDEX ap_payments_check_uq ON ap_payments (batch_id, check_number) WHERE check_number IS NOT NULL;

CREATE TABLE ap_payment_items (
  id          uuid PRIMARY KEY,
  payment_id  uuid NOT NULL REFERENCES ap_payments(id),
  document_id uuid NOT NULL REFERENCES ap_documents(id),
  amount      numeric(24,6) NOT NULL CHECK (amount > 0)
);
CREATE INDEX ap_payment_items_doc_idx ON ap_payment_items (document_id);
-- down
DROP TABLE ap_payment_items, ap_payments, ap_payment_batches, ap_supplier_profiles, bank_accounts;
