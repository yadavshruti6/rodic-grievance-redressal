# Screen-Recording Script (3–5 minutes)

Assignment 2 demo — Contractor Grievance Redressal Portal.
Record at 1920×1080, browser full-screen, narration in a calm, clear voice.
Total target: ~4 minutes.

## 0:00–0:20 — Opening (Dashboard, admin view)
- Sign in as **Admin** (`admin@rodic.demo` / `rodic123`).
- *Say:* "This is the Rodic grievance portal. The dashboard shows open cases
  by level and category, ageing in working days, breach rate per officer and
  average resolution time."
- Hover the ageing buckets and the breach-rate bars.

## 0:20–1:00 — Raise a grievance (contractor view)
- Sign out, sign in as contractor **Rohan Shakti** (`rohan@shakti.demo`).
- Click **+ Raise grievance**. Package PKG-1, category **Payment delay**,
  subject "Payment for RA Bill 14 pending 45 days", amount ₹9,50,000.
- *Say:* "The contractor raises a case in under a minute. Routing is
  automatic — PKG-1 payment delays go to the Level 1 officer."
- Submit. Point at the new case: **ack by 2 working days, resolve by 7**,
  and the note that a case raised after 18:00 starts next working day.

## 1:00–1:50 — Officer work + internal privacy
- Sign in as officer **Rajesh Kumar** (L1, `rajesh@rodic.demo`).
- Open the new case → **Acknowledge** → add a note ticked **Internal** →
  upload a file ticked **Internal**.
- *Say:* "Internal notes and files are for officers only. They are filtered
  on the server, not hidden in the browser."
- Sign back in as Rohan, open the same case: the internal note and file are
  **gone**. *Say:* "The contractor sees only the public discussion — and
  even a direct download link returns 403."

## 1:50–3:00 — Test clock & automatic escalation (the showpiece)
- Sign in as **Admin** → **Admin → Test clock**.
- *Say:* "To prove escalation without waiting a week, the admin can move
  server time." Set the clock just past the resolve deadline, save, then
  **Run escalation sweep now**.
- Open the case: it is now **Level 2**, with the escalation in the audit
  trail and a notification for the contractor and the new officer.
- *Say:* "Escalation runs every 60 seconds and on boot, even with nobody
  logged in — and a database lock means two servers can never escalate the
  same case twice."

## 3:00–3:40 — Dashboard & close
- Back to the **Dashboard**: point at the ageing buckets and breach rate.
- Open the case as the L2 officer, **Mark resolved** with a reply, then as
  the contractor **Accept & close**.
- *Say:* "The full flow — raise, acknowledge, resolve, close — with the SLA
  clock, pause, escalation and audit trail behind every step."

## 3:40–4:00 — Wrap
- Show the repo/README and the test run (`npm test` — 137 backend + 46 frontend passing).
- *Say:* "React, Node.js and PostgreSQL, 183 automated tests, and the four
  variants built as configurable extension points. Thank you."

## Recording tips
- Do the whole run once before recording; re-seed if the data gets messy
  (`npm run setup` in `backend/`).
- Keep the mouse still while talking; pause the recording between sign-ins
  instead of showing password typing.
- If the sweep shows "0 escalated", the test clock is not past the deadline
  — check the resolve deadline on the case first.
