-- Payroll accounting (T9.4): GL settings, deductions and benefits, direct deposit, posting and payment links.
CREATE TABLE hcm_payroll_settings (
  company_id                    uuid PRIMARY KEY REFERENCES org_companies(id),
  salary_expense_account_id     uuid REFERENCES gl_accounts(id),
  employer_tax_expense_account_id uuid REFERENCES gl_accounts(id),
  benefit_expense_account_id    uuid REFERENCES gl_accounts(id),
  wages_payable_account_id      uuid REFERENCES gl_accounts(id),
  tax_payable_account_id        uuid REFERENCES gl_accounts(id),
  updated_at                    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE hcm_deduction_types (
  id                   uuid PRIMARY KEY,
  company_id           uuid NOT NULL REFERENCES org_companies(id),
  code                 text NOT NULL,
  name                 text NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('benefit', 'retirement', 'garnishment', 'other')),
  tax_treatment        text NOT NULL CHECK (tax_treatment IN ('pre_tax', 'pre_tax_income', 'post_tax')),
  calc_method          text NOT NULL CHECK (calc_method IN ('fixed', 'percent')),
  employer_match_pct   numeric(7,4) NOT NULL DEFAULT 0 CHECK (employer_match_pct >= 0 AND employer_match_pct <= 1000),
  employer_fixed       numeric(20,2) NOT NULL DEFAULT 0 CHECK (employer_fixed >= 0),
  annual_limit         numeric(20,2) CHECK (annual_limit >= 0),
  liability_account_id uuid NOT NULL REFERENCES gl_accounts(id),
  expense_account_id   uuid REFERENCES gl_accounts(id),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version              integer NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX hcm_deduction_types_code_uq ON hcm_deduction_types (company_id, lower(code));

CREATE TABLE hcm_employee_deductions (
  id                uuid PRIMARY KEY,
  company_id        uuid NOT NULL REFERENCES org_companies(id),
  employee_id       uuid NOT NULL REFERENCES hcm_employees(id),
  deduction_type_id uuid NOT NULL REFERENCES hcm_deduction_types(id),
  amount            numeric(20,4) NOT NULL CHECK (amount >= 0),
  start_date        date NOT NULL,
  end_date          date,
  note              text,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  version           integer NOT NULL DEFAULT 1,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX hcm_employee_deductions_emp_idx ON hcm_employee_deductions (company_id, employee_id);

CREATE TABLE hcm_employee_bank (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  employee_id    uuid NOT NULL REFERENCES hcm_employees(id),
  routing_number text NOT NULL,
  account_enc    text NOT NULL,
  account_last4  text NOT NULL,
  account_type   text NOT NULL CHECK (account_type IN ('checking', 'savings')),
  version        integer NOT NULL DEFAULT 1,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, employee_id)
);

ALTER TABLE hcm_pay_runs DROP CONSTRAINT hcm_pay_runs_status_check;
ALTER TABLE hcm_pay_runs ADD CONSTRAINT hcm_pay_runs_status_check CHECK (status IN ('draft', 'approved', 'paid', 'void'));
ALTER TABLE hcm_pay_runs ADD COLUMN journal_id uuid, ADD COLUMN paid_at timestamptz, ADD COLUMN payment_journal_id uuid, ADD COLUMN pay_bank_account_id uuid REFERENCES bank_accounts(id);

ALTER TABLE hcm_pay_lines ADD COLUMN taxable_wages numeric(20,2), ADD COLUMN fica_wages numeric(20,2), ADD COLUMN deductions_total numeric(20,2) NOT NULL DEFAULT 0;
UPDATE hcm_pay_lines SET taxable_wages = gross, fica_wages = gross;
ALTER TABLE hcm_pay_lines ALTER COLUMN taxable_wages SET NOT NULL, ALTER COLUMN fica_wages SET NOT NULL;

CREATE TABLE hcm_pay_line_deductions (
  id                uuid PRIMARY KEY,
  line_id           uuid NOT NULL REFERENCES hcm_pay_lines(id),
  run_id            uuid NOT NULL REFERENCES hcm_pay_runs(id),
  company_id        uuid NOT NULL REFERENCES org_companies(id),
  deduction_type_id uuid NOT NULL REFERENCES hcm_deduction_types(id),
  code              text NOT NULL,
  name              text NOT NULL,
  tax_treatment     text NOT NULL,
  amount            numeric(20,2) NOT NULL CHECK (amount >= 0),
  employer_amount   numeric(20,2) NOT NULL DEFAULT 0 CHECK (employer_amount >= 0)
);
CREATE INDEX hcm_pay_line_deductions_line_idx ON hcm_pay_line_deductions (line_id);
CREATE INDEX hcm_pay_line_deductions_type_idx ON hcm_pay_line_deductions (company_id, deduction_type_id);

CREATE OR REPLACE FUNCTION hcm_pay_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT status FROM hcm_pay_runs WHERE id = COALESCE(OLD.run_id, NEW.run_id)) IN ('approved', 'paid') THEN
    RAISE EXCEPTION 'Pay lines of an approved run cannot change';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER hcm_pay_line_deductions_guard BEFORE UPDATE OR DELETE ON hcm_pay_line_deductions FOR EACH ROW EXECUTE FUNCTION hcm_pay_lines_guard();

-- down
DROP TRIGGER hcm_pay_line_deductions_guard ON hcm_pay_line_deductions;
DROP TABLE hcm_pay_line_deductions;
ALTER TABLE hcm_pay_lines DROP COLUMN taxable_wages, DROP COLUMN fica_wages, DROP COLUMN deductions_total;
ALTER TABLE hcm_pay_runs DROP COLUMN journal_id, DROP COLUMN paid_at, DROP COLUMN payment_journal_id, DROP COLUMN pay_bank_account_id;
ALTER TABLE hcm_pay_runs DROP CONSTRAINT hcm_pay_runs_status_check;
ALTER TABLE hcm_pay_runs ADD CONSTRAINT hcm_pay_runs_status_check CHECK (status IN ('draft', 'approved', 'void'));
DROP TABLE hcm_employee_bank;
DROP TABLE hcm_employee_deductions;
DROP TABLE hcm_deduction_types;
DROP TABLE hcm_payroll_settings;
