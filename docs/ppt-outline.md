# Rodic Case Study — Presentation Outline (10–12 slides)

Assignment 2: Contractor Grievance Redressal Portal with SLA & Escalation.
Presenter: Shruti Yadav. Time: ~10 minutes + demo.

## Slide 1 — Title
- **Rodic Consultants — Contractor Grievance Redressal Portal**
- Assignment 2, Full Stack Developer case study
- Shruti Yadav · B.Tech ECE, IIIT Kota (2027)
- Stack: React (Vite) + Node.js/Express + PostgreSQL
- Live demo link + GitHub repo link (fill in after deploy)

## Slide 2 — The problem
- Contractors raise grievances (payment, RFI, drawings, land, utilities) by
  email / phone / paper — nothing is tracked, nothing has a deadline.
- Nobody knows who owns a case, how old it is, or whether it breached.
- Internal remarks leak to contractors; the same issue gets raised twice.
- **Goal:** one portal, one owner per case, a visible SLA clock, automatic
  escalation, and a complete audit trail.

## Slide 3 — Why Assignment 2
- Web (fits my MERN/PostgreSQL stack), most testable, most complete product.
- Assignment 1 needs a mobile app + APK; Assignment 3 needs RAG over 25 PDFs
  not provided; Assignment 4 is a subset of the workflow built here.
- Every requirement maps to a screen **and** an automated test.

## Slide 4 — System overview (architecture diagram)
- React SPA → Express REST API → PostgreSQL 16.
- Roles: Admin, Officer L1/L2/L3, Contractor.
- Key services: working-day calculator, SLA engine, escalation sweeper
  (60 s timer + on boot), duplicate detector, notifications outbox.
- `docker compose up` runs db + api + web.

## Slide 5 — The SLA engine (the heart of the product)
- Working days skip Sundays, 2nd + 4th Saturdays, DB holidays.
- Raised after 18:00 IST → clock starts next working day.
- L1: acknowledge 2 working days, resolve 7. L2/L3: resolve 5 each.
- Clock **pauses** while Awaiting contractor; deadlines shift by exactly the
  paused working days; original deadline is preserved and shown.
- Example on screen: raised Fri 4 Dec 17:00 → ack Tue 8 Dec, resolve Tue 15 Dec;
  2-day pause → resolve Thu 17 Dec.

## Slide 6 — Automatic escalation
- Timer every 60 s + sweep on boot — works with nobody logged in.
- L1 → L2 → L3 → Breached. Survives server restart.
- Never escalates twice, even with two servers: PostgreSQL advisory lock +
  `UNIQUE(grievance_id, from_level)`.
- Every escalation writes to the audit trail and the notifications outbox.

## Slide 7 — Privacy by construction
- Internal notes and internal attachments are filtered **server-side** — not
  hidden with CSS.
- Contractors get 403 on direct download links; uploads are never served
  statically.
- Live demo: officer uploads an internal file → contractor cannot see it,
  cannot download it.

## Slide 8 — Duplicates, notifications, dashboard
- Duplicate detection: same company + package + category + similar subject
  within 30 days → warning + link to the earlier case.
- Notifications outbox (in-app + email rows) on every status change and
  escalation; Notifications screen with unread filter.
- Dashboard: open by level/category, ageing buckets (0–7 / 8–15 / 16–30 /
  30+ working days), breach rate per officer, avg resolution time.

## Slide 9 — Test clock & audit trail
- Admin test clock: move server time forward, run the sweep, watch an
  escalation happen in seconds — the panel demo.
- Audit trail: who / what / old / new / when, append-only (DB trigger blocks
  UPDATE/DELETE).
- 101 automated tests: working-day calculator, escalation, full API flow
  (82 backend + 19 frontend tests passing).

## Slide 10 — What was hard (honestly)
- The working-day calendar: Sundays, 2nd/4th Saturdays, DB holidays, and the
  18:00 cut-off — solved with one pure `addWorkingDays` function, tested on
  edge cases (a Monday holiday after a weekend).
- The clock pause: deadlines had to shift by exactly the paused working days
  while the original stayed visible — solved by storing both dates.
- Escalation, exactly once: a 60-second sweeper plus boot sweep, two servers
  possible — solved with a Postgres advisory lock + a unique constraint.
  Proof: run the sweep twice, count the rows.
- Privacy: hiding things in the UI is not privacy — filtering happens on the
  server, and a public static folder serving uploads was found and removed
  during verification.
- Built in one focused overnight shift: rules first on paper, tests second,
  UI last.

## Slide 11 — Live demo (3–5 min)
- Follow `docs/recording-script.md`: raise → acknowledge → internal note →
  contractor view (internal content gone) → test clock → sweep → escalated →
  dashboard.
- Keep the demo to the script; the test clock is the showpiece.

## Slide 12 — Variants, limits & next steps
- Variants A–D as extension points: multi-package grievances (link table);
  escalation to Project Director on breach (level 4); OTP-based public status
  tracking (reuse the contractor serializer); bulk CSV import of legacy cases.
- Limits, stated plainly: demo passwords are `rodic123`; bcrypt hashing
  with login rate limiting (token in localStorage, open CORS — harden
  before production); no real email (outbox only); no live-browser
  visual QA yet.
- Next steps: finish the deploy, bcrypt + env secrets, real SMTP,
  per-package dashboards, mobile-friendly PWA.
- **Thank you — questions?**
