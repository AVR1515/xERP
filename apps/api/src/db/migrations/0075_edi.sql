-- EDI (ANSI X12) trading partners and message log (T14.4).
CREATE TABLE edi_partners (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), party_id uuid NOT NULL REFERENCES md_parties(id), role text NOT NULL CHECK (role IN ('customer', 'supplier')),
  isa_qualifier text NOT NULL DEFAULT 'ZZ', isa_id text NOT NULL CHECK (isa_id ~ '^[A-Za-z0-9]{1,15}$'), our_qualifier text NOT NULL DEFAULT 'ZZ', our_id text NOT NULL CHECK (our_id ~ '^[A-Za-z0-9]{1,15}$'),
  doc_types text[] NOT NULL DEFAULT '{}', usage text NOT NULL DEFAULT 'T' CHECK (usage IN ('T', 'P')), active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, party_id), UNIQUE (company_id, isa_qualifier, isa_id)
);
CREATE TABLE edi_messages (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES org_companies(id), partner_id uuid NOT NULL REFERENCES edi_partners(id), direction text NOT NULL CHECK (direction IN ('in', 'out')),
  doc_type text NOT NULL CHECK (doc_type IN ('850', '810', '856', '997')), control_number integer NOT NULL, ref_type text, ref_id uuid, ref_number text,
  status text NOT NULL CHECK (status IN ('generated', 'acknowledged', 'rejected', 'received', 'processed', 'error')), payload text NOT NULL, detail jsonb, created_by uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX edi_messages_idx ON edi_messages (company_id, created_at DESC);
CREATE UNIQUE INDEX edi_messages_in_uq ON edi_messages (company_id, partner_id, doc_type, control_number) WHERE direction = 'in';
CREATE TABLE edi_counters (company_id uuid PRIMARY KEY REFERENCES org_companies(id), last_control integer NOT NULL DEFAULT 0);

-- down
DROP TABLE edi_counters; DROP TABLE edi_messages; DROP TABLE edi_partners;
