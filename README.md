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
there was a working portal, 86 backend + 38 frontend tests passing (after the 3 Dec 2026 redesign; 21 at first build), and a deployment plan. That pace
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

> Docker is **not** available in the build VM, so `docker-compose.yml` was
> validated for syntax only. The local run below is the verified path.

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
>   published in this README for evaluation. Change these passwords before
>   any real use; the demo-user list endpoint (`GET /api/auth/demo-users`)
>   returns 404 in production.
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
| `DATABASE_URL` | backend | `postgres://rodic:rodic@127.0.0.1:5432/rodic` | PostgreSQL connection |
| `PORT` | backend | `4000` | API port |
| `NODE_ENV` | backend | `development` | `development` = demo mode (demo-user list + test clock). `production` = demo-user list disabled, test clock ignored, real time only |
| `VITE_API_URL` | frontend | _(empty)_ | Leave empty for local dev / Docker (proxied). Set to the deployed API URL for hosted frontends — live value: `https://rodic-grievance-redressal.onrender.com` |

## Demo logins

Every demo account uses the password **`rodic123`**. Click any account on the
sign-in screen to fill it in.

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

- **Auth:** email + password (bcrypt, cost 10, with a transparent
  upgrade for older SHA-256 hashes on login), DB-backed session tokens,
  role-based access (`admin`, `officer_l1/l2/l3`, `contractor`), and
  login rate limiting (5 failed attempts in 15 minutes per email+IP →
  429 with `Retry-After`).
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

`companies`, `users` (role + company), `packages`, `holidays`,
`routing_rules` (category + package → L1/L2/L3 officers, `effective_from`),
`grievances` (number, status, level, three snapshot officer ids, current
officer, submitted/sla-start/ack/resolve/original-resolve deadlines,
`total_paused_working_days`, `breached`, `linked_grievance_id`),
`notes` (`is_internal`), `attachments` (`is_internal`, stored on disk),
`notifications` (channel `in_app`/`email`, `is_read`), `escalations`
(unique per grievance + from-level), `audit_log` (append-only trigger;
`scope` is `grievance` for grievance rows and `admin` for admin config
changes, which have a NULL `grievance_id`),
`sessions`, `settings` (test clock). Full DDL: `backend/schema.sql`.

## Tests

```bash
cd backend
npm test
```

```
ℹ pass 86
ℹ fail 0
```

- `tests/workingDays.test.js` — after-18:00 rollover, Sundays, 2nd/4th
  Saturdays, DB holidays, pause shifting.
- `tests/duplicates.test.js` — subject similarity (exact, re-worded,
  unrelated), 30-day window.
- `tests/variants.test.js` — all four variants inactive by default;
  A (Rs 25 lakh threshold), B (working-hours mode flag), C (second
  dispute → Level 3, 3-day deadline), D (leave alternate resolution).
- `tests/escalation.test.js` — deadline expiry escalates exactly once,
  survives a restart (re-run), L1→L2→L3→Breached chain; repeated and
  concurrent sweeps never duplicate.
- `tests/api.test.js` — full HTTP flow: create → acknowledge → pause →
  resume (deadline shifts exactly the paused working days) → resolve →
  close; contractor visibility (internal note/attachment invisible in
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

Frontend (new in fix pass 3, 1 Dec 2026):

```bash
cd frontend
npm test
```

```
ℹ pass 19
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
  2 for amounts over Rs 25 lakh only when variant A is active.
- `slaMode()` — returns `'working-hours'` only when variant B is active;
  the working-hours engine is **not** implemented — when B is confirmed,
  `computeDeadline` in `workingDays.js` gains a working-hours mode behind
  this flag. Until then the app always counts working days.
- `reopenPolicy(grievance)` — used by the reopen branch; redirects a
  second dispute to Level 3 with a 3-working-day deadline only when
  variant C is active.
- `resolveOfficer(rosteredId)` — returns the rostered officer unchanged
  today; when variant D is confirmed, a `leave` table
  (`officer_id`, `alternate_id`, `from_date`, `to_date`) is added and this
  helper resolves the alternate — the grievance stores both ids so the
  audit trail can show both names.

Every variant-dependent code path is marked
`VARIANT-DEPENDENT — inactive until Rodic confirms A/B/C/D` in code
comments. Activation is one env var (`RODIC_VARIANT=A|B|C|D`); the
variant hooks are covered by `tests/variants.test.js` (DB-free) and by
API tests that activate A and C temporarily and reset to `null`.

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
  bcrypt-hashed (cost 10) with login rate limiting (5 failures / 15 min
  → 429). The token lives in localStorage and CORS is open — change the
  passwords and harden auth before any real use. No real email is sent (outbox only).

## Project layout

```
rodic-case-study/
├── README.md                  # this file
├── render.yaml                # Render Cron Job for the persistent sweep
├── docker-compose.yml         # db + api + web (one command)
├── backend/                   # Node.js/Express + PostgreSQL
│   ├── schema.sql             # full DDL incl. append-only audit trigger
│   ├── src/                   # index, db, clock, workingDays, auth,
│   │   ├── routes/            #   routes/, services/
│   │   └── services/
│   ├── tests/                 # 86 automated tests
│   ├── Dockerfile / docker-entrypoint.sh
│   └── .env.example
├── frontend/                  # React (Vite) SPA
│   ├── src/                   # App, api client, components,
│   │   └── pages/             #   Dashboard, Grievances, Detail,
│   │                          #   NewGrievance, Admin, Notifications, Login
│   ├── Dockerfile / nginx.conf
│   └── .env.example
└── docs/
    ├── ppt-outline.md         # 10–12 slide deck outline
    ├── recording-script.md    # 3–5 min screen-recording script
    └── requirement-checklist.md  # requirement-by-requirement verification
```
