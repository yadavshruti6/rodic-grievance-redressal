# Rodic Consultants — Contractor Grievance Redressal Portal

**Case Study — Assignment 2 (Full Stack Developer), Rodic Consultants.**
Built by **Shruti Yadav** (B.Tech ECE, IIIT Kota, 2027).

A complete web portal where contractors raise grievances against road packages,
officers resolve them against a working-day SLA, and the system escalates
automatically when a deadline passes — with a test clock so the panel can watch
an escalation happen in minutes instead of days.

> **Demo data:** every company, package, officer and grievance in the seed data
> is clearly-labelled sample data for the case-study evaluation. No real
> contractor or project data is included.

## How it was built

This project came together in a single focused build session — one overnight
shift, start to finish. The brief landed in the evening; by the next morning
there was a working portal, 137 backend + 46 frontend tests passing (after the
3 Dec 2026 redesign and full-brief hardening; 21 at first build), and a deployment plan. That pace
was only possible because the hard part was done first: before writing any UI,
the SLA rules were pinned down on paper — what counts as a working day, when
the clock starts, when it pauses, and exactly what "escalate" means. The
frontend came last, once the API could already prove every rule with a test.

It is not a perfect product, and it does not pretend to be one. The auth is
demo-grade, there is no real email, and the hosted deployment is live (see
below) on free-tier hosting, so the first request after idle can be slow.
What it does do, it does honestly: every number on the dashboard is
computed from the database, every deadline is produced by the same code the
tests exercise, and every rule in the assignment maps to something you can
click, break, and verify.

## Challenges faced — and how each was solved

The working-day calendar was the first real fight. "Two working days" sounds
simple until you write it down: Sundays are out, but so are the second and
fourth Saturdays, plus a holiday list that lives in the database and can change.
And a grievance raised at 17:00 on a Friday is not the same as one raised at
19:00 — after 18:00, the clock has to start on the next working day, which
itself might be a holiday. The fix was to stop thinking in calendar days
entirely: one small pure function, `addWorkingDays`, walks forward one day at a
time and asks "is this a working day?" for each step, and everything else —
deadlines, ageing, pauses — is built on top of it. Because it is pure, it could
be unit-tested with dozens of edge cases, including a Monday holiday landing
right after a weekend.

The clock pause was the second fight, and it was subtler than it looked. When
an officer asks the contractor for information, the deadline has to move
forward by exactly the working days spent waiting — no more, no less — and the
original deadline has to survive so the panel can see what moved and why.
Early on, the pause math double-counted: the resume step shifted the deadline,
and then a later escalation read the shifted deadline as if it were the
original. The answer was to store both dates separately — `resolve_deadline`
and `original_resolve_deadline` — and to record `total_paused_working_days` as
its own column, so the shift is a visible, auditable fact rather than a silent
recalculation.

Escalation idempotency was the third, and the one that mattered most for trust.
The sweeper runs every 60 seconds and again on boot, so the same overdue
grievance is seen many times — and if two copies of the server ever run, both
see it at once. Escalating twice would be worse than not escalating at all,
because it would corrupt the audit trail. So the sweep takes a PostgreSQL
advisory lock first, and each escalation row is unique per grievance and level.
The test for this is deliberately boring: run the sweep twice and count the
rows. Twice, the count stayed exactly the same.

The last challenge was privacy, and it was a design decision more than a bug.
It is tempting to hide internal notes with CSS and call it done — but a
contractor who opens the network tab would see everything. So the filtering
happens on the server, in the serializer, on every single response, and the
download route re-checks ownership and the internal flag before serving a
single byte. While verifying this, the build caught a real hole of its own:
uploaded files had been served from a public static folder, and the upload
directory the code used did not match the one the seed data wrote to — so
seeded attachments 404'd for officers. Both were fixed, and the check is now
part of the routine verification: contractor gets 403, officer gets 200, every
time.

None of these were solved by being clever. They were solved by writing the
rule down, writing a test that states it plainly, and running that test until
it passed — then checking it again against the live server.

## Why Assignment 2

The assignment offered four case studies. I chose **(2) Contractor grievance
redressal with SLA and escalation** because:

- It is **web** (the brief allows web for assignments 2–4) and fits the stack I
  know best: React + Node.js/Express + PostgreSQL.
- It is the **most testable**: the SLA rules (working days, holidays,
  after-18:00, clock pauses) and the escalation engine are pure logic with
  exact expected outputs — a panel can verify them live.
- It is the **most complete product**: routing, SLA, escalation, privacy,
  duplicates, notifications, dashboard, audit trail — every requirement maps
  to a visible screen and an automated test.
- Assignment 1 needs a mobile app + APK (Android is outside my stack);
  Assignment 3 needs RAG over 25 PDFs I do not have; Assignment 4 is
  largely a subset of the workflow engine built here.

## Quick start

### One command (Docker)

```bash
docker compose up --build
```

- Web app: <http://localhost:8080>
- API: <http://localhost:4000/api/health>
- PostgreSQL 16 on `localhost:5432` (user/password/db: `rodic`)

The API container applies the schema and seeds demo data on first boot
(`SEED_ON_BOOT=true` in `docker-compose.yml` — first boot only; seeding
resets the demo tables, so never enable it on a database with real data).

> **Docker status (3 Dec 2026, honest):** `docker compose up --build`
> end-to-end is **not yet verified** — it could not run on the build VM.
> The daemon there starts only with
> `--bridge=none --iptables=false --storage-driver=vfs`, and even then no
> container can start: the VM has no `CAP_NET_ADMIN` (bridge creation and
> iptables both fail with "Operation not permitted") and joining a
> namespace with `setns` is blocked (`nsenter` into a freshly created
> namespace fails the same way, and `docker run` fails in runc with
> "join container mntns: setns: operation not permitted"). Run it on a
> normal Docker host instead. What *was* verified on 3 Dec 2026, natively
> via the local run below against a scratch database: the schema migrates
> and seeds on boot (10 users, 8 grievances), all demo logins work, and
> the test-clock escalation runs L1→L2→L3→Breached with exactly one
> escalation row per level and nothing duplicated across two sweeps after
> an API restart. `docker-compose.yml` itself is syntax-validated
> (`docker compose config` passes) and documents the worker decision:
> the `api` process is the worker (in-process 60 s scheduler + boot
> sweep), so there is no separate worker service.

### Hosted deployment — live

- **Live app:** <https://rodic-grievance-redressal.vercel.app/>
- **Live API:** <https://rodic-grievance-redressal.onrender.com> (health check:
  <https://rodic-grievance-redressal.onrender.com/api/health>)
- **Source:** <https://github.com/yadavshruti6/rodic-grievance-redressal>
  (branch `main`)

The frontend is deployed on Vercel (root `frontend/`, `VITE_API_URL` set to
the Render API URL) and the backend on Render Free (Web Service, `npm start`,
`DATABASE_URL` from Render Postgres Free). The demo logins below work on the
live app.

> **Live-deployment notes (please read before evaluating):**
>
> - **Cold start:** the Render free instance spins down after inactivity, so
>   the first request after idle can take ~50 s or more. If the login seems
>   stuck, wait and retry — the app itself is up.
> - **Free database expiry:** the free Render Postgres database expires
>   **Dec 30, 2026**. After that date the live app needs a fresh database
>   (re-run `npm run setup` against it) or it will stop responding.
> - **Boot-time migrations (fix pass 8):** the server applies
>   `backend/schema.sql` idempotently on every boot (`src/index.js` calls
>   `runMigrations()` before it listens), so a deploy that changes the
>   schema heals the database by itself — no manual `npm run migrate` on
>   the host. This fixed a live failure where fix pass 7's `audit_log.scope`
>   column never reached the Render database and the whole Admin section
>   went blank. If the migration fails, the server refuses to start
>   instead of serving against a stale schema.
> - **Demo accounts:** every demo account uses the password `rodic123`,
>   published in this README for evaluation. In a production build the
>   sign-in screen shows **no demo accounts and no demo password** (gated
>   to dev/localhost); type the credentials from this README instead.
>   Change these passwords before any real use; the demo-user list endpoint
>   (`GET /api/auth/demo-users`) returns 404 in production.
> - **Demo data:** every company, package, officer and grievance in the seed
>   data is clearly-labelled sample data for the case-study evaluation. No
>   real contractor or project data is included.

### Local run (verified)

```bash
# 1. PostgreSQL 16, database + user `rodic` (password `rodic`)
createdb rodic

# 2. Backend — http://localhost:4000
cd backend
npm ci
npm run setup        # migrate + seed demo data
npm start            # or: npm run dev (watch mode) — also applies
                     # pending schema migrations on boot (fix pass 8)

# 3. Frontend — http://localhost:5173
cd ../frontend
npm ci
npm run dev          # /api is proxied to :4000
npm run build        # production build -> frontend/dist
```

Environment variables (see `backend/.env.example` and
`frontend/.env.example`):

| Variable | Where | Default | Notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | backend | `postgres://rodic:rodic@127.0.0.1:5432/rodic` | PostgreSQL connection (required in production — the server refuses to start without it) |
| `PORT` | backend | `4000` | API port |
| `NODE_ENV` | backend | `development` | `development` = demo mode (demo-user list + test clock). `production` = demo-user list disabled, test clock ignored, real time only |
| `CORS_ORIGINS` | backend | `http://localhost:5173,http://localhost:8080` + production Vercel origin | Comma-separated exact origins; anything else is rejected |
| `CRON_SECRET` | backend | _(none)_ | Long random value; required for the unattended sweep caller (`POST /api/admin/sweep`). Compared in constant time |
| `RODIC_VARIANT` | backend | _(none)_ | `A`, `B`, `C` or `D` to activate one variant; empty = core rules only |
| `SEED_ON_BOOT` | backend (Docker) | `false` | `true` seeds demo data on first boot only — never enable on a database with real data |
| `VITE_API_URL` | frontend | _(empty)_ | Leave empty for local dev / Docker (proxied). Set to the deployed API URL for hosted frontends — live value: `https://rodic-grievance-redressal.onrender.com` |

## Demo logins

Every demo account uses the password **`rodic123`**. In dev/Docker, click any
account on the sign-in screen to fill it in; in a production build the
demo list is hidden (see Security design) and the credentials below must
be typed in.

| Role | Who | Email |
| --- | --- | --- |
| Admin | Anita Deshmukh | `admin@rodic.demo` |
| Officer L1 | Rajesh Kumar / Meera Nair / Arjun Singh | `rajesh@rodic.demo` … |
| Officer L2 | Vikram Malhotra / Sunita Rao | `vikram@rodic.demo` … |
| Officer L3 | Devendra Prasad | `devendra@rodic.demo` |
| Contractor | Rohan Shakti (Shakti Constructions) | `rohan@shakti.demo` |
| Contractor | Kavita Narmada (Narmada Infra) | `kavita@narmada.demo` |
| Contractor | Imran Vindhya (Vindhya Roadways LLP) | `imran@vindhya.demo` |

> Change these passwords before any real use. The demo-user list endpoint
> (`GET /api/auth/demo-users`) returns 404 in production.

## What it does — the 10 core requirements

| # | Requirement | Where it lives |
| --- | --- | --- |
| 1 | **Routing table** — category + package → officer per level; admin-editable; changes apply only to new grievances | Admin → Routing rules; `routing_rules` table; grievance stores a snapshot of its three officers at creation |
| 2 | **Working-day SLA (IST)** — L1 acknowledge 2 working days, resolve 7; L2/L3 5 each; skip Sundays, 2nd + 4th Saturdays, DB holidays; raised after 18:00 counts from next working day | `backend/src/workingDays.js`, `backend/src/services/sla.js`; shown on every grievance detail |
| 3 | **Clock pause** while Awaiting contractor; deadline moves forward by paused working days; original + current deadline both shown | Status route (`grievances.js`); `total_paused_working_days`; detail screen |
| 4 | **Automatic escalation** L1→L2→L3→Breached; runs every 60 s and on boot with no one opening the app; survives restart; never escalates twice even with two servers | `backend/src/services/escalation.js` — PostgreSQL advisory lock + `UNIQUE(grievance_id, from_level)` |
| 5 | **Test clock** — admin screen sets server time in dev mode; all deadlines and escalations use it | Admin → Test clock; `backend/src/clock.js` (disabled in production) |
| 6 | **Private notes + internal attachments never visible to contractors** — any screen, API or export | Server-side filtering in every serializer + download route (contractor gets 403, even with a direct URL); uploads are never served statically |
| 7 | **Duplicate detection** — same company + package + category + similar subject within 30 days → show the earlier one, allow linking | `backend/src/services/duplicates.js`; warning on the raise form; `linked_grievance_id` |
| 8 | **Notifications outbox** (email + in-app) on every status change / escalation; Notifications screen | `notifications` table; `GET /api/notifications`; no real email is sent |
| 9 | **Dashboard** — open by level/category, ageing buckets 0–7 / 8–15 / 16–30 / 30+ working days, breach rate per officer, avg resolution time (working days) | Dashboard screen (charts + click-through filters); `GET /api/dashboard` |
| 10 | **Audit trail** — who / what / old / new / when, immutable + automated tests for the working-day calculator and escalation | `audit_log` table with a trigger that blocks UPDATE/DELETE; `backend/tests/` |

**Status flow:** Submitted → Acknowledged → Under review ⇄ Awaiting contractor →
Resolved → Closed (contractor accepts) or Reopened (dispute within 10 working
days). Resolved with no reply for 10 working days auto-closes. **Categories:**
payment delay, RFI/inspection delay, drawing approval delay, land/site
hindrance, utility shifting, extension of time, other. Contractors see only
their own company's grievances.

## Architecture

```
┌────────────────────┐   REST + JSON   ┌────────────────────┐
│ React (Vite) SPA   │ ──────────────▶ │ Express API :4000  │
│ frontend/          │  Bearer token   │ backend/src/       │
└────────────────────┘                 │  routes/ (auth,    │
                                       │   grievances,      │
                                       │   admin, dashboard,│
                                       │   notifications)   │
                                       │  services/ (sla,   │
                                       │   escalation,      │
                                       │   duplicates)      │
                                       │  workingDays.js    │
                                       │  clock.js (test)   │
                                       └──────┬─────────────┘
                                              │ pg
                                       ┌──────▼─────────────┐
                                       │ PostgreSQL 16      │
                                       │ schema.sql         │
                                       └────────────────────┘
```

- **Auth:** email + password (bcrypt, cost 12; the old unsalted SHA-256
  fallback is deleted — a boot migration re-hashes the seeded demo
  password to bcrypt and flags any other legacy hash for a forced reset),
  DB-backed session tokens (only the SHA-256 of the token is stored, never
  the raw token), role-based access (`admin`, `officer_l1/l2/l3`,
  `contractor`), and login rate limiting (5 failed attempts in 15 minutes
  per email+IP → 429 with `Retry-After`). New users need a password of
  ≥12 characters with a letter and a digit (never the demo password);
  `POST /api/auth/change-password` and `POST /api/auth/logout-all`
  (invalidates every session) are available. Security headers via helmet
  (incl. a tight Content-Security-Policy) and a restrictive CORS allowlist
  (exact origins only, no credentials) are enforced server-side, with the
  same headers mirrored in `frontend/vercel.json` — with one deliberate
  difference: the frontend CSP allows `connect-src` to the Render API
  origin (`https://rodic-grievance-redressal.onrender.com`), because the
  deployed frontend calls that API cross-origin; a literal
  `connect-src 'self'` there would block every production API call.
- **SLA math:** all deadlines are computed in IST working days. A working day
  is Mon–Sat except Sundays, 2nd + 4th Saturdays, and rows in the `holidays`
  table. `addWorkingDays`/`workingDaysBetween` are pure functions and are
  unit-tested.
- **Escalation:** a 60-second timer plus a sweep on boot, AND an external
  5-minute caller (see below) that calls `POST /api/admin/sweep` with a
  `CRON_SECRET` bearer token. Each sweep takes a PostgreSQL advisory lock (`pg_try_advisory_xact_lock`) so two server copies
  cannot double-escalate, and each escalation row is unique per
  `(grievance_id, from_level)`. Breach recording is idempotent at the DB
  level too: the sweep only flips `breached` with a conditional update
  (`WHERE breached = FALSE`), and partial unique indexes
  (`idx_audit_breach_once`, `idx_notifications_breached_once`) make a
  second breach record impossible even for a code path that bypasses the
  sweep. The in-process timer is kept as a fallback; durability comes from
  DB state (claims + advisory lock), so a restart re-runs the sweep without
  duplicating.
- **Test clock:** admin-only. The endpoint returns `server_now` and
  `effective_now` in its JSON body (the old HTTP `Date`-header source is
  unreadable cross-origin). In production the test clock is ignored by
  design — `effective_now` is always real time there.
- **Variants:** `backend/src/variants.js` holds the single
  `RODIC_VARIANT` switch (default `null` = core rules). No variant is
  active; see the Variants section below.
- **Privacy by construction:** the API strips internal notes/attachments from
  every response to a contractor, and the download route re-checks ownership
  and internal flags. Uploaded files are **not** served statically.
- **Notifications:** every status change and escalation inserts both an
  `in_app` row (shown in the UI) and an `email` row (the outbox — recorded,
  never sent, because no real email provider is configured). Email rows are
  retried with bounded backoff (`processOutbox()`: 1/5/15/60/360 min, max 5
  attempts, then `failed`) and `notify()` is idempotent: a duplicate
  idempotency key inserts nothing, and the status route accepts an
  `Idempotency-Key` header so a retried request returns the current
  grievance with `duplicate: true` instead of notifying twice. Admins can
  list the outbox (`GET /api/admin/outbox`) and retry it
  (`POST /api/admin/outbox/retry`).

### Persistent escalation sweep (external 5-minute caller)

The sweep must keep running even when the web service is asleep (the
Render free tier spins down after inactivity), so it is driven by an
external caller every 5 minutes, not only by the in-process timer:

- **Live setup:** a scheduled caller (`rodic-sweep-5min`, every 5 min)
  `POST`s `https://rodic-grievance-redressal.onrender.com/api/admin/sweep`
  with the `CRON_SECRET` bearer token set on the web service. Verified
  working: a correct token returns HTTP 200 with the sweep counts; a
  missing or wrong token returns 401.
- **Verified firing (3 Dec 2026, ~10:29 IST):** the caller is enabled on
  its 5-minute interval and its last 10 runs all finished successfully
  with zero consecutive failures (last run 10:29:24 IST, next due
  10:34:14 IST). The job stays silent on success and alerts the main
  chat on any non-200, timeout or connection error, so a firing schedule
  with no failure alert is the live evidence that the sweep endpoint is
  answering — that is as far as the evidence goes without server logs.
  The Render Cron Job itself remains unprovisioned (no free tier) by
  design; see below.
- **In-process fallback:** the web service also runs the sweep on a
  60-second timer and on boot, so escalations still happen while the
  service is awake even if the external caller is ever disabled. The
  sweep is exactly-once either way (advisory lock + unique escalation
  rows + idempotent breach recording), so both callers can run without
  duplicating escalations.

`render.yaml` (repo root) defines a Render Cron Job (`rodic-sweep`,
`schedule: "*/5 * * * *"` — `backend/src/cron-sweep.js` calling the same
endpoint) as the *preferred* persistent caller, but **it is not
provisioned**: Render cron jobs have no free tier, and creating the job
requires payment information on file, so it was deliberately not created
for this ₹0 deployment. If a paid Render plan is ever used, provision it
from the Render dashboard (it deploys from the blueprint the first time)
with these two environment values:

1. `CRON_SECRET` — the same long random value already set on the web
   service (e.g. `openssl rand -hex 32`). The values must match.
2. `API_URL` — the web service's public URL
   (e.g. `https://rodic-grievance-redressal.onrender.com`).

The sweep endpoint also accepts a logged-in admin session, so the cron
secret is only needed for the unattended job. Without the secret the
script refuses to run (exit 2); a wrong secret gets a 401 (exit 1); a
successful sweep prints the result and exits 0.

## Data model

```mermaid
erDiagram
    companies ||--o{ users : "employs (contractors)"
    companies ||--o{ grievances : "raises"
    users ||--o{ grievances : "raises (raised_by_id)"
    users ||--o{ grievances : "L1 officer"
    users ||--o{ grievances : "L2 officer"
    users ||--o{ grievances : "L3 officer"
    users ||--o{ grievances : "current officer"
    packages ||--o{ grievances : "about"
    packages ||--o{ routing_rules : "routed by"
    routing_rules }o--|| users : "L1/L2/L3 officers"
    grievances ||--o{ notes : "has"
    grievances ||--o{ attachments : "has"
    grievances ||--o{ notifications : "notifies"
    grievances ||--o{ escalations : "escalates"
    grievances ||--o{ audit_log : "audited"
    grievances }o--o| grievances : "linked_grievance_id"
    users ||--o{ sessions : "holds"
    users ||--o{ leave : "officer on leave"
    users ||--o{ leave : "named alternate"
```

| Table | Key columns |
| --- | --- |
| `companies` | `id`, `name` |
| `users` | `id`, `name`, `email` (unique), `password_hash` (bcrypt), `role` (`admin` / `officer_l1` / `officer_l2` / `officer_l3` / `contractor`), `company_id` (contractors only), `password_reset_required` |
| `packages` | `code` (unique), `name` |
| `holidays` | `day` (unique date), `label` — the working-day calendar |
| `routing_rules` | `category`, `package_id`, `level1/2/3_officer_id`, `effective_from` — admin-editable; a grievance snapshots its three officers at creation, so later routing changes affect only new grievances |
| `grievances` | `number` (`GRV-YYYY-NNNN`), `status`, `level`, `level1/2/3_officer_id` (snapshot), `current_officer_id`, `submitted_at`, `sla_start_date`, `ack_deadline`, `acknowledged_at`, `resolve_deadline`, `original_resolve_deadline`, `total_paused_working_days`, `total_paused_working_hours` (variant B), `breached`, `linked_grievance_id`, `satisfaction_rating`, `reopen_count` (variant C) |
| `notes` | `grievance_id`, `body`, `is_internal`, `author_id` |
| `attachments` | `grievance_id`, `stored_filename` (server-generated), `original_filename`, `mime_type`, `size_bytes`, `is_internal` — files live on disk under `backend/uploads/`, never served statically |
| `notifications` | `grievance_id`, `recipient_id`, `kind`, `channel` (`in_app` / `email`), `status` (`pending` / `sent` / `failed`), `idempotency_key` (unique), `attempts`, `next_attempt_at` |
| `escalations` | `grievance_id`, `from_level`, `to_level`, `at` — unique per (`grievance_id`, `from_level`), so a level is claimed exactly once |
| `audit_log` | `grievance_id` (NULL for admin config changes), `scope` (`grievance` / `admin`), `actor_id`, `action`, `field`, `old_value`, `new_value`, `at` — append-only: a trigger blocks UPDATE/DELETE |
| `sessions` | `token_hash` (SHA-256 of the bearer token), `user_id`, `expires_at` |
| `settings` | `key`, `value` — test clock (`test_clock`, `test_clock_enabled`) and flags |
| `leave` | `officer_id`, `alternate_id`, `from_date`, `to_date` — variant D; CHECKs (`alternate ≠ officer`, `from ≤ to`) + no-overlap rule in the route |

Full DDL: `backend/schema.sql`. The server applies it idempotently on every
boot (`src/index.js` → `runMigrations()`), including upgrades from older
schemas (see `tests/migrate.test.js`).

## Tests

```bash
cd backend
npm test
```

```
ℹ pass 137
ℹ fail 0
```

- `tests/workingDays.test.js` — after-18:00 rollover, Sundays, 2nd/4th
  Saturdays, DB holidays, pause shifting, year-end and month-end
  boundaries (Thu 31 Dec 2026 → ack Mon 4 Jan / resolve Mon 11 Jan 2027;
  Fri 30 Oct → ack Mon 2 Nov / resolve Sat 7 Nov).
- `tests/workingHours.test.js` — variant B working-hours engine (09:30–
  18:00 IST, 17 h ack / 59.5 h L1 resolve / 42.5 h L2-L3 resolve, pause
  shifts by paused working hours, escalation at the 42.5 h deadline).
- `tests/duplicates.test.js` — subject similarity (exact, re-worded,
  unrelated), 30-day window.
- `tests/variants.test.js` — all four variants inactive by default;
  A (Rs 25 lakh threshold), B (working-hours mode flag), C (second
  dispute → Level 3, 3-day deadline), D (leave alternate resolution).
- `tests/escalation.test.js` — deadline expiry escalates exactly once,
  survives a restart (re-run), L1→L2→L3→Breached chain; repeated and
  concurrent sweeps never duplicate; **no escalation at the exact
  deadline instant** (strict `now > deadline`), escalation 1 s past it;
  variant B (42.5 h deadline) and variant D (leave alternate) sweeps.
- `tests/api.test.js` — full HTTP flow: create → acknowledge → pause →
  resume (deadline shifts exactly the paused working days) → resolve →
  close; **multi-cycle pause/resume** (each cycle shifts by exactly its
  paused working days, total accumulated); **duplicate 30-day boundary**
  (similar subject exactly at the window edge is shown, 1 s before is
  excluded); contractor visibility (internal note/attachment invisible in
  payloads, direct download 403, officer download 200); duplicate warning;
  contractor audit shows friendly labels only; test-clock endpoint
  returns real server time in the body; variant A and C behaviour when
  activated (and reset to inactive afterwards); Excel register export
  (public fields only), PDF acknowledgement letter, and the one-time
  contractor satisfaction rating on a Closed grievance; **fix pass 7:**
  list pagination (page envelope, legacy bare array without params),
  breached filter, routing validation (null L2/L3 → 400), attachment
  audit rows (internal ones hidden from contractors), admin audit
  endpoint (admin-only, `scope='admin'`).
- `tests/attachments.test.js` — attachment security: magic-byte
  validation (PDF/PNG/JPEG/ZIP/OLE/text), extension + MIME + signature
  checks, safe generated filenames, per-grievance quota, orphan sweep.
- `tests/outbox.test.js` — `notify()` idempotency (same key twice inserts
  once, different key inserts again, no key inserts plainly);
  `processOutbox()` retry (success → sent; failure → attempt counted,
  stays pending with a backoff; 5th failure → failed; no provider →
  rows left untouched); sweep-endpoint auth (401 without/wrong
  `CRON_SECRET`, 200 with it, admin session still works, non-admin
  rejected); admin outbox list/retry endpoints; status-route
  `Idempotency-Key` replay (same key returns the current grievance with
  `duplicate: true`, no second notification set).
- `tests/dashboard.test.js` — officer filter narrows every aggregate;
  submitted-date-range filter (IST dates); officer + date combined;
  400 on invalid values; contractor scoping still applies under filters.
- `tests/nudge.test.js` — a grievance sitting in "Awaiting contractor"
  for 3+ working days gets exactly one reminder notification (and one
  audit row); a 2-day waiter gets none; repeated and concurrent sweeps
  never re-nudge (deterministic key `nudge:<id>`).
- `tests/auth.test.js` — seeded users carry bcrypt hashes and log in;
  a legacy SHA-256 hash logs in and upgrades to bcrypt in place; 5
  failed logins lock the account out with 429 (+ `Retry-After`) while
  other accounts are unaffected; a successful login resets the counter.
- `tests/migrate.test.js` (fix pass 8) — boot-time migrations: a
  pre-fix-pass-7 `audit_log` (NOT NULL `grievance_id`, no `scope`
  column — the exact shape the live Render database still had) is
  upgraded in place, legacy rows keep `scope='grievance'`, and the
  Admin audit query + admin audit writes work afterwards; repeated
  runs change nothing (row counts + sequence untouched); a real server
  booted against an old-schema database heals it and serves working
  Admin endpoints (audit/users/packages 200, empty-L2/L3 routing
  rule → 400 with the clear message).

Frontend (3 Dec 2026, after the redesign + UI polish):

```bash
cd frontend
npm test
```

```
ℹ pass 46
ℹ fail 0
```

- `src/api.test.js` — GET-cache user scoping: the same user reuses the
  cache within the TTL; switching users never serves the previous user's
  cached dashboard figures; logout clears the cache; `invalidateCache`
  (prefix) still works with token-namespaced keys. The two user-switch
  tests fail against the old URL-only cache (negative control, 1 Dec 2026).
- `buildGrievanceQuery` (fix pass 7) — the list query builder: full
  filter + pagination query, empty filters omitted, no pagination params
  unless asked (the API returns the legacy bare array without them).
- Dashboard helpers — monthly trend, SLA compliance and relative-time
  formatting computed from real API data; theme preference persisted in
  localStorage and restored after reload (the persistence bug caught live
  on 3 Dec 2026 has a no-arg wiring regression test).
- Demo gating (`src/demo.js`, 4 tests) — demo accounts render only in Vite
  dev or on localhost/`*.local`; a production build shows no demo list and
  no demo password (verified in a real browser against the production build).

Verified numbers (live run, 30 Nov 2026): raise Fri 2026-12-04 17:00 IST
(2026-12-07 Mon is a seeded holiday) → SLA start Fri 2026-12-04, ack
deadline Tue 2026-12-08 18:00 IST, resolve deadline Tue 2026-12-15 18:00 IST;
a 2-working-day pause moves resolve exactly +2 working days to Thu
2026-12-17 18:00 IST, original deadline preserved.

## Panel walkthrough (3–5 minutes)

See [`docs/recording-script.md`](docs/recording-script.md). In short:

1. Sign in as contractor Rohan → raise a payment-delay grievance on PKG-1
   (note the 2-day ack / 7-day resolve deadlines).
2. Sign in as officer Rajesh (L1) → acknowledge it, add an internal note,
   upload an internal file.
3. Switch back to the contractor → the internal note and file are gone
   (and the direct download link returns 403).
4. Admin → Test clock → jump past the resolve deadline → Run sweep →
   the grievance is now Level 2 with the escalation in the audit trail and
   a notification.
5. Dashboard → ageing buckets, breach rate per officer, avg resolution time.

## Variants A–D (UNCONFIRMED — configurable, inactive)

The assignment PDF lists four variants and says "Rodic assigns you one"
— but **no variant has been assigned**: no email from Rodic, no
allocation in any project document. **No variant is active by default.**
Instead, all four are built as a single configurable
switch so any one of them can be turned on later without restructuring:

- **A — Amount over Rs 25 lakh skips Level 1, starts at Level 2.**
- **B — SLA counted in working hours (09:30–18:00) instead of working days.**
- **C — Contractor can reopen only once; a second dispute goes straight to Level 3 with a 3-working-day deadline.**
- **D — Officer leave table with named alternates; history shows both names.**

How it is wired (`backend/src/variants.js`, `RODIC_VARIANT` env var,
default `null` = core rules):

- `initialLevelFor(amount)` — used by the grievance-create route; returns
  2 for amounts over Rs 25 lakh only when variant A is active. A
  high-value grievance then gets a 5-working-day L2 resolve deadline
  (not 7), and its first escalation is L2→L3. Covered by
  `tests/variants.test.js` + API/escalation tests.
- `slaMode()` — returns `'working-hours'` only when variant B is active.
  The working-hours engine **is implemented** (`backend/src/workingDays.js`:
  09:30–18:00 IST window, 8.5 h per working day; budgets 17 h ack,
  59.5 h L1 resolve, 42.5 h L2/L3 resolve; SLA start = next working
  window; pause/resume shifts by paused working hours, tracked in
  `total_paused_working_hours`): covered by 20 pure unit tests + API +
  sweep tests in `tests/workingHours.test.js` and
  `tests/escalation.test.js`. The hour budgets are a documented
  assumption — the PDF gives working-day figures only, so 2 wd = 17 h,
  7 wd = 59.5 h, 5 wd = 42.5 h. Until B is confirmed, the app always
  counts working days.
- `reopenPolicy(grievance)` — used by the reopen branch; redirects a
  second dispute to Level 3 with a 3-working-day deadline only when
  variant C is active, and maintains `reopen_count`. A second dispute
  with variant C off reopens normally at the same level. Covered by API
  tests.
- `resolveOfficerOn(client, rosteredId, dateKey)` — used by the
  grievance-create route and the escalation sweep; returns the rostered
  officer unchanged unless variant D is active, in which case it looks
  up the `leave` table: if the rostered officer is on leave that day,
  routing goes to the named alternate (one level only, no chains; if the
  alternate is themselves on leave that day, it falls back to the
  rostered officer). The grievance keeps the rostered ids in its
  snapshot and records the alternate in the audit trail. Admin leave
  CRUD: `GET/POST/DELETE /api/admin/leave` (validates same role,
  alternate ≠ officer, `from ≤ to`, no overlapping leave). Covered by
  DB-free, API and sweep tests.

Every variant-dependent code path is marked
`VARIANT-DEPENDENT — inactive until Rodic confirms A/B/C/D` in code
comments. Activation is one env var (`RODIC_VARIANT=A|B|C|D`); the
variant hooks are covered by `tests/variants.test.js` (DB-free) and by
API/escalation tests that activate a variant temporarily and reset to
`null`.

> The README previously described variants A–D incorrectly (multi-package
> grievances, auto-escalation to the Project Director, OTP tracking, CSV
> import). Those descriptions did **not** match the assignment PDF and
> have been removed — the PDF is authoritative.

## Stretch features (1 Dec 2026)

Built after the core + panel tests, all covered by `tests/api.test.js`:

- **PDF acknowledgement letter** — `GET /api/grievances/:id/acknowledgement.pdf`
  (also a button on the detail page): one-page letter with the grievance
  number, dates, package/category, status and current officer. Public
  fields only — no internal notes or attachments.
- **Contractor satisfaction rating at closure** — `POST
  /api/grievances/:id/satisfaction`: the raising contractor rates a Closed
  grievance once, 1–5 stars + an optional comment (stored on the grievance
  row, shown on the detail page). Out-of-range ratings (400), second
  ratings (409) and non-raisers (403) are rejected.
- **Excel grievance register export** — `GET /api/grievances/export.xlsx`
  (also an "Export register (.xlsx)" button on the list page for
  officers/admins): a real `.xlsx` (exceljs) with the register columns,
  same scoping as the list. Internal notes and attachments are never
  columns — the export never reads them.

## Assumptions

- All times are IST (Asia/Kolkata); the working-day cut-off is 18:00.
- SLA windows: L1 ack 2 working days, L1 resolve 7, L2/L3 resolve 5 each.
- Reopen window: 10 working days after resolution; auto-close after 10
  working days with no contractor reply.
- Duplicate window: 30 days, same company + package + category, subject
  similarity by token overlap (see `services/duplicates.js`).
- Seeded holidays include 2026-12-07 (Monday) to demonstrate a mid-week
  holiday skip.
- Demo passwords are `rodic123` for every seed account; passwords are
  bcrypt-hashed (cost 12) with login rate limiting (5 failures / 15 min
  → 429). **In production the login page shows no demo accounts and no
  demo password** (demo UI is gated to dev/localhost); the demo-user list
  endpoint (`GET /api/auth/demo-users`) returns 404 in production.
  Change the demo passwords before any real use. The session is an
  HttpOnly cookie (`rodic_session`, see "Security design" — H-1, done
  4 Dec 2026); the token is also returned by `/login` for API clients.
  CORS is an exact-origin allowlist with credentials allowed. No real email is sent (outbox only);
  the UI says "Email delivery not configured" rather than showing email
  as sent.
- Variant hour budgets (variant B only): 2 wd = 17 h, 7 wd = 59.5 h,
  5 wd = 42.5 h at 8.5 working hours per day — a documented assumption,
  since the PDF gives working-day figures only.

## API reference

Base URL: `http://localhost:4000` locally, `https://rodic-grievance-redressal.onrender.com` live.
Auth: browsers use the HttpOnly session cookie set by `POST /api/auth/login` (H-1); API clients may use `Authorization: Bearer <token>` from the same response instead.
All errors are JSON `{ "error": "<message>" }`; 5xx responses are a generic
`"Internal server error"` (no stack traces). List endpoints are scoped
server-side — a contractor only ever sees their own company's rows.

| Method + path | Who | What it does |
| --- | --- | --- |
| `GET /api/health` | anyone | `{ ok: true, service: "rodic-grievance-api" }` |
| `POST /api/auth/login` | public (rate-limited) | Email + password → `{ token, user }`. 403 `password_change_required` if the account was flagged by the legacy-hash migration |
| `POST /api/auth/change-password` | public (rate-limited) | Current password is the proof; on success invalidates ALL sessions. Enforces the password policy |
| `POST /api/auth/logout` | any logged-in user | Invalidates this session |
| `POST /api/auth/logout-all` | any logged-in user | Invalidates all sessions for the user |
| `GET /api/auth/me` | any logged-in user | Public profile of the caller |
| `GET /api/auth/demo-users` | dev only | Seeded demo accounts. **404 in production** |
| `GET /api/grievances` | any logged-in user | Scoped list (contractor: own company; officer: grievances they serve; admin: all). Filters: `status`, `category`, `level`, `package_id`, `breached`, search `q`, `page`/`page_size` (paginated envelope) or bare array without page params |
| `POST /api/grievances` | contractor | Create. Body: `package_id`, `category` (one of the exact 7), `subject` (≤500), `description` (≤20000), `amount_involved`, `related_reference`, `link_to` (integer), `confirm_duplicate`. Similar grievance within 30 days → 409 with the earlier grievance; `confirm_duplicate: true` creates it with a warning |
| `GET /api/grievances/duplicates` | any logged-in user | Live duplicate probe while typing (`package_id`, `category`, `subject`). Officers are scoped to companies they serve (H-7) |
| `GET /api/grievances/export.xlsx` | officer / admin | Excel register, same scoping as the list. Never contains internal notes |
| `GET /api/grievances/:id` | any logged-in user (scoped) | Detail incl. deadlines, pause history, satisfaction. Contractors never receive internal notes/attachments in the payload |
| `GET /api/grievances/:id/acknowledgement.pdf` | any logged-in user (scoped) | One-page PDF acknowledgement letter (public fields only) |
| `GET /api/grievances/:id/audit` | any logged-in user (scoped) | Audit rows; contractors see friendly labels, never raw DB field names or internal-note entries |
| `POST /api/grievances/:id/status` | officer / contractor (per transition) | State-machine transition (`to`, optional `reason`/`reply`). Invalid transitions → 400 with a clear reason. Accepts an `Idempotency-Key` header — a replay returns the current grievance with `duplicate: true` and notifies nothing twice |
| `POST /api/grievances/:id/notes` | officer / admin | Add a note (`body` ≤10000, `is_internal`). Contractors cannot add internal notes |
| `POST /api/grievances/:id/attachments` | officer / contractor (scoped) | Upload (≤25 MB each, ≤10 files / 100 MB per grievance; extension + declared MIME + magic-byte checked). Authorization runs BEFORE the upload touches disk — a 403 leaves nothing on disk |
| `GET /api/grievances/attachments/:attId/download` | any logged-in user (scoped) | Download after ownership + internal-flag checks (contractor → 403 for internal files) |
| `POST /api/grievances/:id/satisfaction` | raising contractor | One-time 1–5 star rating + optional comment on a Closed grievance (400 out of range, 409 second rating, 403 non-raiser) |
| `GET /api/dashboard` | any logged-in user (scoped) | Open by level/category, ageing buckets (0–7 / 8–15 / 16–30 / 30+ working days), breach rate per officer, avg resolution time in working days. Optional `officer_id` + IST date-range filters |
| `GET /api/notifications` | any logged-in user | Own in-app notifications |
| `POST /api/notifications/:id/read` | owner | Mark one notification read |
| `GET /api/notifications/unread-count` | any logged-in user | Unread count for the bell badge |
| `GET /api/packages` | any logged-in user | Package list |
| `GET /api/admin/users` · `POST /api/admin/users` | admin | List / create users. Create requires a password meeting the policy (≥12 chars, letter + digit, not the demo password) |
| `GET /api/admin/packages` · `POST /api/admin/packages` · `DELETE /api/admin/packages/:code` | admin | Package CRUD (delete refused with a clear 400 while a grievance references the package) |
| `GET /api/admin/holidays` · `POST /api/admin/holidays` · `DELETE /api/admin/holidays/:id` | admin | Working-day holiday calendar (real `YYYY-MM-DD` dates only) |
| `GET /api/admin/routing` · `POST /api/admin/routing` | admin | Routing table (category + package → L1/L2/L3). Changes apply to NEW grievances only; existing ones keep their snapshot officers |
| `GET /api/admin/leave` · `POST /api/admin/leave` · `DELETE /api/admin/leave/:id` | admin | Variant D leave table (officer, alternate, from/to). Validates same role, alternate ≠ officer, `from ≤ to`, no overlap |
| `GET /api/admin/audit` | admin | Admin-scope audit rows (config changes) |
| `GET /api/admin/outbox` · `POST /api/admin/outbox/retry` | admin | Email outbox listing + manual retry. Status is honest: rows are `pending` until a provider sends them — no provider is configured, so nothing is shown as sent |
| `POST /api/admin/uploads/sweep` | admin | Deletes orphan upload files older than 1 h with no DB row |
| `GET /api/admin/test-clock` · `POST /api/admin/test-clock` | admin, **dev only** | View/set the simulated server time. Returns `server_now` + `effective_now`. In production the endpoint refuses (400) instead of silently ignoring it |
| `POST /api/admin/sweep` | admin **or** `CRON_SECRET` bearer | Runs the escalation sweep now; returns `{ escalated, breached, autoClosed, nudged, checked }` |

## Role-permission matrix

| Capability | Contractor | Officer L1 | Officer L2 | Officer L3 | Admin |
| --- | --- | --- | --- | --- | --- |
| Raise a grievance (own company) | ✅ | — | — | — | — |
| View own company's grievances | ✅ | — | — | — | ✅ all |
| View grievances they serve (as L1/L2/L3/current officer) | — | ✅ | ✅ | ✅ | ✅ |
| View another company's grievances | ❌ (403/404) | ❌ | ❌ | ❌ | ✅ |
| Acknowledge / move to Under review / request info | — | ✅ (own level) | ✅ (own level) | ✅ (own level) | — |
| Reply to an info request (resumes the clock) | ✅ (own) | — | — | — | — |
| Resolve | — | ✅ (own level) | ✅ (own level) | ✅ (own level) | — |
| Accept resolution (Close) / dispute (Reopen) | ✅ (own) | — | — | — | — |
| Internal notes + internal attachments (read/write/download) | ❌ never | ✅ | ✅ | ✅ | ✅ |
| Duplicate probe (own company / companies served) | ✅ | ✅ scoped | ✅ scoped | ✅ scoped | ✅ |
| Dashboard / reports | ✅ own company | ✅ served | ✅ served | ✅ served | ✅ all |
| Excel export (public fields only) | ✅ own company | ✅ | ✅ | ✅ | ✅ |
| Satisfaction rating at closure | ✅ (own, once) | — | — | — | — |
| Test clock | — | — | — | — | ✅ dev only |
| Routing / holidays / packages / users / leave / outbox | — | — | — | — | ✅ |
| Run the escalation sweep | — | — | — | — | ✅ (+ `CRON_SECRET`) |

Every rule above is enforced **server-side** on each route — the UI only
reflects it. The state machine is enforced server-side too: a crafted API
request for an invalid transition gets a 400 explaining why.

## Security design

- **Passwords:** bcrypt cost 12, no SHA-256 fallback (deleted 3 Dec 2026;
  a boot migration re-hashes the seeded demo password and flags any other
  legacy hash for a forced password change). Policy: ≥12 chars, ≥1 letter
  + ≥1 digit, never the demo password. Login rate-limited (5 failures /
  15 min per email+IP → 429 + `Retry-After`).
- **Sessions:** DB-backed, 12 h expiry, only the SHA-256 of the token is
  stored. Logout invalidates one session; logout-all invalidates every
  session. **H-1 (done 4 Dec 2026):** the session is an HttpOnly cookie
  (`rodic_session`, `Path=/api`) instead of a Bearer token in
  `localStorage`. On HTTPS the cookie is `Secure; SameSite=None` (the
  production frontend is on Vercel, the API on Render — cross-site);
  on plain HTTP (local dev) it is `SameSite=Lax` without `Secure`.
  The frontend sends `credentials: 'include'` on every call and never
  sees the token. Non-browser API clients and the automated tests keep
  using `Authorization: Bearer <token>`, and `/login` still returns the
  token in its JSON body for them. Because the cookie is cross-site,
  cookie-authenticated state-changing requests are rejected unless
  their `Origin`/`Referer` is on the CORS allowlist (CSRF guard).
- **Demo credentials in production (C-1, fixed):** the login page no
  longer prints the demo password or lists demo accounts in a production
  build (gated to dev/localhost); `GET /api/auth/demo-users` 404s in
  production. Demo accounts still work in dev/Docker.
- **Headers / CORS / errors:** helmet + tight CSP (default/script/connect
  `'self'`), `X-Frame-Options: DENY`, restrictive CORS allowlist (exact
  origins, credentials allowed for the HttpOnly session cookie — H-1),
  JSON 404s, generic 5xx messages (no stack traces or secrets), `CRON_SECRET` compared in constant time,
  production refuses to start without `DATABASE_URL`.
- **Input / files:** all request bodies validated (400s, never 500s);
  list search escapes LIKE wildcards; all SQL is parameterized (no
  dynamic ORDER BY/columns). Attachments: extension + declared MIME +
  magic-byte signature, 25 MB per file, 10 files / 100 MB per grievance,
  server-generated safe filenames (no path traversal, no user-supplied
  names trusted), authorization before the upload touches disk, internal
  files never reachable by contractors, hourly orphan sweep.
- **Audit:** login success/failure/rate-limit, logout, logout-all,
  exports, downloads, holiday changes, test-clock changes and outbox
  retries are all audited (best-effort, never blocks the operation).
  The audit table is append-only (trigger blocks UPDATE/DELETE).
- **Dependencies:** `npm audit` cannot run on the build VM (the registry
  policy blocks the audit endpoint, 403 `policy_denied`), so the audit
  was run against the OSV database instead (4 Dec 2026, same advisory
  data; script `docs/osv-audit.mjs`, report
  `docs/osv-audit-2026-12-04.json`): backend 1 finding, frontend 0.
  The 11 multer findings from the first run (all DoS, fixed in multer
  2.x) are fixed by the multer 2.5.0 upgrade (4 Dec 2026, all backend
  tests still pass). The one remaining finding is `uuid@8.3.2`
  (GHSA-w5hq-g745-h8pq, missing buffer bounds check in v3/v5/v6 when a
  buffer is provided) — a transitive dependency of exceljs, which only
  uses `uuid.v4`; the vulnerable code path is not called, and uuid 9+
  is ESM-only so it cannot be forced without breaking exceljs. It is
  recorded here, not hidden.
  Production dependency versions are listed in the security audit
  (`~/workspace/goals/2027-software-engineering-job-search/files/rodic-security-audit-2026-12-03.md`).

## Known limitations (stated plainly)

- **Escalation on the free tier:** the Render free instance sleeps when
  idle, so the in-process 60 s scheduler stops with it. Production
  escalation is driven by an external 5-minute caller (verified firing
  3 Dec 2026); the Render Cron Job in `render.yaml` is deliberately
  unprovisioned (no free tier — provisioning needs payment info).
- **No real email:** notifications are recorded in the outbox + in-app;
  email rows stay `pending` and the UI says email is not configured.
  Nothing is ever shown as sent when it was not delivered.
- **Free database expiry:** the Render Postgres free database expires
  **30 Dec 2026** (migration to Supabase is a separate, in-progress
  thread; it is not part of this repo's code).
- **`docker compose up --build` end-to-end is not yet verified** on a
  normal Docker host (the build VM cannot start containers — Docker
  29.1.3 + Compose v2.39.2 installed 4 Dec 2026, daemon runs, but
  container start fails: `setns: operation not permitted`, bridge
  creation `operation not permitted`, overlay mount invalid argument).
  The compose file is syntax-valid (`docker compose config` renders
  cleanly) and the same flows were verified natively.
- **Demo recording:** re-recorded 4 Dec 2026 from the final UI (3 min
  54 s, mp4) — the hosted link (YouTube Unlisted) is still to be
  created; the old `https://youtu.be/JEo-rZW1nms` is the pre-redesign
  recording and must not be submitted.
- **Variant B hour budgets** (17 / 59.5 / 42.5 h) are a documented
  assumption — the PDF gives working-day figures only.

## Project layout

```
rodic-case-study/
├── README.md                  # this file
├── render.yaml                # Render Cron Job for the persistent sweep
├── docker-compose.yml         # db + api + web (one command)
├── backend/                   # Node.js/Express + PostgreSQL
│   ├── schema.sql             # full DDL incl. append-only audit trigger
│   ├── src/                   # index, db, clock, workingDays, workingHours,
│   │   ├── routes/            #   auth, variants, validate, attachments
│   │   └── services/          #   routes/ (auth, grievances, admin,
│   │                          #   dashboard, notifications), services/
│   │                          #   (sla, escalation, duplicates,
│   │                          #   notifications)
│   ├── tests/                 # 137 automated tests
│   ├── Dockerfile / docker-entrypoint.sh
│   └── .env.example
├── frontend/                  # React (Vite) SPA — Plus Jakarta Sans +
│   ├── src/                   #   Inter, Lucide icons, hand-rolled SVG
│   │   └── pages/             #   charts from real API data
│   │                          #   App, api client, components,
│   │                          #   Dashboard, Grievances, Detail,
│   │                          #   NewGrievance, Escalations, Reports,
│   │                          #   Notifications, Admin, Settings,
│   │                          #   Login, TestClock
│   ├── Dockerfile / nginx.conf / vercel.json
│   └── .env.example
├── .github/workflows/ci.yml  # backend + frontend tests + build on push/PR
└── docs/
    ├── ppt-outline.md         # 10–12 slide deck outline
    ├── recording-script.md    # 3–5 min screen-recording script
    └── requirement-checklist.md  # requirement-by-requirement verification
```
