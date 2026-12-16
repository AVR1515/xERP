CREATE TABLE proc_vendor_ratings (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  vendor_id   uuid NOT NULL REFERENCES md_parties(id),
  rated_on    date NOT NULL,
  quality     smallint NOT NULL CHECK (quality BETWEEN 1 AND 5),
  delivery    smallint NOT NULL CHECK (delivery BETWEEN 1 AND 5),
  price       smallint NOT NULL CHECK (price BETWEEN 1 AND 5),
  service     smallint NOT NULL CHECK (service BETWEEN 1 AND 5),
  comment     text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX proc_vendor_ratings_vendor_ix ON proc_vendor_ratings (company_id, vendor_id, rated_on);

CREATE TABLE proc_portal_users (
  company_id  uuid NOT NULL REFERENCES org_companies(id),
  user_id     uuid NOT NULL,
  vendor_id   uuid NOT NULL REFERENCES md_parties(id),
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id)
);
CREATE INDEX proc_portal_users_vendor_ix ON proc_portal_users (company_id, vendor_id);

CREATE TABLE proc_po_acks (
  po_id          uuid PRIMARY KEY REFERENCES proc_purchase_orders(id) ON DELETE CASCADE,
  company_id     uuid NOT NULL REFERENCES org_companies(id),
  status         text NOT NULL CHECK (status IN ('accepted', 'rejected')),
  promised_date  date,
  note           text,
  acked_by       uuid,
  acked_at       timestamptz NOT NULL DEFAULT now()
);

-- down
DROP TABLE proc_po_acks;
DROP TABLE proc_portal_users;
DROP TABLE proc_vendor_ratings;
