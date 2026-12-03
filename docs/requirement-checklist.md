# Requirement Checklist — Assignment 2

Verified against the running app (API on :4000, seed data, 30 Nov 2026).
"Verified" means observed live or by an automated test — not assumed.
Anything not yet proven is marked honestly below.

## Core requirements (10)

### 1. Routing table — ✅ Verified
- **Rule:** category + package → officer per level; admin-editable; changes
  apply only to new grievances.
- **Evidence:** `POST /api/admin/routing` creates a rule (201, note "Applies
  only to grievances raised after this change"); create-grievance snapshots
  the three officers at creation (`level1/2/3_officer_id` columns);
  Admin → Routing rules screen lists and adds rules.
- **How to re-check:** add a rule in Admin, raise a new grievance on that
  package+category, confirm the new officer; open an older grievance and
  confirm its officer is unchanged.

### 2. Working-day SLA (IST) — ✅ Verified
- **Rule:** L1 acknowledge 2 working days, resolve 7; L2/L3 resolve 5 each.
  Skip Sundays, 2nd + 4th Saturdays, DB holidays. Raised after 18:00 counts
  from the next working day.
- **Evidence:** `tests/workingDays.test.js` (part of 86 backend tests passing) covers
  after-18:00 rollover, Sundays, 2nd/4th Saturdays and holidays. Live:
  raised Fri 2026-12-04 17:00 IST (Mon 2026-12-07 is a seeded holiday) →
  SLA start Fri 2026-12-04, ack Tue 2026-12-08 18:00 IST, resolve Tue
  2026-12-15 18:00 IST. A fresh grievance created via the frontend payload
  (GRV-2026-0009) got ack 2026-12-03, matching the rule.

### 3. Clock pause while Awaiting contractor — ✅ Verified
- **Rule:** deadline moves forward by paused working days; original +
  current deadline both shown.
- **Evidence:** `tests/api.test.js` full flow: pause 2 working days →
  resolve moves exactly +2 working days (Dec 15 → Dec 17), original
  deadline preserved. Detail screen shows both deadlines and
  "Clock paused: N working day(s)".
- **Fix pass 7:** a grievance sitting Awaiting contractor for 3+ working
  days now gets one idempotent reminder to the contractor via the outbox
  (deterministic key `nudge:<id>`; `tests/nudge.test.js` proves
  exactly-once across repeated and concurrent sweeps), so a paused case
  can no longer stall silently forever.

### 4. Automatic escalation — ✅ Verified
- **Rule:** L1→L2→L3→Breached, runs with nobody logged in, survives restart,
  never escalates twice even with two servers.
- **Evidence:** 60 s timer + sweep on boot (`services/escalation.js`);
  PostgreSQL advisory lock + `UNIQUE(grievance_id, from_level)`. Live:
  two back-to-back sweeps both returned no new escalations; escalation table
  holds 4 rows, each (grievance, from_level) exactly once (seeded G7 chain
  L1→L2→L3→Breached). `tests/escalation.test.js` covers expiry, restart
  re-run and the full chain.

### 5. Test clock — ✅ Verified (dev mode)
- **Rule:** admin screen sets server time; all deadlines/escalations use it.
- **Evidence:** `GET/POST /api/admin/test-clock` round-trips; Admin → Test
  clock screen saves and displays the set time; `clock.js` is the single
  time source for deadlines and sweeps. In production (`NODE_ENV=production`)
  the test clock is ignored by design.

### 6. Private notes + internal attachments — ✅ Verified
- **Rule:** never visible to contractors through any screen, API or export.
- **Evidence (live, 30 Nov):** contractor list/detail payloads exclude
  internal notes and attachments (api tests); direct download of an internal
  file as contractor → **403**; same file as admin/officer → **200**; a
  freshly uploaded internal file behaves the same (officer 200, contractor
  403). The old `/uploads` static mount was found and removed — uploads are
  only reachable through the permission-checked download route.
- **Fix made during this build:** the upload directory in the grievances
  route pointed at `backend/src/uploads` while the seed wrote sample files
  to `backend/uploads`, so seeded attachments 404'd for officers. Fixed to
  one canonical `backend/uploads` and re-verified (admin 200).

### 7. Duplicate detection — ✅ Verified
- **Rule:** same company + package + category + similar subject within 30
  days → show the earlier one, allow linking.
- **Evidence:** `tests/api.test.js` duplicate case; create response carries
  `duplicate_warning.matches`; the raise form shows the warning with the
  earlier grievance(s) and a "Link to earlier grievance" selector that sets
  `linked_grievance_id`; the detail screen links through to it.

### 8. Notifications outbox — ✅ Verified
- **Rule:** email + in-app rows on every status change/escalation;
  Notifications screen. No real email.
- **Evidence:** every status change/escalation inserts both channels
  (live DB: 4 email rows, 5 in-app rows in seed); `GET /api/notifications`
  + `POST /:id/read` + `GET /unread-count` all work (unread count returned
  correctly); Notifications screen lists, filters unread, marks read, and
  links into the grievance. No email is ever sent — by design.

### 9. Dashboard — ✅ Verified (API + build)
- **Rule:** open by level/category, ageing buckets 0–7 / 8–15 / 16–30 / 30+
  working days, breach rate per officer, avg resolution time (working days).
- **Evidence:** `GET /api/dashboard` returns all five aggregates with
  correct values against seed data (oldest-open list included). The
  Dashboard screen renders them as stat cards, an ageing-bucket chart, and
  per-officer breach-rate bars, with click-through filters into the list.
- **Caveat:** the rendered charts were verified by production build, not by
  a live browser click-through (no browser in this build session).

### 10. Audit trail + automated tests — ✅ Verified
- **Rule:** who/what/old/new/when, immutable; tests for the working-day
  calculator and escalation.
- **Evidence:** `UPDATE audit_log …` is rejected live ("audit_log is
  append-only", trigger `forbid_audit_mutation`); DELETE is likewise
  blocked. `npm test`: **86 pass, 0 fail** backend (workingDays, escalation,
  dashboard, outbox, api, nudge, auth) + **21 pass, 0 fail** frontend.
  Detail screen shows the full trail with actor and timestamp.
- **Fix pass 7:** attachment uploads and admin config changes
  (users/packages/routing rules) now write audit rows too
  (`audit_log.grievance_id` nullable, `scope` grievance/admin);
  `GET /api/admin/audit` + the Admin "Admin audit" tab list the config
  rows. The list is paginated (`?page=&page_size=`, 20/page in the UI)
  and breach is a first-class filter + badge on the list and detail
  pages; a routing rule with a null L2/L3 is refused with 400.

## Status flow & rules — ✅ Verified
- Submitted → Acknowledged → Under review ⇄ Awaiting contractor → Resolved
  → Closed / Reopened (10-working-day dispute window); auto-close after 10
  working days with no reply. Enforced server-side (`TRANSITIONS` table in
  `services/sla.js`); the UI only offers `allowed_transitions`. Full flow
  covered by `tests/api.test.js`.
- Categories: all seven present in the UI and API.
- Contractors see only their own company's grievances (scope clause in list
  and detail; api tests assert a 404 for another company's case).

## Frontend / UX — ✅ Build-verified, ⚠️ visual check pending
- Production build passes (`vite build`, 270 KB JS / 82 KB gzip).
- Dev server serves the app; `/api` proxy forwards to :4000; the frontend's
  exact create-grievance payload was exercised live and created GRV-2026-0009.
- Design system: consistent navy/gold theme, status colours, focus-visible
  rings, loading spinners, empty states, responsive breakpoints, every
  button wired to a real API call (no placeholder buttons).
- **Pending:** a human click-through in a real browser (login → raise →
  acknowledge → internal note → contractor view → test clock → sweep →
  dashboard). No browser was available in this build session.

## Deployment — ✅ Live (fix pass 6 deployed 1 Dec 2026 16:15 IST, commit `7c62417`)
- `docker-compose.yml` (db + api + web): YAML validated; **not booted** —
  no Docker daemon in this VM.
- GitHub repo https://github.com/yadavshruti6/rodic-grievance-redressal ·
  live app https://rodic-grievance-redressal.vercel.app/ · live API
  https://rodic-grievance-redressal.onrender.com — all healthy and
  live-verified after the fix-pass-6 deploy. Fix pass 7 is pushed
  (commit `4e4d1fb0`) and live-verified 18:22 IST 1 Dec except for the
  Admin section, which was broken by the missing `scope` column (see
  "Fix pass 8" below). Fix pass 8 is tested locally and awaiting its
  push + live re-verification after the Render redeploy.

## Honest gaps (do not claim these as done)
1. No live-browser visual QA of the UI yet.
2. `docker compose up` not executed end-to-end (no Docker in this VM).
3. Hosted deployment pending (GitHub + Render/Vercel attempt next).
4. Demo auth is bcrypt-hashed now (fix pass 7) with login rate limiting,
   but the password is still the shared `rodic123` for all seed accounts,
   the token lives in localStorage, and CORS is open — fine for the case
   study, must become real per-user secrets before any production use.

## Fix pass 7 (1 Dec 2026 evening)
- Awaiting-contractor nudge (3+ working days, exactly-once), breach as a
  first-class UI status (filter + badge), list pagination (20/page),
  audit rows for attachment uploads + admin config changes
  (`GET /api/admin/audit`, Admin audit tab), routing validation (null
  L2/L3 refused), bcrypt password hashing with transparent legacy upgrade
  + login rate limiting, one-off datafix script deleted.
- Suite now **82/82 backend + 19/19 frontend** (was 71/71 + 17/17).
  Live re-verification of fix pass 7 is still owed after its push.

## Fix pass 8 (1 Dec 2026 evening — live Admin failure)
- **Root cause:** fix pass 7 added the `audit_log.scope` column and
  relaxed `grievance_id` to NULLABLE in `schema.sql`, but the Render web
  service starts with `node src/index.js` and never ran `npm run
  migrate` — so the live database never got the column. Every Admin
  write and the Admin audit read then failed with "column a.scope does
  not exist", and because the Admin page loads all its tabs with one
  `Promise.all`, the whole Admin section went blank (users/packages/
  routing dropdowns empty, Admin audit untrustworthy). Live-verified
  18:22 IST 1 Dec: breach filter, pagination, rate limiting, downloads
  and the datafix deletion all PASS; only the Admin section was broken.
- **Fix:** the server now applies `schema.sql` idempotently on every
  boot — `src/index.js` calls `runMigrations()` (exported from the
  refactored `src/migrate.js`; the `npm run migrate` CLI is unchanged)
  before it listens. A failed migration refuses to start (exit 1)
  instead of serving against a stale schema; the statements are
  idempotent, so a restart retries cleanly. The Docker entrypoint's
  `node src/migrate.js` stays (harmless double run). Deploy overlap is
  safe: the migration only adds a column and relaxes a constraint,
  which the old code tolerates.
- **Proof:** new `tests/migrate.test.js` (3 tests) reproduces the live
  failure — a pre-fix-pass-7 `audit_log` is upgraded in place, legacy
  rows keep `scope='grievance'`, repeated runs change nothing, and a
  real server booted against an old-schema database heals it and serves
  working Admin endpoints (audit/users/packages 200, empty-L2/L3 routing
  rule → 400 with the clear message). The nudge was also proved
  end-to-end locally through the real server with the test clock
  (clock to 2 Dec 17:00 IST; sweep 1 nudges GRV-2026-0003, sweep 2
  nudges nothing; exactly 4 notifications + 1 audit row).
- Suite now **85/85 backend + 19/19 frontend** (was 82/82 + 19/19).
  Live re-verification of fix pass 8 is DONE 18:53–18:55 IST 1 Dec:
  Admin tabs all load with no banner, Users/Packages/Routing dropdowns
  populated, empty-L2/L3 rule refused, Admin audit lists rows, both
  demo logins work. One live gap found in the same check: the Admin UI
  has no package-delete feature, and the Admin audit tab only updates
  after a full page reload — both fixed in fix pass 9 below.

## Fix pass 9 (1 Dec 2026 evening — Admin completeness: package delete + audit live-refresh)
- **Gap 1 — no package delete.** The Admin "Users & packages" tab could
  only create packages. A verification package created live
  (PKG-TEST8, fix-pass-8 check) could not be removed from the UI at
  all. Fix: `DELETE /api/admin/packages/:code` (admin-only) + a Delete
  button with confirm in the Packages table. A package still named by
  a routing rule or a grievance is refused with a clear 400 naming the
  reference (the foreign keys would refuse it anyway); the deletion
  writes an `admin_package_deleted` audit row (scope 'admin').
- **Gap 2 — Admin audit tab went stale.** The audit list loaded once on
  mount and never again, so a user/package/rule added in the session
  only appeared after a full page reload. Fix: the list refetches
  whenever the audit tab is opened, after every admin mutation that
  writes an audit row, and via a manual "Refresh audit trail" button
  (`fetchAdminAudit()` in `api.js` deliberately bypasses the GET
  cache — a cached list is exactly how the tab went stale).
- **Proof:** backend 85 → 86 (new test in `tests/api.test.js`:
  unreferenced delete succeeds + leaves the list + audits; re-delete
  404; rule-referenced and grievance-referenced deletes 400 with the
  reference named; contractor delete 403); frontend 19 → 21 (new
  `fetchAdminAudit` tests: hits the endpoint, refetches on every call).
- Suite now **86/86 backend + 21/21 frontend** (was 85/85 + 19/19).
  Live verification of fix pass 9 (19:40–19:46 IST 1 Dec) FAILED on
  the delete half (1 of 3 checks passed): the audit live-refresh PASSED
  — PKG-TEST9, added live at 19:41 IST, appeared in the Admin audit
  tab without a reload — but the Delete button did NOTHING (8 clicks
  on PKG-TEST8, no dialog, no message, row persists; same on PKG-1).
  PKG-TEST7 never existed in this build. Root cause: the native
  `confirm()` call parks the renderer thread under automated/headless
  browsers — fixed in fix pass 10 below.

## Fix pass 10 (1 Dec 2026 night — in-app delete confirmation)
- **Root cause (proved in chrome-headless-shell, not guessed).**
  `deletePackage` / `deleteHoliday` gated the DELETE behind a native
  `confirm()`. With no dialog handler attached the modal opens and the
  renderer thread parks on it forever (a trivial `1+1` evaluate times
  out until `Page.handleJavaScriptDialog`); with auto-dismiss the call
  returns false. Either way the DELETE never fires, silently.
- **Fix.** Confirmations are in-app React state (`pendingDelete` in
  `pages/Admin.jsx`, `role="alertdialog"` modal); the table button only
  arms the dialog, its Delete button issues the DELETE via new
  `deleteAdminPackage` / `deleteAdminHoliday` helpers in `api.js`;
  Cancel sends nothing; the row leaves the list only after the server
  confirms. A guard test bans native dialogs from shipped frontend
  sources. Holiday deletion fixed the same way (same pattern).
- **Proof:** frontend 21 → 28 (7 new tests in
  `src/delete-confirm.test.js`); backend unchanged 86/86; Vite build
  passes. CDP run against a local fixed build: unreferenced PKG-TEST10
  deleted (dialog shown, no native dialog, exactly 1 DELETE, row
  removed, notice shown); Cancel → 0 DELETEs; referenced PKG-1 → 400
  naming "7 routing rules and 4 grievances", error shown, row kept.
- Suite now **86/86 backend + 28/28 frontend** (was 86/86 + 21/21).
  Live re-verification owed after push + Render redeploy: delete
  PKG-TEST8 and PKG-TEST9 from the live UI (list + Routing dropdown);
  exercise the 400 path on a referenced package live. Score stays
  96/100 (recording, mobile viewport, submission channel, DB expiry
  30 Dec still open).

## Verification note (30 Nov 2026, post-build audit)
- First full test run after the build: **25/27 passing**. The 2 failures were the two most important behaviours — SLA deadlines and clock pause.
- Root cause: `loadHolidays()` converted database DATE values with `toISOString()`, which shifts the date back one day in IST (+05:30). The 7 Dec holiday was loaded as 6 Dec, so 7 Dec counted as a working day and both deadlines were off by one day.
- Fix: use the IST-aware `toKey()` for holiday dates (one function, `src/workingDays.js`).
- Re-ran the full suite after the fix: **27/27 passing, 0 failing**.

## Redesign — Charcoal + Orange, Light & Dark (3 Dec 2026)
- Visual redesign only: no SLA rule, data model, business logic or factual
  copy changed. Base requirements only; no variant active.
- Light + Dark themes (separate token sets), toggle in the top bar + login,
  persisted in localStorage, default Light.
- All 11 sidebar items work with role gates; Escalations + Reports are new
  pages on existing endpoints; Packages has its own Admin tab.
- Dashboard: 7 KPI cards, category donut, ageing buckets, officer breach
  rate, average resolution time, oldest-open table.
- List: Contractor / Original Deadline / Current Deadline / SLA Countdown
  columns + sorting + URL presets. Detail: SLA hero + L1→L2→L3 timeline.
- Backend: one additive display field `sla_working_days_remaining`.
- Suite now **86/86 backend + 39/39 frontend** (was 86/86 + 28/28).
  Live verification owed after push + Vercel/Render redeploy.

## Theme persistence fix (3 Dec 2026)
- Live check caught: toggle switched the theme but localStorage was
  never read/written (injectable-only signatures vs no-arg App calls).
  Helpers now default to real localStorage; no-arg wiring test added.
- Suite now **86/86 backend + 39/39 frontend** (was 86/86 + 38/38).

## Live verification of the redesign (3 Dec 2026)
- Headless-Chrome CDP run vs the deployed frontend + backend: **14/14
  checks PASS** — both demo logins, all 11 sidebar items (role-gated),
  7 KPIs, donut + buckets + breach bars + avg resolution + oldest-open,
  12-column list with live SLA countdowns, detail SLA hero + L1→L2→L3
  timeline, dark mode on every surface + persistence after reload,
  390px mobile with no overflow, contractor sees zero internal notes.
- Backend field `sla_working_days_remaining` confirmed live (5 for
  GRV-2026-0001). Theme persistence bug caught live and fixed (46e73ca).
