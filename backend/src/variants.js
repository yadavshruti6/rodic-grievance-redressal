/**
 * Variant configuration — Assignment 2, Variants A–D (assignment PDF).
 *
 * The assigned variant is UNCONFIRMED. The PDF lists four variants and
 * says "Rodic assigns you one", but no allocation has been received (no
 * email from Rodic, nothing in the project documents). ALL FOUR variants
 * are therefore CONFIGURABLE and INACTIVE: ACTIVE_VARIANT is null by
 * default and the app runs the core rules exactly as specified.
 *
 * To turn one on later (only once Rodic confirms it), set the
 * RODIC_VARIANT environment variable to A, B, C or D — or call
 * setActiveVariant(). No restructuring is needed: every variant-dependent
 * code path reads this module through the helpers below, and each such
 * path is marked "VARIANT-DEPENDENT — inactive until Rodic confirms
 * A/B/C/D" at the call site.
 *
 * PDF definitions (authoritative — the README's earlier descriptions of
 * A/B were wrong and have been corrected):
 *
 *  A — Amount over Rs 25 lakh skips Level 1 and starts at Level 2.
 *      Hook: initialLevelFor(amount) in this file, used by the create
 *      route. When inactive it always returns 1.
 *  B — SLA counted in working hours (09:30–18:00) instead of working
 *      days. Hook: slaMode() in this file. The working-hours engine IS
 *      implemented (workingDays.js: computeSlaStartHours,
 *      addWorkingHours, computeDeadlineHours, workingMinutesBetween;
 *      sla.js: initialDeadlines / shiftDeadlineHours /
 *      pausedWorkingHours are variant-aware) and covered by tests, but
 *      it only runs when B is active. Until then the app stays on
 *      working days. Hour budgets (documented assumption — the PDF
 *      gives no hour figures): 1 working day = 8.5 working hours, so
 *      L1 ack 2 wd = 17 h, L1 resolve 7 wd = 59.5 h, L2/L3 resolve
 *      5 wd = 42.5 h.
 *  C — Contractor can reopen only once; a second dispute goes straight
 *      to Level 3 with a 3-working-day deadline. Hook: reopenPolicy()
 *      in this file, used by the status route's reopen branch. When
 *      inactive every reopen follows the core rule (fresh 7-day window).
 *  D — Officer leave table with named alternates; history shows both
 *      names. Hook: resolveOfficerOn() in this file (async, DB-backed),
 *      used by the create route and the escalation sweep. The `leave`
 *      table (officer_id, alternate_id, from_date, to_date) exists in
 *      schema.sql; the admin routes in routes/admin.js manage it. When
 *      D is inactive the rostered officer is returned unchanged. When
 *      D is active and the rostered officer is on leave on `dateKey`,
 *      the alternate is returned — unless the alternate is themselves
 *      on leave that day, in which case routing falls back to the
 *      rostered officer (one level only, no chains).
 *
 * Nothing in this file changes behaviour while ACTIVE_VARIANT is null.
 */

export const VARIANT_DEFINITIONS = {
  A: 'Amount over Rs 25 lakh skips Level 1 and starts at Level 2.',
  B: 'SLA counted in working hours (09:30–18:00) instead of working days.',
  C: 'Contractor can reopen only once; a second dispute goes straight to Level 3 with a 3-working-day deadline.',
  D: 'Officer leave table with named alternates; history shows both names.',
};

export const HIGH_VALUE_THRESHOLD = 2500000; // Rs 25 lakh (variant A)
export const VARIANT_C_SECOND_DISPUTE_DAYS = 3; // working days (variant C)

let activeVariant = process.env.RODIC_VARIANT || null;

export function getActiveVariant() {
  return activeVariant;
}

/** Activate one variant ('A' | 'B' | 'C' | 'D') or null to go back to core. */
export function setActiveVariant(v) {
  if (v !== null && !VARIANT_DEFINITIONS[v]) {
    throw new Error(`Unknown Rodic variant: ${v}. Expected one of A, B, C, D or null.`);
  }
  activeVariant = v;
  return activeVariant;
}

/** 'working-days' (core) or 'working-hours' (variant B, when active). */
export function slaMode() {
  return activeVariant === 'B' ? 'working-hours' : 'working-days';
}

// VARIANT-DEPENDENT — inactive until Rodic confirms A/B/C/D.
/** Level a new grievance starts at. Core: always 1. Variant A: 2 when
 * the amount involved is over Rs 25 lakh. */
export function initialLevelFor(amountInvolved) {
  if (activeVariant === 'A' && Number(amountInvolved) > HIGH_VALUE_THRESHOLD) return 2;
  return 1;
}

// VARIANT-DEPENDENT — inactive until Rodic confirms A/B/C/D.
/** What a contractor dispute (reopen) of a Resolved grievance does.
 * Core: { allowed: true } — reopen with a fresh 7-working-day window.
 * Variant C: the first dispute reopens as usual; a second dispute
 * (reopened_count >= 1) goes straight to Level 3 with a 3-working-day
 * deadline instead of reopening. */
export function reopenPolicy(grievance) {
  if (activeVariant === 'C' && (grievance.reopened_count || 0) >= 1) {
    return { allowed: false, redirectToLevel3: true, deadlineDays: VARIANT_C_SECOND_DISPUTE_DAYS };
  }
  return { allowed: true, redirectToLevel3: false, deadlineDays: null };
}

// VARIANT-DEPENDENT — inactive until Rodic confirms A/B/C/D.
/** Resolve the officer who handles a grievance at a level, applying the
 * leave table when variant D is active. Today (no leave table) it returns
 * the rostered officer unchanged; the caller stores both the rostered
 * officer and the resolved one so history can show both names. */
export function resolveOfficer(rosteredOfficerId) {
  return { officerId: rosteredOfficerId, rosteredOfficerId, alternateOfficerId: null };
}

// VARIANT-DEPENDENT — inactive until Rodic confirms A/B/C/D.
/** Async, DB-backed version of resolveOfficer(): resolve the officer who
 * actually handles a grievance arriving or escalating on `dateKey`
 * (an IST 'YYYY-MM-DD' key). Core (D inactive): the rostered officer
 * unchanged, without touching the database. Variant D: if the rostered
 * officer is on leave that day, return their named alternate — unless
 * the alternate is themselves on leave, in which case fall back to the
 * rostered officer. `client` is a pg client/pool (the caller's
 * transaction when one is open). */
export async function resolveOfficerOn(client, rosteredOfficerId, dateKey) {
  const base = { officerId: rosteredOfficerId, rosteredOfficerId, alternateOfficerId: null };
  if (activeVariant !== 'D' || !rosteredOfficerId) return base;
  const { rows } = await client.query(
    `SELECT alternate_id FROM leave
      WHERE officer_id = $1 AND from_date <= $2 AND to_date >= $2
      ORDER BY from_date DESC LIMIT 1`,
    [rosteredOfficerId, dateKey]
  );
  if (!rows[0]) return base;
  const alternateId = rows[0].alternate_id;
  // Fallback if the alternate is unavailable (on leave the same day):
  // the rostered officer keeps the case. One level only, no chains.
  const { rows: altOnLeave } = await client.query(
    `SELECT 1 FROM leave WHERE officer_id = $1 AND from_date <= $2 AND to_date >= $2 LIMIT 1`,
    [alternateId, dateKey]
  );
  if (altOnLeave.length) return base;
  return { officerId: alternateId, rosteredOfficerId, alternateOfficerId: alternateId };
}
