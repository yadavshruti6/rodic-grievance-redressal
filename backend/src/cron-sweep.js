#!/usr/bin/env node
/**
 * Render Cron Job entry point (gap a, 1 Dec 2026).
 *
 * The escalation sweep's primary trigger is the in-process 60 s timer in
 * the web service (see services/escalation.js) — that behaviour is
 * unchanged. This script is the PERSISTENT backstop: a Render Cron Job
 * runs it every 5 minutes (see render.yaml), so overdue grievances are
 * still escalated when the web service is down or asleep (the Render
 * free tier spins down after inactivity).
 *
 * It does not run the sweep in-process. It calls the same endpoint an
 * admin can trigger by hand — POST /api/admin/sweep — authenticated
 * with the shared CRON_SECRET bearer token (see routes/admin.js).
 * The endpoint itself holds the advisory lock and the exactly-once
 * claim, so a cron tick racing the in-process timer is harmless.
 *
 * Required environment:
 *   API_URL     — base URL of the API, e.g.
 *                 https://rodic-grievance-redressal.onrender.com
 *   CRON_SECRET — must match the CRON_SECRET value set on the web
 *                 service (Render dashboard → Environment, both
 *                 services). Without it the script refuses to run.
 *
 * Exit codes: 0 = sweep ran, 1 = sweep endpoint failed / unreachable,
 * 2 = CRON_SECRET not set.
 */
const API_URL = (process.env.API_URL || 'http://127.0.0.1:4000').replace(/\/$/, '');
const secret = process.env.CRON_SECRET;

if (!secret) {
  console.error('[cron-sweep] CRON_SECRET is not set — refusing to call the sweep endpoint without it.');
  process.exit(2);
}

const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 60_000);
let res;
try {
  res = await fetch(`${API_URL}/api/admin/sweep`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}` },
    signal: controller.signal,
  });
} catch (err) {
  console.error('[cron-sweep] request failed:', err.message);
  process.exit(1);
} finally {
  clearTimeout(timeout);
}
const body = await res.text();
console.log(`[cron-sweep] ${res.status} ${body}`);
process.exit(res.ok ? 0 : 1);
