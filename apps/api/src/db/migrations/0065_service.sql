-- Customer service: SLA policies, tickets with comments, knowledge base and warranties (T12.2).
CREATE TABLE svc_sla_policies (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), name text NOT NULL, is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, name)
);
CREATE UNIQUE INDEX svc_sla_default_uq ON svc_sla_policies (company_id) WHERE is_default;
CREATE TABLE svc_sla_targets (
  policy_id uuid NOT NULL REFERENCES svc_sla_policies(id), priority text NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  response_minutes integer NOT NULL CHECK (response_minutes > 0), resolve_minutes integer NOT NULL CHECK (resolve_minutes >= response_minutes),
  PRIMARY KEY (policy_id, priority)
);
CREATE TABLE svc_warranties (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL,
  party_id uuid NOT NULL REFERENCES md_parties(id), product_id uuid NOT NULL REFERENCES md_products(id), serial_no text,
  starts_on date NOT NULL, months integer NOT NULL CHECK (months BETWEEN 1 AND 120), ends_on date NOT NULL, terms text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')), void_reason text,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, number)
);
CREATE INDEX svc_warranties_serial_ix ON svc_warranties (company_id, lower(serial_no));
CREATE TABLE svc_tickets (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL,
  subject text NOT NULL, description text, party_id uuid NOT NULL REFERENCES md_parties(id), contact_email text,
  product_id uuid REFERENCES md_products(id), warranty_id uuid REFERENCES svc_warranties(id), in_warranty boolean NOT NULL DEFAULT false,
  category text, channel text NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'phone', 'web', 'chat', 'in_person')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'open', 'waiting_customer', 'resolved', 'closed')),
  assignee_id uuid REFERENCES iam_users(id), policy_id uuid NOT NULL REFERENCES svc_sla_policies(id),
  response_due_at timestamptz NOT NULL, resolve_due_at timestamptz NOT NULL, paused_total_minutes integer NOT NULL DEFAULT 0, paused_at timestamptz,
  first_response_at timestamptz, resolved_at timestamptz, closed_at timestamptz, resolution text, article_id uuid,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, number)
);
CREATE INDEX svc_tickets_status_ix ON svc_tickets (company_id, status, priority);
CREATE TABLE svc_ticket_comments (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, ticket_id uuid NOT NULL REFERENCES svc_tickets(id), company_id uuid NOT NULL REFERENCES org_companies(id),
  body text NOT NULL, internal boolean NOT NULL DEFAULT false, author_id uuid, author_name text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION svc_comments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'svc_ticket_comments is append-only'; END $$;
CREATE TRIGGER svc_comments_no_change BEFORE UPDATE OR DELETE ON svc_ticket_comments FOR EACH ROW EXECUTE FUNCTION svc_comments_guard();
CREATE TABLE svc_articles (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), number text NOT NULL, title text NOT NULL, body text NOT NULL, category text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')), views integer NOT NULL DEFAULT 0, helpful integer NOT NULL DEFAULT 0, not_helpful integer NOT NULL DEFAULT 0,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, number)
);
ALTER TABLE svc_tickets ADD CONSTRAINT svc_tickets_article_fk FOREIGN KEY (article_id) REFERENCES svc_articles(id);

-- down
ALTER TABLE svc_tickets DROP CONSTRAINT svc_tickets_article_fk; DROP TABLE svc_articles; DROP TABLE svc_ticket_comments; DROP FUNCTION svc_comments_guard(); DROP TABLE svc_tickets; DROP TABLE svc_warranties; DROP TABLE svc_sla_targets; DROP TABLE svc_sla_policies;
