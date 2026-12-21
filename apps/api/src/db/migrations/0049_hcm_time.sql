-- HCM time: leave types with tenure-based accrual, an append-only leave ledger, leave requests, holidays, shifts and time entries.
CREATE TABLE hcm_leave_types (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  code           text NOT NULL,
  name           text NOT NULL,
  paid           boolean NOT NULL DEFAULT true,
  accrues        boolean NOT NULL DEFAULT true,
  max_balance    numeric(8,2) CHECK (max_balance >= 0),
  carryover_max  numeric(8,2) CHECK (carryover_max >= 0),
  allow_negative boolean NOT NULL DEFAULT false,
  requires_approval boolean NOT NULL DEFAULT true,
  waiting_months integer NOT NULL DEFAULT 0 CHECK (waiting_months >= 0),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX hcm_leave_types_code_uq ON hcm_leave_types (company_id, lower(code)) WHERE deleted_at IS NULL;

-- Hours earned per month, by completed months of service (the highest tier whose from_months is reached applies).
CREATE TABLE hcm_leave_tiers (
  leave_type_id  uuid NOT NULL REFERENCES hcm_leave_types(id),
  from_months    integer NOT NULL CHECK (from_months >= 0),
  hours_per_month numeric(8,4) NOT NULL CHECK (hours_per_month >= 0),
  PRIMARY KEY (leave_type_id, from_months)
);

CREATE TABLE hcm_leave_requests (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  employee_id   uuid NOT NULL REFERENCES hcm_employees(id),
  leave_type_id uuid NOT NULL REFERENCES hcm_leave_types(id),
  start_date    date NOT NULL,
  end_date      date NOT NULL,
  hours         numeric(8,2) NOT NULL CHECK (hours > 0),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  reason        text,
  requested_by  uuid,
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  version       integer NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE INDEX hcm_leave_requests_emp_idx ON hcm_leave_requests (employee_id, start_date);
CREATE INDEX hcm_leave_requests_status_idx ON hcm_leave_requests (company_id, status);

CREATE TABLE hcm_leave_ledger (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  employee_id   uuid NOT NULL REFERENCES hcm_employees(id),
  leave_type_id uuid NOT NULL REFERENCES hcm_leave_types(id),
  entry_date    date NOT NULL,
  hours         numeric(8,2) NOT NULL CHECK (hours <> 0),
  kind          text NOT NULL CHECK (kind IN ('accrual', 'request', 'reversal', 'adjustment', 'carryover', 'expiry')),
  accrual_month text,
  request_id    uuid REFERENCES hcm_leave_requests(id),
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hcm_leave_ledger_emp_idx ON hcm_leave_ledger (employee_id, leave_type_id, entry_date);
-- One accrual per employee, type and month: running the accrual twice cannot double-pay.
CREATE UNIQUE INDEX hcm_leave_ledger_accrual_uq ON hcm_leave_ledger (employee_id, leave_type_id, accrual_month) WHERE kind = 'accrual';
CREATE UNIQUE INDEX hcm_leave_ledger_request_uq ON hcm_leave_ledger (request_id) WHERE kind = 'request';
CREATE FUNCTION hcm_leave_ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'hcm_leave_ledger is append-only'; END $$;
CREATE TRIGGER hcm_leave_ledger_no_change BEFORE UPDATE OR DELETE ON hcm_leave_ledger FOR EACH ROW EXECUTE FUNCTION hcm_leave_ledger_immutable();

CREATE TABLE hcm_holidays (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  holiday_date date NOT NULL,
  name        text NOT NULL
);
CREATE UNIQUE INDEX hcm_holidays_uq ON hcm_holidays (company_id, holiday_date);

CREATE TABLE hcm_shifts (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  code          text NOT NULL,
  name          text NOT NULL,
  start_time    time NOT NULL,
  end_time      time NOT NULL,
  break_minutes integer NOT NULL DEFAULT 0 CHECK (break_minutes >= 0 AND break_minutes < 720),
  days          smallint[] NOT NULL DEFAULT '{1,2,3,4,5}',
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version       integer NOT NULL DEFAULT 1,
  deleted_at    timestamptz
);
CREATE UNIQUE INDEX hcm_shifts_code_uq ON hcm_shifts (company_id, lower(code)) WHERE deleted_at IS NULL;

CREATE TABLE hcm_shift_assignments (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  employee_id uuid NOT NULL REFERENCES hcm_employees(id),
  shift_id    uuid NOT NULL REFERENCES hcm_shifts(id),
  from_date   date NOT NULL,
  to_date     date,
  CHECK (to_date IS NULL OR to_date >= from_date)
);
CREATE INDEX hcm_shift_assignments_emp_idx ON hcm_shift_assignments (employee_id, from_date);

CREATE TABLE hcm_time_entries (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  employee_id   uuid NOT NULL REFERENCES hcm_employees(id),
  work_date     date NOT NULL,
  clock_in      timestamptz NOT NULL,
  clock_out     timestamptz,
  break_minutes integer NOT NULL DEFAULT 0 CHECK (break_minutes >= 0),
  source        text NOT NULL DEFAULT 'clock' CHECK (source IN ('clock', 'manual')),
  note          text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  CHECK (clock_out IS NULL OR clock_out > clock_in)
);
CREATE INDEX hcm_time_entries_emp_idx ON hcm_time_entries (employee_id, work_date);
-- At most one open (not clocked-out) entry per employee.
CREATE UNIQUE INDEX hcm_time_entries_open_uq ON hcm_time_entries (employee_id) WHERE clock_out IS NULL AND deleted_at IS NULL;

-- down
DROP TABLE hcm_time_entries;
DROP TABLE hcm_shift_assignments;
DROP TABLE hcm_shifts;
DROP TABLE hcm_holidays;
DROP TRIGGER hcm_leave_ledger_no_change ON hcm_leave_ledger;
DROP FUNCTION hcm_leave_ledger_immutable();
DROP TABLE hcm_leave_ledger;
DROP TABLE hcm_leave_requests;
DROP TABLE hcm_leave_tiers;
DROP TABLE hcm_leave_types;
