-- Collections: credit limits and holds, dunning reminders, late fees.
CREATE TABLE ar_collection_settings (
  company_id           uuid PRIMARY KEY REFERENCES org_companies(id),
  reminder_schedule    jsonb NOT NULL DEFAULT '[{"level":1,"days":1},{"level":2,"days":15},{"level":3,"days":30},{"level":4,"days":60}]',
  credit_enforcement   boolean NOT NULL DEFAULT true,
  late_fee_enabled     boolean NOT NULL DEFAULT false,
  late_fee_percent     numeric(8,4) NOT NULL DEFAULT 0 CHECK (late_fee_percent >= 0),   -- % of the open balance, once per month
  late_fee_flat        numeric(24,6) NOT NULL DEFAULT 0 CHECK (late_fee_flat >= 0),
  late_fee_max         numeric(24,6) CHECK (late_fee_max IS NULL OR late_fee_max >= 0),
  grace_days           integer NOT NULL DEFAULT 0 CHECK (grace_days >= 0),
  late_fee_account_id  uuid REFERENCES gl_accounts(id),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ar_credit_limits (
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  customer_id  uuid NOT NULL REFERENCES md_parties(id),
  credit_limit numeric(24,6) CHECK (credit_limit IS NULL OR credit_limit >= 0),         -- company base currency; NULL = unlimited
  on_hold      boolean NOT NULL DEFAULT false,
  hold_reason  text,
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, customer_id)
);

CREATE TABLE ar_reminders (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  customer_id uuid NOT NULL REFERENCES md_parties(id),
  invoice_id  uuid NOT NULL REFERENCES ar_documents(id),
  level       integer NOT NULL CHECK (level > 0),
  days_past_due integer NOT NULL,
  open_amount numeric(24,6) NOT NULL,
  subject     text NOT NULL,
  body        text NOT NULL,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'cancelled')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz,
  UNIQUE (invoice_id, level)
);
CREATE INDEX ar_reminders_customer_idx ON ar_reminders (company_id, customer_id, status);

CREATE TABLE ar_late_fees (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  invoice_id  uuid NOT NULL REFERENCES ar_documents(id),
  fee_doc_id  uuid NOT NULL REFERENCES ar_documents(id),
  period_key  text NOT NULL,                                                           -- YYYY-MM: one fee per invoice per month
  basis       numeric(24,6) NOT NULL,
  amount      numeric(24,6) NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (invoice_id, period_key)
);

-- down
DROP TABLE ar_late_fees; DROP TABLE ar_reminders; DROP TABLE ar_credit_limits; DROP TABLE ar_collection_settings;
