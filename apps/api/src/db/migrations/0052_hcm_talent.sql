-- Talent (T9.5): recruiting, onboarding, performance and training.
CREATE TABLE hcm_requisitions (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  number        text NOT NULL,
  title         text NOT NULL,
  position_id   uuid REFERENCES hcm_positions(id),
  department_id uuid REFERENCES org_departments(id),
  manager_id    uuid REFERENCES hcm_employees(id),
  openings      integer NOT NULL DEFAULT 1 CHECK (openings > 0),
  description   text,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'filled', 'closed')),
  opened_at     timestamptz,
  closed_at     timestamptz,
  version       integer NOT NULL DEFAULT 1,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);
CREATE TABLE hcm_candidates (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  first_name  text NOT NULL,
  last_name   text NOT NULL,
  email       text,
  phone       text,
  source      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX hcm_candidates_email_uq ON hcm_candidates (company_id, lower(email)) WHERE email IS NOT NULL;
CREATE TABLE hcm_applications (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  requisition_id uuid NOT NULL REFERENCES hcm_requisitions(id),
  candidate_id   uuid NOT NULL REFERENCES hcm_candidates(id),
  stage          text NOT NULL DEFAULT 'applied' CHECK (stage IN ('applied', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn')),
  rating         integer CHECK (rating BETWEEN 1 AND 5),
  notes          text,
  employee_id    uuid REFERENCES hcm_employees(id),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (requisition_id, candidate_id)
);
CREATE TABLE hcm_application_events (
  id             uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES hcm_applications(id),
  from_stage     text,
  to_stage       text NOT NULL,
  note           text,
  actor          uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE hcm_onboarding_templates (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  name        text NOT NULL,
  tasks       jsonb NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX hcm_onboarding_templates_name_uq ON hcm_onboarding_templates (company_id, lower(name));
CREATE TABLE hcm_onboarding_tasks (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES org_companies(id),
  employee_id   uuid NOT NULL REFERENCES hcm_employees(id),
  title         text NOT NULL,
  assignee_role text NOT NULL CHECK (assignee_role IN ('hr', 'manager', 'employee', 'it')),
  due_date      date NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'skipped')),
  completed_by  uuid,
  completed_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hcm_onboarding_tasks_emp_idx ON hcm_onboarding_tasks (company_id, employee_id);

CREATE TABLE hcm_review_cycles (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  name        text NOT NULL,
  start_date  date NOT NULL,
  end_date    date NOT NULL,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'closed')),
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE UNIQUE INDEX hcm_review_cycles_name_uq ON hcm_review_cycles (company_id, lower(name));
CREATE TABLE hcm_reviews (
  id               uuid PRIMARY KEY,
  company_id       uuid NOT NULL REFERENCES org_companies(id),
  cycle_id         uuid NOT NULL REFERENCES hcm_review_cycles(id),
  employee_id      uuid NOT NULL REFERENCES hcm_employees(id),
  reviewer_id      uuid REFERENCES hcm_employees(id),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'self_done', 'completed')),
  self_rating      integer CHECK (self_rating BETWEEN 1 AND 5),
  self_comments    text,
  manager_rating   integer CHECK (manager_rating BETWEEN 1 AND 5),
  manager_comments text,
  completed_at     timestamptz,
  version          integer NOT NULL DEFAULT 1,
  UNIQUE (cycle_id, employee_id)
);
CREATE TABLE hcm_goals (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  cycle_id    uuid NOT NULL REFERENCES hcm_review_cycles(id),
  employee_id uuid NOT NULL REFERENCES hcm_employees(id),
  title       text NOT NULL,
  weight      integer NOT NULL DEFAULT 1 CHECK (weight BETWEEN 1 AND 100),
  progress    integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE hcm_courses (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  code            text NOT NULL,
  name            text NOT NULL,
  hours           numeric(6,2) NOT NULL DEFAULT 0 CHECK (hours >= 0),
  mandatory       boolean NOT NULL DEFAULT false,
  validity_months integer CHECK (validity_months > 0),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX hcm_courses_code_uq ON hcm_courses (company_id, lower(code));
CREATE TABLE hcm_training_records (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  employee_id    uuid NOT NULL REFERENCES hcm_employees(id),
  course_id      uuid NOT NULL REFERENCES hcm_courses(id),
  completed_date date NOT NULL,
  expires_on     date,
  score          numeric(5,2) CHECK (score BETWEEN 0 AND 100),
  note           text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hcm_training_records_emp_idx ON hcm_training_records (company_id, employee_id, course_id);

-- Stage history and completed reviews are immutable.
CREATE FUNCTION hcm_talent_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'hcm_reviews' THEN
    IF OLD.status = 'completed' THEN RAISE EXCEPTION 'Completed reviews cannot change'; END IF;
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
CREATE TRIGGER hcm_application_events_immutable BEFORE UPDATE OR DELETE ON hcm_application_events FOR EACH ROW EXECUTE FUNCTION hcm_talent_immutable();
CREATE TRIGGER hcm_training_records_immutable BEFORE UPDATE OR DELETE ON hcm_training_records FOR EACH ROW EXECUTE FUNCTION hcm_talent_immutable();
CREATE TRIGGER hcm_reviews_immutable BEFORE UPDATE OR DELETE ON hcm_reviews FOR EACH ROW EXECUTE FUNCTION hcm_talent_immutable();

-- down
DROP TABLE hcm_training_records; DROP TABLE hcm_courses; DROP TABLE hcm_goals; DROP TABLE hcm_reviews; DROP TABLE hcm_review_cycles;
DROP TABLE hcm_onboarding_tasks; DROP TABLE hcm_onboarding_templates; DROP TABLE hcm_application_events; DROP TABLE hcm_applications; DROP TABLE hcm_candidates; DROP TABLE hcm_requisitions;
DROP FUNCTION hcm_talent_immutable();
