/**
 * Notification outbox (gap c, closed 1 Dec 2026).
 *
 * Before this module, `notify()` was a plain INSERT duplicated in two
 * files, with no idempotency key and no retry: `email` rows were records
 * only — nothing ever sent or retried them — and a retried status-change
 * request could double-notify because idempotency held only where the
 * caller was guarded (breach: DB indexes + conditional update;
 * escalation: unique claim).
 *
 * Two mechanisms now close the gap:
 *
 * 1. IDEMPOTENCY KEY — `notify()` accepts an optional key. When given,
 *    each (recipient, channel) row is stored with
 *    `${key}:${userId}:${channel}` and inserted with
 *    `ON CONFLICT DO NOTHING` against the partial unique index on
 *    `idempotency_key`, so calling notify() twice with the same key can
 *    never create a second row — even if the caller executes twice.
 *    Callers pass deterministic keys for events that can only happen
 *    once per grievance (create, escalate, breach, auto-close). The
 *    status-change route additionally honours an `Idempotency-Key`
 *    request header: a retried request with the same header returns the
 *    current grievance without re-executing the transition. Without a
 *    header each request gets a fresh random key, so a repeated
 *    transition still notifies (correct — the same transition can
 *    legitimately happen twice over a grievance's life).
 *
 * 2. RETRY — `email` rows are the outbox: they start `pending` and are
 *    picked up by `processOutbox()`, which calls an injected sender and
 *    marks rows `sent` on success. On failure the row stays queued with
 *    bounded exponential backoff (1m, 5m, 15m, 1h, 6h) and is marked
 *    `failed` after MAX_OUTBOX_ATTEMPTS (5). `in_app` rows are delivered
 *    at write time (`sent`) — they are records shown in the app, not
 *    something to send. There is NO real email provider in this build
 *    (README: "no real email is sent"), so the default sender declines
 *    every row (`skipped: true`) and `processOutbox()` leaves such rows
 *    exactly as they were — it never marks an email sent that did not
 *    go out. A real provider plugs in as the `sendEmail` argument
 *    (see POST /api/admin/outbox/retry and `cron-sweep.js`).
 *
 * `processOutbox()` assumes a single pass runs at a time — callers hold
 * the advisory lock first (see the admin retry endpoint, mirroring the
 * escalation sweep's `pg_try_advisory_xact_lock` pattern).
 */

export const MAX_OUTBOX_ATTEMPTS = 5;
/** Backoff in minutes after attempts 1..5. */
export const OUTBOX_BACKOFF_MINUTES = [1, 5, 15, 60, 360];
/** Advisory-lock key for outbox retry passes (cf. sweep lock 20261130). */
export const OUTBOX_LOCK_KEY = 20261201;

/**
 * Insert one notification row per (recipient, channel).
 * Returns the number of rows actually inserted (0 for a replayed key).
 */
export async function notify(client, userIds, grievanceId, kind, title, body, idempotencyKey = null) {
  let inserted = 0;
  for (const userId of [...new Set(userIds.filter(Boolean))]) {
    for (const channel of ['in_app', 'email']) {
      if (idempotencyKey) {
        const key = `${idempotencyKey}:${userId}:${channel}`;
        // Bare ON CONFLICT DO NOTHING: covers both the idempotency-key
        // index and the breach-once index (idx_notifications_breached_once)
        // — a replayed breach insert must not raise 23505 either.
        const { rowCount } = await client.query(
          `INSERT INTO notifications (user_id, grievance_id, kind, channel, title, body, idempotency_key, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT DO NOTHING`,
          [userId, grievanceId, kind, channel, title, body, key, channel === 'in_app' ? 'sent' : 'pending']
        );
        inserted += rowCount;
      } else {
        await client.query(
          `INSERT INTO notifications (user_id, grievance_id, kind, channel, title, body, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [userId, grievanceId, kind, channel, title, body, channel === 'in_app' ? 'sent' : 'pending']
        );
        inserted += 1;
      }
    }
  }
  return inserted;
}

/**
 * One outbox retry pass. `sendEmail(row)` returns one of:
 *   { ok: true }                          — delivered; row becomes `sent`
 *   { ok: false, error?: string }         — failed; attempt counted, backoff set
 *   { ok: false, skipped: true, error? }  — sender declined (e.g. no email
 *                                           provider configured); the row is
 *                                           left exactly as it was.
 * Returns { processed, sent, failed, skipped }.
 * `client` must be a pg client (pool or tx client); the caller serialises
 * passes with the advisory lock (OUTBOX_LOCK_KEY).
 */
export async function processOutbox(client, sendEmail, { batchSize = 50 } = {}) {
  const { rows } = await client.query(
    `SELECT * FROM notifications
      WHERE channel = 'email' AND status IN ('pending', 'failed')
        AND attempts < $1
        AND (next_attempt_at IS NULL OR next_attempt_at <= now())
      ORDER BY created_at
      LIMIT $2`,
    [MAX_OUTBOX_ATTEMPTS, batchSize]
  );
  const result = { processed: 0, sent: 0, failed: 0, skipped: 0 };
  for (const row of rows) {
    result.processed++;
    let outcome;
    try {
      outcome = await sendEmail(row);
    } catch (err) {
      outcome = { ok: false, error: err.message || 'sender threw' };
    }
    if (outcome && outcome.skipped) {
      result.skipped++;
      continue; // untouched: no attempt counted, no status change
    }
    if (outcome && outcome.ok) {
      await client.query(
        `UPDATE notifications
            SET status = 'sent', attempts = attempts + 1, last_attempt_at = now(), last_error = NULL
          WHERE id = $1`,
        [row.id]
      );
      result.sent++;
    } else {
      const attempts = row.attempts + 1;
      const status = attempts >= MAX_OUTBOX_ATTEMPTS ? 'failed' : 'pending';
      const delayMin = OUTBOX_BACKOFF_MINUTES[Math.min(attempts - 1, OUTBOX_BACKOFF_MINUTES.length - 1)];
      await client.query(
        `UPDATE notifications
            SET status = $2, attempts = $3, last_attempt_at = now(), last_error = $4,
                next_attempt_at = now() + ($5 || ' minutes')::interval
          WHERE id = $1`,
        [row.id, status, attempts, (outcome && outcome.error) || 'send failed', String(delayMin)]
      );
      result.failed++;
    }
  }
  return result;
}

/** Default sender: no email provider is configured in this build, so it
 * always declines. processOutbox() then leaves every row pending — it
 * never pretends an email went out. */
export async function noEmailProviderSender() {
  return { ok: false, skipped: true, error: 'no email provider configured' };
}
