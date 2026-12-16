-- Accounting integration for inventory: account mapping per company.
CREATE TABLE inv_gl_settings (
  company_id            uuid PRIMARY KEY REFERENCES org_companies(id),
  inventory_account_id  uuid REFERENCES gl_accounts(id),
  cogs_account_id       uuid REFERENCES gl_accounts(id),
  grni_account_id       uuid REFERENCES gl_accounts(id),
  adjustment_account_id uuid REFERENCES gl_accounts(id),
  ppv_account_id        uuid REFERENCES gl_accounts(id),
  revaluation_account_id uuid REFERENCES gl_accounts(id),
  auto_post             boolean NOT NULL DEFAULT true,
  updated_at            timestamptz NOT NULL DEFAULT now()
);
-- down
DROP TABLE inv_gl_settings;
