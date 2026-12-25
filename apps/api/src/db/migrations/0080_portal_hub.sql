CREATE TABLE portal_invitations (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  kind        text NOT NULL CHECK (kind IN ('customer', 'supplier')),
  party_id    uuid NOT NULL REFERENCES md_parties(id),
  email       text NOT NULL,
  full_name   text NOT NULL,
  token_hash  text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at  timestamptz,
  user_id     uuid REFERENCES iam_users(id),
  created_by  uuid REFERENCES iam_users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX portal_invitations_company_idx ON portal_invitations (company_id, created_at DESC);

CREATE TABLE portal_threads (
  id              uuid PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES org_companies(id),
  party_id        uuid NOT NULL REFERENCES md_parties(id),
  kind            text NOT NULL CHECK (kind IN ('customer', 'supplier')),
  subject         text NOT NULL,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_by      uuid NOT NULL REFERENCES iam_users(id),
  last_message_at timestamptz NOT NULL DEFAULT now(),
  last_side       text NOT NULL DEFAULT 'portal',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX portal_threads_party_idx ON portal_threads (company_id, party_id, last_message_at DESC);
CREATE TABLE portal_messages (
  id             uuid PRIMARY KEY,
  thread_id      uuid NOT NULL REFERENCES portal_threads(id) ON DELETE CASCADE,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  author_user_id uuid NOT NULL REFERENCES iam_users(id),
  author_side    text NOT NULL CHECK (author_side IN ('portal', 'staff')),
  body           text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX portal_messages_thread_idx ON portal_messages (thread_id, created_at);

-- down
DROP TABLE portal_messages;
DROP TABLE portal_threads;
DROP TABLE portal_invitations;
