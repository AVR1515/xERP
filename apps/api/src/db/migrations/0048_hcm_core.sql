-- HCM core: positions, employees, contracts and the employment (job) history.
CREATE TABLE hcm_positions (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  code          text NOT NULL,
  title         text NOT NULL,
  department_id uuid REFERENCES org_departments(id),
  grade         text,
  headcount     integer NOT NULL DEFAULT 1 CHECK (headcount >= 0),
  min_salary    numeric(20,6) CHECK (min_salary >= 0),
  max_salary    numeric(20,6) CHECK (max_salary >= 0),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version       integer NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  CHECK (max_salary IS NULL OR min_salary IS NULL OR max_salary >= min_salary)
);
CREATE UNIQUE INDEX hcm_positions_code_uq ON hcm_positions (company_id, lower(code)) WHERE deleted_at IS NULL;

CREATE TABLE hcm_employees (
  id                uuid PRIMARY KEY,
  company_id        uuid NOT NULL REFERENCES org_companies(id),
  employee_number   text NOT NULL,
  first_name        text NOT NULL,
  middle_name       text,
  last_name         text NOT NULL,
  preferred_name    text,
  work_email        text,
  personal_email    text,
  phone             text,
  birth_date        date,
  ssn_enc           text,
  ssn_last4         text,
  ssn_hash          text,
  address_line1     text,
  address_line2     text,
  city              text,
  state             text,
  postal_code       text,
  country           text NOT NULL DEFAULT 'US',
  hire_date         date NOT NULL,
  original_hire_date date NOT NULL,
  termination_date  date,
  termination_type  text CHECK (termination_type IN ('voluntary', 'involuntary', 'retirement', 'end_of_contract', 'death')),
  termination_reason text,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'on_leave', 'terminated')),
  legal_entity_id   uuid REFERENCES org_legal_entities(id),
  branch_id         uuid REFERENCES org_branches(id),
  department_id     uuid REFERENCES org_departments(id),
  position_id       uuid REFERENCES hcm_positions(id),
  manager_id        uuid REFERENCES hcm_employees(id),
  user_id           uuid REFERENCES iam_users(id),
  version           integer NOT NULL DEFAULT 1,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  CHECK (manager_id IS NULL OR manager_id <> id),
  CHECK (termination_date IS NULL OR termination_date >= hire_date)
);
CREATE UNIQUE INDEX hcm_employees_number_uq ON hcm_employees (company_id, lower(employee_number)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX hcm_employees_ssn_uq ON hcm_employees (company_id, ssn_hash) WHERE ssn_hash IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX hcm_employees_user_uq ON hcm_employees (company_id, user_id) WHERE user_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX hcm_employees_manager_idx ON hcm_employees (manager_id);
CREATE INDEX hcm_employees_dept_idx ON hcm_employees (company_id, department_id);

CREATE TABLE hcm_contracts (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  employee_id    uuid NOT NULL REFERENCES hcm_employees(id),
  contract_type  text NOT NULL CHECK (contract_type IN ('indefinite', 'fixed_term', 'seasonal', 'internship')),
  employment_type text NOT NULL CHECK (employment_type IN ('full_time', 'part_time', 'temporary', 'seasonal', 'intern')),
  pay_type       text NOT NULL CHECK (pay_type IN ('salary', 'hourly')),
  base_amount    numeric(20,6) NOT NULL CHECK (base_amount >= 0),
  currency       text NOT NULL DEFAULT 'USD',
  pay_frequency  text NOT NULL CHECK (pay_frequency IN ('weekly', 'biweekly', 'semimonthly', 'monthly')),
  weekly_hours   numeric(5,2) NOT NULL DEFAULT 40 CHECK (weekly_hours > 0 AND weekly_hours <= 168),
  flsa_exempt    boolean NOT NULL DEFAULT false,
  start_date     date NOT NULL,
  end_date       date,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE UNIQUE INDEX hcm_contracts_one_active_uq ON hcm_contracts (employee_id) WHERE status = 'active';
CREATE INDEX hcm_contracts_employee_idx ON hcm_contracts (employee_id, start_date DESC);

CREATE TABLE hcm_job_history (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  employee_id    uuid NOT NULL REFERENCES hcm_employees(id),
  effective_date date NOT NULL,
  event_type     text NOT NULL CHECK (event_type IN ('hire', 'rehire', 'transfer', 'promotion', 'manager_change', 'status_change', 'contract', 'salary_change', 'termination')),
  changes        jsonb NOT NULL DEFAULT '{}',
  reason         text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hcm_job_history_employee_idx ON hcm_job_history (employee_id, effective_date, created_at);
-- The history is append-only.
CREATE FUNCTION hcm_job_history_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'hcm_job_history is append-only'; END $$;
CREATE TRIGGER hcm_job_history_no_change BEFORE UPDATE OR DELETE ON hcm_job_history FOR EACH ROW EXECUTE FUNCTION hcm_job_history_immutable();

-- down
DROP TRIGGER hcm_job_history_no_change ON hcm_job_history;
DROP FUNCTION hcm_job_history_immutable();
DROP TABLE hcm_job_history;
DROP TABLE hcm_contracts;
DROP TABLE hcm_employees;
DROP TABLE hcm_positions;
