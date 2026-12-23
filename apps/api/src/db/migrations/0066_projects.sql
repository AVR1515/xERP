-- Projects: WBS tasks and milestones, resources with rates, time entries with approval, costs, budget tracking and invoicing (T12.3).
CREATE TABLE prj_resources (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), code text NOT NULL, name text NOT NULL,
  employee_id uuid REFERENCES hcm_employees(id), cost_rate numeric(12,2) NOT NULL DEFAULT 0 CHECK (cost_rate >= 0), bill_rate numeric(12,2) NOT NULL DEFAULT 0 CHECK (bill_rate >= 0),
  active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, code)
);
CREATE TABLE prj_projects (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL, name text NOT NULL,
  customer_id uuid REFERENCES md_parties(id), manager_id uuid REFERENCES iam_users(id),
  status text NOT NULL DEFAULT 'planning' CHECK (status IN ('planning', 'active', 'on_hold', 'completed', 'cancelled')),
  billing_type text NOT NULL DEFAULT 'time_materials' CHECK (billing_type IN ('fixed', 'time_materials', 'non_billable')),
  start_date date, end_date date, budget_hours numeric(12,2) NOT NULL DEFAULT 0, budget_cost numeric(18,2) NOT NULL DEFAULT 0, contract_value numeric(18,2) NOT NULL DEFAULT 0,
  revenue_account_id uuid REFERENCES gl_accounts(id), description text, created_by uuid, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number), CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);
CREATE TABLE prj_invoices (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), project_id uuid NOT NULL REFERENCES prj_projects(id),
  ar_document_id uuid NOT NULL, kind text NOT NULL CHECK (kind IN ('time', 'milestone')), amount numeric(18,2) NOT NULL, created_by uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE prj_tasks (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), project_id uuid NOT NULL REFERENCES prj_projects(id),
  parent_id uuid REFERENCES prj_tasks(id), wbs text NOT NULL, name text NOT NULL, kind text NOT NULL DEFAULT 'task' CHECK (kind IN ('task', 'milestone')),
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'done')), progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  planned_hours numeric(10,2) NOT NULL DEFAULT 0 CHECK (planned_hours >= 0), resource_id uuid REFERENCES prj_resources(id), due_date date,
  billing_amount numeric(18,2) CHECK (billing_amount IS NULL OR billing_amount > 0), billed_invoice_id uuid REFERENCES prj_invoices(id),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (project_id, wbs)
);
CREATE TABLE prj_time_entries (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), project_id uuid NOT NULL REFERENCES prj_projects(id), task_id uuid NOT NULL REFERENCES prj_tasks(id),
  resource_id uuid NOT NULL REFERENCES prj_resources(id), work_date date NOT NULL, hours numeric(5,2) NOT NULL CHECK (hours > 0 AND hours <= 24), description text,
  billable boolean NOT NULL DEFAULT true, cost_rate numeric(12,2) NOT NULL, bill_rate numeric(12,2) NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'invoiced')), reject_reason text,
  approved_by uuid, approved_at timestamptz, invoice_id uuid REFERENCES prj_invoices(id), created_by uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX prj_time_project_ix ON prj_time_entries (company_id, project_id, status);
CREATE INDEX prj_time_resource_ix ON prj_time_entries (resource_id, work_date);
CREATE TABLE prj_costs (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), project_id uuid NOT NULL REFERENCES prj_projects(id),
  cost_date date NOT NULL, description text NOT NULL, amount numeric(18,2) NOT NULL CHECK (amount > 0), billable boolean NOT NULL DEFAULT false,
  invoice_id uuid REFERENCES prj_invoices(id), created_by uuid, created_at timestamptz NOT NULL DEFAULT now()
);

-- down
DROP TABLE prj_costs; DROP TABLE prj_time_entries; DROP TABLE prj_tasks; DROP TABLE prj_invoices; DROP TABLE prj_projects; DROP TABLE prj_resources;
