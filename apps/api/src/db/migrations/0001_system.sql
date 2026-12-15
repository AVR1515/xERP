-- Baseline: instance metadata used by health checks and the installer.
CREATE TABLE sys_instance (
  id          smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  created_at  timestamptz NOT NULL DEFAULT now(),
  version     text NOT NULL
);
INSERT INTO sys_instance (version) VALUES ('0.0.1');

-- down
DROP TABLE sys_instance;
