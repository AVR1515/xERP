CREATE TABLE platform_tags (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES org_companies(id),
  name       text NOT NULL,
  color      text NOT NULL DEFAULT '#64748b',
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX platform_tags_name_uq ON platform_tags (company_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE platform_tag_links (
  tag_id      uuid NOT NULL REFERENCES platform_tags(id),
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  entity_type text NOT NULL,
  entity_id   uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tag_id, entity_type, entity_id)
);
CREATE INDEX platform_tag_links_entity_idx ON platform_tag_links (company_id, entity_type, entity_id);

CREATE TABLE platform_comments (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  entity_type text NOT NULL,
  entity_id   uuid NOT NULL,
  parent_id   uuid REFERENCES platform_comments(id),
  author_id   uuid NOT NULL REFERENCES iam_users(id),
  body        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  edited_at   timestamptz,
  deleted_at  timestamptz
);
CREATE INDEX platform_comments_entity_idx ON platform_comments (company_id, entity_type, entity_id, created_at);

CREATE TABLE platform_attachments (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES org_companies(id),
  entity_type  text NOT NULL,
  entity_id    uuid NOT NULL,
  filename     text NOT NULL,
  content_type text NOT NULL,
  size_bytes   bigint NOT NULL,
  sha256       char(64) NOT NULL,
  storage_key  text NOT NULL,
  uploaded_by  uuid NOT NULL REFERENCES iam_users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz
);
CREATE INDEX platform_attachments_entity_idx ON platform_attachments (company_id, entity_type, entity_id);

CREATE TABLE platform_notifications (
  id         uuid PRIMARY KEY,
  company_id uuid REFERENCES org_companies(id),
  user_id    uuid NOT NULL REFERENCES iam_users(id),
  type       text NOT NULL,
  title      text NOT NULL,
  body       text,
  link       text,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at    timestamptz
);
CREATE INDEX platform_notifications_user_idx ON platform_notifications (user_id, created_at DESC);

CREATE TABLE platform_email_outbox (
  id              uuid PRIMARY KEY,
  to_email        text NOT NULL,
  subject         text NOT NULL,
  body_text       text NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);
CREATE INDEX platform_email_outbox_due_idx ON platform_email_outbox (next_attempt_at) WHERE status = 'pending';

-- down
DROP TABLE platform_email_outbox;
DROP TABLE platform_notifications;
DROP TABLE platform_attachments;
DROP TABLE platform_comments;
DROP TABLE platform_tag_links;
DROP TABLE platform_tags;
