-- Rodic Consultants — Assignment 2: Contractor grievance redressal
-- PostgreSQL 16. All times stored as timestamptz; working-day logic is
-- computed in IST (Asia/Kolkata) by the application layer.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Sequence for human-readable grievance numbers (GRV-2026-0001, ...).
CREATE SEQUENCE IF NOT EXISTS grievance_seq START WITH 1;

-- ---------------------------------------------------------------- users
CREATE TABLE IF NOT EXISTS companies (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  -- Demo-only credential: sha256 of the password. Real deployments must
  -- use bcrypt/argon2 and a proper session store.
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('contractor','officer_l1','officer_l2','officer_l3','admin')),
  company_id    INTEGER REFERENCES companies(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

-- ------------------------------------------------------------- packages
CREATE TABLE IF NOT EXISTS packages (
  id            SERIAL PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,          -- e.g. PKG-1
  name          TEXT NOT NULL,                 -- e.g. NH-44 section
  chainage_from TEXT NOT NULL DEFAULT '0+000',
  chainage_to   TEXT NOT NULL DEFAULT '20+000',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS holidays (
  id         SERIAL PRIMARY KEY,
  day        DATE NOT NULL UNIQUE,             -- IST calendar date
  label      TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Routing table: category + package -> officer at each level.
-- New rows supersede old ones (effective_from); grievances snapshot the
-- officers resolved at creation, so later edits never move live cases.
CREATE TABLE IF NOT EXISTS routing_rules (
  id               SERIAL PRIMARY KEY,
  category         TEXT NOT NULL,
  package_id       INTEGER NOT NULL REFERENCES packages(id),
  level1_officer_id INTEGER REFERENCES users(id),
  level2_officer_id INTEGER REFERENCES users(id),
  level3_officer_id INTEGER REFERENCES users(id),
  effective_from   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by       INTEGER REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Defect 4: the same category + package + officer chain must not be
-- saved twice. NULLS NOT DISTINCT so a NULL level compares equal.
CREATE UNIQUE INDEX IF NOT EXISTS idx_routing_rules_unique_chain
  ON routing_rules (category, package_id, level1_officer_id, level2_officer_id, level3_officer_id)
  NULLS NOT DISTINCT;
CREATE INDEX IF NOT EXISTS idx_routing_rules_lookup ON routing_rules(category, package_id, effective_from DESC);

-- ----------------------------------------------------------- grievances
CREATE TABLE IF NOT EXISTS grievances (
  id                        SERIAL PRIMARY KEY,
  number                    TEXT NOT NULL UNIQUE,   -- GRV-2026-0001
  company_id                INTEGER NOT NULL REFERENCES companies(id),
  raised_by_id              INTEGER NOT NULL REFERENCES users(id),
  package_id                INTEGER NOT NULL REFERENCES packages(id),
  category                  TEXT NOT NULL CHECK (category IN (
    'payment_delay','rfi_inspection_delay','drawing_approval_delay',
    'land_site_hindrance','utility_shifting','extension_of_time','other')),
  subject                   TEXT NOT NULL,
  description               TEXT NOT NULL,
  amount_involved           NUMERIC(14,2),
  related_reference         TEXT,
  status                    TEXT NOT NULL DEFAULT 'Submitted' CHECK (status IN (
    'Submitted','Acknowledged','Under review','Awaiting contractor',
    'Resolved','Closed','Reopened')),
  level                     SMALLINT NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 3),
  breached                  BOOLEAN NOT NULL DEFAULT FALSE,
  -- Officer snapshot taken from the routing table at creation time.
  level1_officer_id         INTEGER REFERENCES users(id),
  level2_officer_id         INTEGER REFERENCES users(id),
  level3_officer_id         INTEGER REFERENCES users(id),
  current_officer_id        INTEGER REFERENCES users(id),
  -- SLA bookkeeping (deadlines are 18:00 IST on the computed day).
  submitted_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  sla_start_date            DATE NOT NULL,
  ack_deadline              TIMESTAMPTZ,
  acknowledged_at           TIMESTAMPTZ,
  resolve_deadline          TIMESTAMPTZ NOT NULL,
  original_resolve_deadline TIMESTAMPTZ NOT NULL,
  resolved_at               TIMESTAMPTZ,
  resolved_reply            TEXT,
  closed_at                 TIMESTAMPTZ,
  auto_closed               BOOLEAN NOT NULL DEFAULT FALSE,
  reopened_count            SMALLINT NOT NULL DEFAULT 0,
  -- Clock-pause bookkeeping.
  paused_at                 TIMESTAMPTZ,
  pause_start_date          DATE,
  total_paused_working_days INTEGER NOT NULL DEFAULT 0,
  linked_grievance_id       INTEGER REFERENCES grievances(id),
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_grievances_company ON grievances(company_id);
CREATE INDEX IF NOT EXISTS idx_grievances_status  ON grievances(status);
CREATE INDEX IF NOT EXISTS idx_grievances_officer ON grievances(current_officer_id);
CREATE INDEX IF NOT EXISTS idx_grievances_deadline ON grievances(resolve_deadline, ack_deadline);
-- Defect 8 (backend part): indexes for the filters the list, duplicate
-- check and dashboard actually use. The composite index serves the
-- duplicate lookup (company + package + category + submitted_at).
CREATE INDEX IF NOT EXISTS idx_grievances_package ON grievances(package_id);
CREATE INDEX IF NOT EXISTS idx_grievances_category ON grievances(category);
CREATE INDEX IF NOT EXISTS idx_grievances_raised_by ON grievances(raised_by_id);
CREATE INDEX IF NOT EXISTS idx_grievances_duplicate_lookup
  ON grievances(company_id, package_id, category, submitted_at DESC);

CREATE TABLE IF NOT EXISTS notes (
  id           SERIAL PRIMARY KEY,
  grievance_id INTEGER NOT NULL REFERENCES grievances(id) ON DELETE CASCADE,
  author_id    INTEGER NOT NULL REFERENCES users(id),
  body         TEXT NOT NULL,
  is_internal  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notes_grievance ON notes(grievance_id);

CREATE TABLE IF NOT EXISTS attachments (
  id           SERIAL PRIMARY KEY,
  grievance_id INTEGER NOT NULL REFERENCES grievances(id) ON DELETE CASCADE,
  uploader_id  INTEGER NOT NULL REFERENCES users(id),
  filename     TEXT NOT NULL,
  stored_name  TEXT NOT NULL,
  mime_type    TEXT,
  size_bytes   INTEGER,
  is_internal  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Escalations: one row per (grievance, from_level). The UNIQUE key is
-- what makes escalation exactly-once even if two server copies sweep.
CREATE TABLE IF NOT EXISTS escalations (
  id            SERIAL PRIMARY KEY,
  grievance_id  INTEGER NOT NULL REFERENCES grievances(id) ON DELETE CASCADE,
  from_level    SMALLINT NOT NULL,
  to_level      SMALLINT,               -- NULL when the grievance breaches at L3
  reason        TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (grievance_id, from_level)
);
CREATE INDEX IF NOT EXISTS idx_attachments_grievance ON attachments(grievance_id);
CREATE INDEX IF NOT EXISTS idx_escalations_grievance ON escalations(grievance_id);

-- Notifications outbox: one row per (recipient, channel). The `email`
-- rows are the email outbox — no real email is sent in this build.
CREATE TABLE IF NOT EXISTS notifications (
  id           SERIAL PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  grievance_id INTEGER REFERENCES grievances(id) ON DELETE SET NULL,
  kind         TEXT NOT NULL,
  channel      TEXT NOT NULL CHECK (channel IN ('email','in_app')),
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,
  is_read      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_notifications_grievance ON notifications(grievance_id);

-- Audit trail: append-only. A trigger blocks UPDATE/DELETE.
CREATE TABLE IF NOT EXISTS audit_log (
  id           SERIAL PRIMARY KEY,
  grievance_id INTEGER NOT NULL REFERENCES grievances(id) ON DELETE CASCADE,
  actor_id     INTEGER REFERENCES users(id),
  action       TEXT NOT NULL,
  field        TEXT,
  old_value    TEXT,
  new_value    TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_grievance ON audit_log(grievance_id, created_at);

CREATE OR REPLACE FUNCTION forbid_audit_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_no_update ON audit_log;
CREATE TRIGGER audit_log_no_update
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_audit_mutation();

-- Dev-mode test clock + misc settings.
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
