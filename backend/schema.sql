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
  -- bcrypt hash of the password (cost 12). The stored value is never a
  -- plaintext or SHA-256 hash — see the legacy-hash migration in
  -- backend/src/migrate.js.
  password_hash TEXT NOT NULL,
  -- Set by the legacy-hash migration for accounts whose old hash could
  -- not be upgraded in place; those accounts must change their password
  -- (POST /api/auth/change-password) before they can log in.
  password_reset_required BOOLEAN NOT NULL DEFAULT FALSE,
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

-- Variant D — officer leave table (3 Dec 2026). When variant D is active,
-- a grievance arriving or escalating while its officer is on leave goes
-- to the named alternate; the grievance keeps the rostered officer in its
-- levelN_officer_id snapshot and the alternate in current_officer_id, so
-- the history shows both names. Overlap is rejected by the admin route
-- (400), not by the DB — a range-overlap exclusion would need btree_gist.
-- The alternate must hold the same officer role (enforced by the route);
-- if the alternate is themselves on leave that day, routing falls back
-- to the rostered officer (one level only, no chains).
CREATE TABLE IF NOT EXISTS leave (
  id           SERIAL PRIMARY KEY,
  officer_id   INTEGER NOT NULL REFERENCES users(id),
  alternate_id INTEGER NOT NULL REFERENCES users(id),
  from_date    DATE NOT NULL,
  to_date      DATE NOT NULL,
  created_by   INTEGER REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (alternate_id <> officer_id),
  CHECK (from_date <= to_date)
);
CREATE INDEX IF NOT EXISTS idx_leave_officer_dates ON leave (officer_id, from_date, to_date);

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
-- Gap (c), closed 1 Dec 2026: `idempotency_key` makes notify()
-- exactly-once per key (partial unique index below); `status` /
-- `attempts` / `next_attempt_at` drive the bounded retry in
-- services/notifications.js. `in_app` rows are delivered at write time
-- (`sent`); `email` rows start `pending` until a sender marks them sent.
CREATE TABLE IF NOT EXISTS notifications (
  id           SERIAL PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  grievance_id INTEGER REFERENCES grievances(id) ON DELETE SET NULL,
  kind         TEXT NOT NULL,
  channel      TEXT NOT NULL CHECK (channel IN ('email','in_app')),
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,
  is_read      BOOLEAN NOT NULL DEFAULT FALSE,
  idempotency_key TEXT,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT,
  last_attempt_at TIMESTAMPTZ,
  next_attempt_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_notifications_grievance ON notifications(grievance_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_breached_once
  ON notifications (grievance_id, user_id, channel) WHERE kind = 'breached';
-- Idempotent upgrade path for databases created before 1 Dec 2026
-- (CREATE TABLE IF NOT EXISTS above does not add columns to an existing
-- table). These ALTERs MUST come before the indexes below, which
-- reference the new columns. Every statement here is safe to re-run
-- via `npm run migrate`.
-- Security (3 Dec 2026): flag for accounts whose pre-bcrypt password
-- hash could not be upgraded in place (see migrate.js).
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_required BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS last_error TEXT;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notifications_status_check') THEN
    ALTER TABLE notifications ADD CONSTRAINT notifications_status_check
      CHECK (status IN ('pending','sent','failed'));
  END IF;
END $$;
-- Idempotency-key index (gap c): one row per key, ever. Partial so
-- legacy rows without a key are unaffected.
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_idempotency_key
  ON notifications (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_outbox
  ON notifications (channel, status, next_attempt_at) WHERE channel = 'email';
-- in_app rows are delivered at write time, not queued.
UPDATE notifications SET status = 'sent' WHERE channel = 'in_app' AND status = 'pending';

-- Audit trail: append-only. A trigger blocks UPDATE/DELETE.
CREATE TABLE IF NOT EXISTS audit_log (
  id           SERIAL PRIMARY KEY,
  -- Fix pass 7: grievance_id is nullable — admin config changes (users,
  -- packages, routing rules) are audit rows too, and they belong to no
  -- grievance. Those rows carry scope='admin'; grievance rows keep
  -- scope='grievance'. The breach-once partial index still works: it only
  -- applies to action='breach', which always has a grievance.
  grievance_id INTEGER REFERENCES grievances(id) ON DELETE CASCADE,
  scope        TEXT NOT NULL DEFAULT 'grievance' CHECK (scope IN ('grievance', 'admin')),
  actor_id     INTEGER REFERENCES users(id),
  action       TEXT NOT NULL,
  field        TEXT,
  old_value    TEXT,
  new_value    TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Existing databases: relax the old NOT NULL constraint on grievance_id
-- and add the scope column (no-op on a fresh database, where the DDL
-- above already has them).
ALTER TABLE audit_log ALTER COLUMN grievance_id DROP NOT NULL;
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'grievance' CHECK (scope IN ('grievance', 'admin'));
CREATE INDEX IF NOT EXISTS idx_audit_grievance ON audit_log(grievance_id, created_at);

-- Breach idempotency at the database level (defect 5, 1 Dec 2026): one
-- breach audit entry per grievance, ever. The sweep's conditional UPDATE
-- (SET breached ... WHERE breached = FALSE) is the first guard; this
-- partial unique index is the backstop, so no code path — sweep, seed,
-- or a future admin tool — can record the same breach twice.
-- Note: a grievance that breaches, is resolved, reopens and breaches
-- again is still recorded once — the escalations claim
-- UNIQUE(grievance_id, from_level) already prevents the sweep from
-- recording a second breach, so the index matches the sweep's semantics.
CREATE UNIQUE INDEX IF NOT EXISTS idx_audit_breach_once
  ON audit_log (grievance_id) WHERE action = 'breach';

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

-- Contractor satisfaction rating at closure (stretch, 1 Dec 2026): the
-- raising contractor may rate a Closed grievance once, 1–5 stars, with an
-- optional comment. Kept on the grievance row; never mixed with internal
-- notes (it is the contractor's own feedback, visible to all roles).
ALTER TABLE grievances ADD COLUMN IF NOT EXISTS satisfaction_rating SMALLINT CHECK (satisfaction_rating BETWEEN 1 AND 5);
ALTER TABLE grievances ADD COLUMN IF NOT EXISTS satisfaction_comment TEXT;
ALTER TABLE grievances ADD COLUMN IF NOT EXISTS satisfaction_rated_at TIMESTAMPTZ;

-- Variant B (working-hours SLA, 3 Dec 2026): paused time is stored in
-- working hours as well as working days. NUMERIC because a pause can
-- end mid-hour (e.g. 1.5 h). Only written when variant B is active;
-- core mode keeps using total_paused_working_days.
ALTER TABLE grievances ADD COLUMN IF NOT EXISTS total_paused_working_hours NUMERIC NOT NULL DEFAULT 0;
