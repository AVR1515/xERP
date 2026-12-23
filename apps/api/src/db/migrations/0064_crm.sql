-- CRM: campaigns, leads, configurable pipeline stages, opportunities with stage history and activities (T12.1).
CREATE TABLE crm_campaigns (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id),
  code text NOT NULL, name text NOT NULL, channel text NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'web', 'event', 'social', 'print', 'referral', 'other')),
  budget numeric(18,2) NOT NULL DEFAULT 0 CHECK (budget >= 0), starts_on date, ends_on date,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'completed', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, code),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on)
);
CREATE TABLE crm_stages (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id),
  code text NOT NULL, name text NOT NULL, position integer NOT NULL, probability numeric(5,2) NOT NULL CHECK (probability >= 0 AND probability <= 100),
  kind text NOT NULL DEFAULT 'open' CHECK (kind IN ('open', 'won', 'lost')), UNIQUE (company_id, code)
);
CREATE TABLE crm_leads (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL,
  name text NOT NULL, company_name text, email text, phone text,
  source text NOT NULL DEFAULT 'other' CHECK (source IN ('web', 'referral', 'event', 'campaign', 'cold', 'other')),
  campaign_id uuid REFERENCES crm_campaigns(id), owner_id uuid REFERENCES iam_users(id),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'working', 'qualified', 'disqualified', 'converted')),
  score integer NOT NULL DEFAULT 0, notes text, disqualify_reason text,
  party_id uuid REFERENCES md_parties(id), opportunity_id uuid,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, number)
);
CREATE INDEX crm_leads_email_ix ON crm_leads (company_id, lower(email));
CREATE TABLE crm_opportunities (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL,
  name text NOT NULL, party_id uuid NOT NULL REFERENCES md_parties(id), lead_id uuid REFERENCES crm_leads(id), campaign_id uuid REFERENCES crm_campaigns(id),
  owner_id uuid REFERENCES iam_users(id), stage_id uuid NOT NULL REFERENCES crm_stages(id),
  amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (amount >= 0), expected_close date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'lost')), lost_reason text, closed_at timestamptz,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, number)
);
ALTER TABLE crm_leads ADD CONSTRAINT crm_leads_opp_fk FOREIGN KEY (opportunity_id) REFERENCES crm_opportunities(id);
CREATE TABLE crm_stage_history (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, opportunity_id uuid NOT NULL REFERENCES crm_opportunities(id), company_id uuid NOT NULL REFERENCES org_companies(id),
  from_stage_id uuid REFERENCES crm_stages(id), to_stage_id uuid NOT NULL REFERENCES crm_stages(id), amount numeric(18,2) NOT NULL, changed_by uuid, changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION crm_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'crm_stage_history is append-only'; END $$;
CREATE TRIGGER crm_history_no_change BEFORE UPDATE OR DELETE ON crm_stage_history FOR EACH ROW EXECUTE FUNCTION crm_history_guard();
CREATE TABLE crm_activities (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id),
  type text NOT NULL CHECK (type IN ('call', 'email', 'meeting', 'task', 'note')), subject text NOT NULL, notes text,
  due_date date, done boolean NOT NULL DEFAULT false, done_at timestamptz,
  lead_id uuid REFERENCES crm_leads(id), opportunity_id uuid REFERENCES crm_opportunities(id), owner_id uuid REFERENCES iam_users(id),
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (lead_id IS NOT NULL OR opportunity_id IS NOT NULL)
);
CREATE INDEX crm_activities_open_ix ON crm_activities (company_id, done, due_date);

-- down
DROP TABLE crm_activities; DROP TABLE crm_stage_history; DROP FUNCTION crm_history_guard(); ALTER TABLE crm_leads DROP CONSTRAINT crm_leads_opp_fk; DROP TABLE crm_opportunities; DROP TABLE crm_leads; DROP TABLE crm_stages; DROP TABLE crm_campaigns;
