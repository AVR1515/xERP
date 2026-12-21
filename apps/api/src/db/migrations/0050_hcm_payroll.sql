-- Payroll (T9.3): tax configuration per company/year, employee tax profiles, pay runs and lines.
CREATE TABLE hcm_tax_years (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  tax_year    integer NOT NULL CHECK (tax_year BETWEEN 2000 AND 2100),
  config      jsonb NOT NULL,
  version     integer NOT NULL DEFAULT 1,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, tax_year)
);

CREATE TABLE hcm_tax_profiles (
  id                uuid PRIMARY KEY,
  company_id        uuid NOT NULL REFERENCES org_companies(id),
  employee_id       uuid NOT NULL REFERENCES hcm_employees(id),
  filing_status     text NOT NULL DEFAULT 'single' CHECK (filing_status IN ('single', 'married_joint', 'head_of_household')),
  multiple_jobs     boolean NOT NULL DEFAULT false,
  dependents_credit numeric(20,2) NOT NULL DEFAULT 0 CHECK (dependents_credit >= 0),
  other_income      numeric(20,2) NOT NULL DEFAULT 0 CHECK (other_income >= 0),
  deductions        numeric(20,2) NOT NULL DEFAULT 0 CHECK (deductions >= 0),
  extra_withholding numeric(20,2) NOT NULL DEFAULT 0 CHECK (extra_withholding >= 0),
  exempt            boolean NOT NULL DEFAULT false,
  state_extra       numeric(20,2) NOT NULL DEFAULT 0 CHECK (state_extra >= 0),
  pr_exemption      numeric(20,2) NOT NULL DEFAULT 0 CHECK (pr_exemption >= 0),
  chauffeur         boolean NOT NULL DEFAULT false,
  version           integer NOT NULL DEFAULT 1,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, employee_id)
);

CREATE TABLE hcm_pay_runs (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  run_number   text NOT NULL,
  frequency    text NOT NULL CHECK (frequency IN ('weekly', 'biweekly', 'semimonthly', 'monthly')),
  period_start date NOT NULL,
  period_end   date NOT NULL,
  pay_date     date NOT NULL,
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'void')),
  approved_by  uuid,
  approved_at  timestamptz,
  version      integer NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  UNIQUE (company_id, run_number)
);

CREATE TABLE hcm_pay_lines (
  id             uuid PRIMARY KEY,
  run_id         uuid NOT NULL REFERENCES hcm_pay_runs(id),
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  employee_id    uuid NOT NULL REFERENCES hcm_employees(id),
  region         text NOT NULL CHECK (region IN ('US', 'PR')),
  state          text,
  regular_hours  numeric(10,2),
  overtime_hours numeric(10,2),
  other_earnings numeric(20,2) NOT NULL DEFAULT 0,
  gross          numeric(20,2) NOT NULL,
  ytd_gross      numeric(20,2) NOT NULL DEFAULT 0,
  employee_taxes jsonb NOT NULL,
  employer_taxes jsonb NOT NULL,
  net            numeric(20,2) NOT NULL,
  warnings       jsonb NOT NULL DEFAULT '[]',
  version        integer NOT NULL DEFAULT 1,
  UNIQUE (run_id, employee_id)
);
CREATE INDEX hcm_pay_lines_emp_idx ON hcm_pay_lines (company_id, employee_id);

-- Lines of an approved run are immutable (corrections are made with a new run).
CREATE FUNCTION hcm_pay_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT status FROM hcm_pay_runs WHERE id = COALESCE(OLD.run_id, NEW.run_id)) = 'approved' THEN
    RAISE EXCEPTION 'Pay lines of an approved run cannot change';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER hcm_pay_lines_guard BEFORE UPDATE OR DELETE ON hcm_pay_lines FOR EACH ROW EXECUTE FUNCTION hcm_pay_lines_guard();

-- down
DROP TABLE hcm_pay_lines;
DROP FUNCTION hcm_pay_lines_guard();
DROP TABLE hcm_pay_runs;
DROP TABLE hcm_tax_profiles;
DROP TABLE hcm_tax_years;
