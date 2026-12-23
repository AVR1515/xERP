-- Expenses and per diem with reimbursement (T9.6).
ALTER TABLE hcm_payroll_settings ADD COLUMN reimbursable_payable_account_id uuid REFERENCES gl_accounts(id);

CREATE TABLE hcm_expense_categories (
  id                    uuid PRIMARY KEY,
  company_id            uuid NOT NULL REFERENCES org_companies(id),
  code                  text NOT NULL,
  name                  text NOT NULL,
  gl_account_id         uuid NOT NULL REFERENCES gl_accounts(id),
  receipt_required_over numeric(20,2) NOT NULL DEFAULT 75 CHECK (receipt_required_over >= 0),
  per_diem_rate         numeric(20,2) CHECK (per_diem_rate > 0),
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version               integer NOT NULL DEFAULT 1,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX hcm_expense_categories_code_uq ON hcm_expense_categories (company_id, lower(code));

CREATE TABLE hcm_expense_reports (
  id                  uuid PRIMARY KEY,
  company_id          uuid NOT NULL REFERENCES org_companies(id),
  number              text NOT NULL,
  employee_id         uuid NOT NULL REFERENCES hcm_employees(id),
  title               text NOT NULL,
  purpose             text,
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'paid')),
  total               numeric(20,2) NOT NULL DEFAULT 0,
  submitted_at        timestamptz,
  decided_by          uuid,
  decided_at          timestamptz,
  decision_note       text,
  journal_id          uuid,
  paid_at             timestamptz,
  payment_journal_id  uuid,
  payment_method      text CHECK (payment_method IN ('ach', 'check', 'cash')),
  bank_account_id     uuid REFERENCES bank_accounts(id),
  version             integer NOT NULL DEFAULT 1,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);
CREATE INDEX hcm_expense_reports_emp_idx ON hcm_expense_reports (company_id, employee_id);

CREATE TABLE hcm_expense_lines (
  id            uuid PRIMARY KEY,
  report_id     uuid NOT NULL REFERENCES hcm_expense_reports(id),
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  expense_date  date NOT NULL,
  category_id   uuid NOT NULL REFERENCES hcm_expense_categories(id),
  description   text NOT NULL,
  quantity      numeric(8,2),
  amount        numeric(20,2) NOT NULL CHECK (amount > 0),
  has_receipt   boolean NOT NULL DEFAULT false,
  receipt_ref   text
);
CREATE INDEX hcm_expense_lines_report_idx ON hcm_expense_lines (report_id);

-- Reports past the draft/rejected stage cannot change their lines.
CREATE FUNCTION hcm_expense_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT status FROM hcm_expense_reports WHERE id = COALESCE(OLD.report_id, NEW.report_id)) NOT IN ('draft', 'rejected') THEN
    RAISE EXCEPTION 'Lines of a submitted expense report cannot change';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER hcm_expense_lines_guard BEFORE UPDATE OR DELETE ON hcm_expense_lines FOR EACH ROW EXECUTE FUNCTION hcm_expense_lines_guard();

-- down
DROP TABLE hcm_expense_lines; DROP FUNCTION hcm_expense_lines_guard(); DROP TABLE hcm_expense_reports; DROP TABLE hcm_expense_categories;
ALTER TABLE hcm_payroll_settings DROP COLUMN reimbursable_payable_account_id;
