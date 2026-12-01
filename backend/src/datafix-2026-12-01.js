/**
 * One-off production data correction — 1 Dec 2026 (defects 1 + 5).
 *
 * Fixes the live rows that the 1 Dec 2026 re-seed wrote inconsistently,
 * WITHOUT wiping or re-seeding anything:
 *
 *  1. GRV-2026-0007's audit trail + L3 notification claimed the deadline
 *     moved to 3/12/2026 after the 26/11 escalation, while the grievance
 *     row says 27/11/2026. The row is right (the L3 deadline is 5 working
 *     days after the L2→L3 escalation, and the coherent escalation dates
 *     are 13/11 and 21/11 — see seed.js). This script corrects the audit
 *     rows and notification bodies/timestamps to the coherent dates.
 *  2. The live sweep recorded GRV-2026-0007's breach a second time on
 *     1 Dec 01:36 IST (the seed had fabricated the breach without the
 *     level-3 escalations claim row, so the sweep treated it as new).
 *     The duplicate breach audit row and duplicate breached
 *     notifications are removed (earliest kept). This is a correction of
 *     an erroneous double-record, not a rewrite of what happened — the
 *     kept rows are the original seeded ones.
 *  3. GRV-2026-0008's resolve_deadline was seeded as 7 working days from
 *     the seed day (10/12) instead of 7 working days from its reopen
 *     date (8/12, the live reopen rule). Corrected.
 *  4. Inserts the missing escalations claim row (GRV-2026-0007,
 *     from_level 3) so the sweep never re-breaches it.
 *  5. Creates the DB-level breach-idempotency indexes from schema.sql.
 *
 * Idempotent: every step only touches rows that still hold the old
 * values, and re-running it is a no-op. Run once against production:
 *
 *   DATABASE_URL=<render postgres url> npm run datafix:2026-12-01
 *
 * (On Render: open the backend service shell and run
 * `npm run datafix:2026-12-01` — DATABASE_URL is already set there.)
 * Never run against a database with real (non-demo) data without review:
 * it edits audit_log, which is append-only by trigger; the trigger is
 * dropped and recreated inside the same transaction for this correction.
 */
import { pool } from './db.js';

const TRIGGER_DDL = `CREATE TRIGGER audit_log_no_update
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_audit_mutation()`;

async function main() {
  const client = await pool.connect();
  const changes = [];
  try {
    await client.query('BEGIN');
    // The audit trigger blocks UPDATE/DELETE; drop it for this
    // correction and recreate it before committing.
    await client.query('DROP TRIGGER IF EXISTS audit_log_no_update ON audit_log');

    // -- 1. Dedupe breach audit rows: keep the earliest per grievance.
    let r = await client.query(
      `DELETE FROM audit_log a USING audit_log b
        WHERE a.action = 'breach' AND b.action = 'breach'
          AND a.grievance_id = b.grievance_id AND a.id > b.id`
    );
    if (r.rowCount) changes.push(`deleted ${r.rowCount} duplicate breach audit row(s)`);

    // -- 2. Dedupe breached notifications: keep the earliest per
    // (grievance, recipient, channel).
    r = await client.query(
      `DELETE FROM notifications a USING notifications b
        WHERE a.kind = 'breached' AND b.kind = 'breached'
          AND a.grievance_id = b.grievance_id
          AND a.user_id = b.user_id AND a.channel = b.channel
          AND a.id > b.id`
    );
    if (r.rowCount) changes.push(`deleted ${r.rowCount} duplicate breached notification row(s)`);

    // -- 3. Correct GRV-2026-0007's escalation history to the coherent
    // dates (L1→L2 13/11, L2→L3 21/11, L3 deadline 27/11).
    const { rows: [g7] } = await client.query(
      "SELECT id FROM grievances WHERE number = 'GRV-2026-0007'");
    if (g7) {
      const upd = async (sql, params, label) => {
        const res = await client.query(sql, params);
        if (res.rowCount) changes.push(`${label} (${res.rowCount} row(s))`);
      };
      await upd(
        `UPDATE audit_log SET created_at = '2026-11-13T12:30:00.000Z'
          WHERE grievance_id = $1 AND action = 'escalate' AND field = 'level'
            AND old_value = '1' AND new_value = '2'
            AND created_at = '2026-11-20T12:30:00.000Z'`,
        [g7.id], 'G7 L1→L2 audit timestamp 20/11 → 13/11');
      await upd(
        `UPDATE audit_log SET new_value = '2026-11-20T12:30:00.000Z',
            created_at = '2026-11-13T12:30:00.000Z'
          WHERE grievance_id = $1 AND action = 'escalate' AND field = 'resolve_deadline'
            AND old_value = '2026-11-07T12:30:00.000Z'
            AND new_value = '2026-11-26T12:30:00.000Z'
            AND created_at = '2026-11-20T12:30:00.000Z'`,
        [g7.id], 'G7 L1→L2 deadline audit 26/11 → 20/11');
      await upd(
        `UPDATE audit_log SET created_at = '2026-11-21T12:30:00.000Z'
          WHERE grievance_id = $1 AND action = 'escalate' AND field = 'level'
            AND old_value = '2' AND new_value = '3'
            AND created_at = '2026-11-26T12:30:00.000Z'`,
        [g7.id], 'G7 L2→L3 audit timestamp 26/11 → 21/11');
      await upd(
        `UPDATE audit_log SET new_value = '2026-11-27T12:30:00.000Z',
            created_at = '2026-11-21T12:30:00.000Z'
          WHERE grievance_id = $1 AND action = 'escalate' AND field = 'resolve_deadline'
            AND old_value = '2026-11-26T12:30:00.000Z'
            AND new_value = '2026-12-03T12:30:00.000Z'
            AND created_at = '2026-11-26T12:30:00.000Z'`,
        [g7.id], 'G7 L2→L3 deadline audit 3/12 → 27/11');
      await upd(
        `UPDATE notifications
            SET body = REPLACE(body, 'New deadline: 2026-11-26T12:30:00.000Z.', 'New deadline: 20/11/2026, 6:00:00 pm IST.'),
                created_at = '2026-11-13T12:30:00.000Z'
          WHERE grievance_id = $1 AND kind = 'escalated'
            AND title LIKE '%escalated to Level 2%'
            AND created_at = '2026-11-20T12:30:00.000Z'`,
        [g7.id], 'G7 L2 notification deadline + timestamp');
      await upd(
        `UPDATE notifications
            SET body = REPLACE(body, 'New deadline: 2026-12-03T12:30:00.000Z.', 'New deadline: 27/11/2026, 6:00:00 pm IST.'),
                created_at = '2026-11-21T12:30:00.000Z'
          WHERE grievance_id = $1 AND kind = 'escalated'
            AND title LIKE '%escalated to Level 3%'
            AND created_at = '2026-11-26T12:30:00.000Z'`,
        [g7.id], 'G7 L3 notification deadline 3/12 → 27/11');

      // -- 4. Missing escalations claim row for the L3 breach.
      r = await client.query(
        `INSERT INTO escalations (grievance_id, from_level, to_level, reason, created_at)
         VALUES ($1, 3, NULL, 'Deadline passed at final level', '2026-11-30T03:30:00.000Z')
         ON CONFLICT (grievance_id, from_level) DO NOTHING`,
        [g7.id]);
      if (r.rowCount) changes.push('inserted missing escalations claim row (GRV-2026-0007, level 3)');
    }

    // -- 5. GRV-2026-0008: reopen deadline 10/12 → 8/12 (live reopen rule).
    r = await client.query(
      `UPDATE grievances SET resolve_deadline = '2026-12-08T12:30:00.000Z'
        WHERE number = 'GRV-2026-0008'
          AND resolve_deadline = '2026-12-10T12:30:00.000Z'`);
    if (r.rowCount) changes.push('G8 resolve_deadline 10/12 → 8/12');

    // -- 6. DB-level breach idempotency indexes.
    await client.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_audit_breach_once
         ON audit_log (grievance_id) WHERE action = 'breach'`);
    await client.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_breached_once
         ON notifications (grievance_id, user_id, channel) WHERE kind = 'breached'`);
    changes.push('breach-idempotency indexes ensured');

    await client.query(TRIGGER_DDL);
    await client.query('COMMIT');
    console.log('[datafix 2026-12-01] done. Changes:');
    for (const c of changes) console.log('  -', c);
    if (changes.length === 1) console.log('  (nothing to correct — already applied)');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[datafix 2026-12-01] FAILED, rolled back:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
