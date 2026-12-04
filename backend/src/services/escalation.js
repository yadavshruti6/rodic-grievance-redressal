/**
 * Automatic escalation sweep.
 *
 * Runs on a timer (every 60s) and on server start. It must:
 *  - escalate without anyone opening the app (timer-driven),
 *  - survive a server restart (all state is in the DB; the sweep re-runs
 *    on boot and picks up overdue items),
 *  - never escalate twice, even with two server copies running:
 *      1. pg_try_advisory_xact_lock() lets only one sweeper run at a time;
 *      2. the escalations table has UNIQUE(grievance_id, from_level), so
 *         a concurrent insert is a no-op (ON CONFLICT DO NOTHING).
 *
 * Also auto-closes grievances resolved 10+ working days ago with no
 * contractor reply.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getNow } from '../clock.js';
import { pool, withTx } from '../db.js';
import { notify } from './notifications.js';
import { sweepOrphanUploads } from '../attachments.js';
import { resolveOfficerOn, slaMode } from '../variants.js';

// Canonical upload dir: backend/uploads (same dir the grievance routes
// write to). services/ is two levels below backend/.
const UPLOAD_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'uploads');
import {
  AUTO_CLOSE_DAYS,
  ageWorkingDays,
  resolveDaysForLevel,
  resolveHoursForLevel,
} from './sla.js';
import {
  addWorkingDays,
  computeDeadline,
  computeDeadlineHours,
  formatIST,
  istAtHour,
  istDateKey,
  loadHolidays,
  toKey,
  workingDaysBetween,
} from '../workingDays.js';

const SWEEP_LOCK_KEY = 20261130; // arbitrary advisory-lock key for this app

/** Deterministic idempotency keys (gap c): each of these events can
 * happen at most once per grievance, so a re-run sweep can never
 * double-notify even if the claim guard above were bypassed. */
const escKey = (g, from, to) => `escalate:${g.id}:${from}:${to}`;
const breachKey = (g) => `breach:${g.id}`;
const autoCloseKey = (g) => `auto_close:${g.id}`;
const nudgeKey = (g) => `nudge:${g.id}`;

async function audit(client, grievanceId, actorId, action, field, oldValue, newValue) {
  await client.query(
    `INSERT INTO audit_log (grievance_id, actor_id, action, field, old_value, new_value)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [grievanceId, actorId, action, field, oldValue, newValue]
  );
}

function officerForLevel(g, level) {
  if (level === 1) return g.level1_officer_id;
  if (level === 2) return g.level2_officer_id;
  return g.level3_officer_id;
}

/** All admin user ids — admins are notified of escalations, breaches
 * and auto-closes (defect 3: previously they received none of these). */
async function adminIds(client) {
  const { rows } = await client.query("SELECT id FROM users WHERE role = 'admin'");
  return rows.map((r) => r.id);
}

/**
 * One sweep pass. Returns { escalated, breached, autoClosed, nudged, checked, skipped }.
 * `escalated` / `breached` / `autoClosed` / `nudged` are arrays of
 * grievance numbers (the in-process scheduler and the cron log read their
 * .length); `checked` is the number of grievances examined in this pass.
 * Fix pass 3 (1 Dec 2026): the Admin screen used to read `r.escalated`
 * as a number and `r.checked` / `r.auto_closed` as fields that never
 * existed, so a no-op sweep rendered "escalated, 0 checked" with no
 * number at all. Fix pass 7 adds `nudged` (see the Awaiting-contractor
 * branch below).
 * `nowOverride` is used by tests to inject a fixed time.
 */
export async function runEscalationSweep(nowOverride) {
  const result = { escalated: [], breached: [], autoClosed: [], nudged: [], checked: 0, skipped: 0 };

  await withTx(async (client) => {
    // Only one sweeper at a time (per database).
    const { rows: lockRows } = await client.query(
      'SELECT pg_try_advisory_xact_lock($1) AS locked',
      [SWEEP_LOCK_KEY]
    );
    if (!lockRows[0].locked) {
      result.skipped = 1;
      return;
    }

    const now = nowOverride || (await getNow(client));
    const holidays = await loadHolidays(client);
    const nowKey = istDateKey(now);

    // Lock every actionable grievance row so two sweepers cannot race.
    // Fix pass 7: 'Awaiting contractor' rows are examined too — the
    // nudge branch below needs them (previously the sweep never looked
    // at a paused grievance, so one could stall silently forever).
    const { rows: due } = await client.query(
      `SELECT * FROM grievances
        WHERE status IN ('Submitted','Acknowledged','Under review','Reopened','Awaiting contractor')
           OR status = 'Resolved'
        FOR UPDATE SKIP LOCKED`
    );
    result.checked = due.length;

    for (const g of due) {
      if (g.status === 'Awaiting contractor') {
        // Fix pass 7 — the contractor nudge: while the clock is paused
        // no deadline applies, so nothing else in this sweep can move
        // the case. After 3+ working days waiting, send ONE reminder to
        // the contractor (and the admins) via the outbox. Idempotency
        // is the deterministic key `nudge:<id>` — notify() inserts
        // nothing on a repeat sweep, and the audit row is written only
        // when the notification actually inserted, so the trail shows
        // exactly one nudge per grievance, ever.
        const pausedDays = g.pause_start_date
          ? workingDaysBetween(toKey(g.pause_start_date), nowKey, holidays)
          : 0;
        if (pausedDays >= 3) {
          const inserted = await notify(client,
            [g.raised_by_id, ...(await adminIds(client))], g.id,
            'awaiting_contractor_nudge',
            `Reminder: Grievance ${g.number} awaits your reply`,
            `It has been ${pausedDays} working days since the officer asked for information on ${g.number}. Please reply so the grievance can move forward.`,
            nudgeKey(g));
          if (inserted > 0) {
            await audit(client, g.id, null, 'contractor_nudge', 'reminder', null,
              `${pausedDays} working days awaiting contractor`);
            result.nudged.push(g.number);
          }
        }
        continue;
      }

      if (g.status === 'Resolved') {
        // Auto-close: resolved 10+ working days ago, no reply.
        const daysSinceResolved = workingDaysBetween(
          istDateKey(new Date(g.resolved_at)), nowKey, holidays
        );
        if (daysSinceResolved >= AUTO_CLOSE_DAYS) {
          await client.query(
            `UPDATE grievances SET status='Closed', closed_at=$2, auto_closed=TRUE,
               updated_at=$2 WHERE id=$1`,
            [g.id, now]
          );
          await audit(client, g.id, null, 'auto_close', 'status', 'Resolved', 'Closed');
          await notify(client, [g.raised_by_id, officerForLevel(g, g.level), ...(await adminIds(client))], g.id,
            'auto_closed', `Grievance ${g.number} auto-closed`,
            `No reply within ${AUTO_CLOSE_DAYS} working days of the resolution, so the grievance was closed automatically.`,
            autoCloseKey(g));
          result.autoClosed.push(g.number);
        }
        continue;
      }

      // Active deadline: ack first, then resolve.
      const activeAt = !g.acknowledged_at && g.ack_deadline
        ? new Date(g.ack_deadline)
        : new Date(g.resolve_deadline);
      if (now <= activeAt) continue;

      const fromLevel = g.level;
      // Exactly-once guard: claim this (grievance, from_level) first.
      const claim = await client.query(
        `INSERT INTO escalations (grievance_id, from_level, to_level, reason)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (grievance_id, from_level) DO NOTHING RETURNING id`,
        [g.id, fromLevel, fromLevel < 3 ? fromLevel + 1 : null,
         fromLevel < 3 ? 'Deadline passed without action' : 'Deadline passed at final level']
      );
      if (claim.rowCount === 0) continue; // already escalated by another sweeper

      if (fromLevel < 3) {
        const toLevel = fromLevel + 1;
        // VARIANT-DEPENDENT (variant B): when B is active the fresh
        // deadline is counted in working hours from the escalation
        // instant (42.5 h at L2/L3); otherwise (core) it is 5 working
        // days from today at 18:00 IST. Inactive by default.
        const newDeadline = slaMode() === 'working-hours'
          ? computeDeadlineHours(now, resolveHoursForLevel(toLevel), holidays)
          : computeDeadline(nowKey, resolveDaysForLevel(toLevel), holidays);
        // VARIANT-DEPENDENT (variant D): when D is active and the
        // rostered officer for the new level is on leave, the case goes
        // to their named alternate; the rostered id stays in the
        // levelN_officer_id snapshot. Core: newOfficer is the rostered one.
        const resolved = await resolveOfficerOn(client, officerForLevel(g, toLevel), nowKey);
        const newOfficer = resolved.officerId;
        await client.query(
          `UPDATE grievances
              SET level=$2, current_officer_id=$3, resolve_deadline=$4,
                  ack_deadline=NULL, acknowledged_at=NULL, updated_at=$5
            WHERE id=$1`,
          [g.id, toLevel, newOfficer, newDeadline, now]
        );
        await audit(client, g.id, null, 'escalate', 'level', String(fromLevel), String(toLevel));
        await audit(client, g.id, null, 'escalate', 'resolve_deadline',
          new Date(g.resolve_deadline).toISOString(), newDeadline.toISOString());
        if (resolved.alternateOfficerId) {
          const { rows: names } = await client.query(
            'SELECT id, name FROM users WHERE id = ANY($1::int[])',
            [[resolved.rosteredOfficerId, resolved.alternateOfficerId]]
          );
          const rosteredName = names.find((u) => u.id === resolved.rosteredOfficerId)?.name
            ?? `officer #${resolved.rosteredOfficerId}`;
          const alternateName = names.find((u) => u.id === resolved.alternateOfficerId)?.name
            ?? `officer #${resolved.alternateOfficerId}`;
          await audit(client, g.id, null, 'route_alternate', 'current_officer_id',
            `${rosteredName} (rostered)`, `${alternateName} (alternate, on leave cover)`);
        }
        await notify(client, [g.raised_by_id, newOfficer, officerForLevel(g, fromLevel), ...(await adminIds(client))], g.id,
          'escalated', `Grievance ${g.number} escalated to Level ${toLevel}`,
          `The deadline passed without action, so the grievance moved from Level ${fromLevel} to Level ${toLevel}. New deadline: ${formatIST(newDeadline)} IST.`,
          escKey(g, fromLevel, toLevel));
        result.escalated.push({ number: g.number, from: fromLevel, to: toLevel });
      } else {
        // Breach exactly once — guarded at the DB-row level as well as
        // by the escalations claim above. Only the sweep that flips
        // breached false -> true writes the audit row and the
        // notifications. A grievance already flagged breached (e.g. a
        // seeded history that never inserted the level-3 claim row)
        // records nothing new, however many sweeps run — previously the
        // sweep re-recorded the breach on every boot until the claim
        // row existed, which duplicated GRV-2026-0007's breach entries.
        // The partial unique indexes in schema.sql
        // (idx_audit_breach_once, idx_notifications_breached_once) are
        // the database-level backstop for the same rule.
        const flipped = await client.query(
          'UPDATE grievances SET breached=TRUE, updated_at=$2 WHERE id=$1 AND breached=FALSE',
          [g.id, now]
        );
        if (flipped.rowCount === 0) continue;
        await audit(client, g.id, null, 'breach', 'breached', 'false', 'true');
        // Defect 3: a breach previously notified only the contractor and
        // the L3 officer — never the admin, even though the admin list
        // is supposed to show it. Admins are added here too.
        await notify(client, [g.raised_by_id, officerForLevel(g, 3), ...(await adminIds(client))], g.id,
          'breached', `Grievance ${g.number} breached`,
          'The Level 3 deadline passed without resolution. The grievance is marked Breached.',
          breachKey(g));
        result.breached.push(g.number);
      }
    }
  });

  return result;
}

export function startEscalationScheduler(intervalMs = 60_000) {
  const tick = async () => {
    try {
      const r = await runEscalationSweep();
      if (r.escalated.length || r.breached.length || r.autoClosed.length) {
        console.log('[sweep]', JSON.stringify(r));
      }
    } catch (err) {
      console.error('[sweep] error', err.message);
    }
  };
  tick(); // pick up anything overdue since the last run (restart-safe)
  const timer = setInterval(tick, intervalMs);
  // M-5: hourly orphan-upload sweep (files in backend/uploads with no
  // attachments row and older than one hour — a younger file may still
  // be mid-upload). Only the api process runs it; the same sweep is
  // available on demand at POST /api/admin/uploads/sweep.
  const sweepTick = async () => {
    try {
      const r = await sweepOrphanUploads(pool, UPLOAD_DIR);
      if (r.deleted) console.log('[uploads] orphan sweep deleted', r.deleted, 'file(s)');
    } catch (err) {
      console.error('[uploads] orphan sweep error', err.message);
    }
  };
  const sweepTimer = setInterval(sweepTick, 60 * 60 * 1000);
  // Both timers must be clearable together (tests call startEscalationScheduler
  // via index.js only; keep one handle).
  timer.unref?.();
  sweepTimer.unref?.();
  return timer;
}

export { ageWorkingDays, addWorkingDays, istAtHour };
