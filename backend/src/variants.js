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
 *      days. Hook: slaMode() in this file. The working-hours engine is
 *      NOT implemented — when (and only when) B is confirmed, the
 *      deadline functions in workingDays.js gain a working-hours mode
 *      behind this flag. Until then the app stays on working days.
 *  C — Contractor can reopen only once; a second dispute goes straight
 *      to Level 3 with a 3-working-day deadline. Hook: reopenPolicy()
 *      in this file, used by the status route's reopen branch. When
 *      inactive every reopen follows the core rule (fresh 7-day window).
 *  D — Officer leave table with named alternates; history shows both
 *      names. Hook: the routing snapshot in the create route reads
 *      resolveOfficer() in this file, which today returns the rostered
 *      officer unchanged. When D is confirmed, a `leave` table
 *      (officer_id, alternate_id, from_date, to_date) is added and this
 *      helper resolves the alternate — the grievance stores both ids so
 *      the audit trail can show both names.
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
