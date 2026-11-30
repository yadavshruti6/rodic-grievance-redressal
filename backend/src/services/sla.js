/**
 * SLA rules for grievances.
 *
 * - L1: acknowledge within 2 working days, resolve within 7.
 * - L2 / L3: 5 working days each.
 * - Clock pauses while status is "Awaiting contractor"; when the
 *   contractor replies, deadlines move forward by the working days paused.
 * - Resolved with no contractor reply for 10 working days -> auto-close.
 * - Contractor dispute within 10 working days of resolution -> reopen.
 */

import {
  addWorkingDays,
  computeDeadline,
  computeSlaStart,
  istAtHour,
  istDateKey,
  loadHolidays,
  workingDaysBetween,
} from '../workingDays.js';

export const ACK_DAYS = 2;
export const RESOLVE_DAYS_L1 = 7;
export const RESOLVE_DAYS_L2_L3 = 5;
export const AUTO_CLOSE_DAYS = 10;
export const REOPEN_WINDOW_DAYS = 10;

export function resolveDaysForLevel(level) {
  return level === 1 ? RESOLVE_DAYS_L1 : RESOLVE_DAYS_L2_L3;
}

/** Deadlines for a freshly submitted grievance. */
export function initialDeadlines(submittedAt, holidays) {
  const slaStart = computeSlaStart(submittedAt, holidays);
  const ack = computeDeadline(slaStart, ACK_DAYS, holidays);
  const resolve = computeDeadline(slaStart, RESOLVE_DAYS_L1, holidays);
  return { slaStart, ack, resolve };
}

/** The deadline the escalation sweep watches: ack first, then resolve. */
export function activeDeadline(g) {
  if (!g.acknowledged_at && g.ack_deadline) return { kind: 'ack', at: g.ack_deadline };
  return { kind: 'resolve', at: g.resolve_deadline };
}

/** Shift a deadline forward by `pausedDays` working days (18:00 IST). */
export function shiftDeadline(deadline, pausedDays, holidays) {
  if (!deadline || pausedDays <= 0) return deadline;
  return istAtHour(addWorkingDays(istDateKey(deadline), pausedDays, holidays), 18);
}

export async function holidaysFor(client) {
  return loadHolidays(client);
}

/** Working days the grievance has been paused, from pause_start to `now`. */
export function pausedWorkingDays(g, now, holidays) {
  if (!g.pause_start_date) return 0;
  return workingDaysBetween(g.pause_start_date, istDateKey(now), holidays);
}

/** Ageing: working days from SLA start to `now`, minus paused days. */
export function ageWorkingDays(g, now, holidays) {
  const age = workingDaysBetween(g.sla_start_date, istDateKey(now), holidays);
  return Math.max(0, age - (g.total_paused_working_days || 0));
}

// ------------------------------------------------------------------
// Status transitions. `TRANSITIONS[from]` lists allowed targets with the
// roles allowed to perform them. The server enforces this; the UI cannot
// bypass it.
// ------------------------------------------------------------------
export const TRANSITIONS = {
  Submitted: [
    { to: 'Acknowledged', roles: ['officer_l1', 'officer_l2', 'officer_l3', 'admin'] },
  ],
  Acknowledged: [
    { to: 'Under review', roles: ['officer_l1', 'officer_l2', 'officer_l3', 'admin'] },
    { to: 'Awaiting contractor', roles: ['officer_l1', 'officer_l2', 'officer_l3', 'admin'] },
    { to: 'Resolved', roles: ['officer_l1', 'officer_l2', 'officer_l3', 'admin'] },
  ],
  'Under review': [
    { to: 'Awaiting contractor', roles: ['officer_l1', 'officer_l2', 'officer_l3', 'admin'] },
    { to: 'Resolved', roles: ['officer_l1', 'officer_l2', 'officer_l3', 'admin'] },
  ],
  'Awaiting contractor': [
    // Contractor replies -> back under review (clock resumes).
    { to: 'Under review', roles: ['contractor', 'officer_l1', 'officer_l2', 'officer_l3', 'admin'] },
  ],
  Resolved: [
    { to: 'Closed', roles: ['contractor', 'admin'] },          // contractor accepts
    { to: 'Under review', roles: ['contractor', 'admin'] },    // contractor disputes (reopen)
  ],
  Reopened: [
    { to: 'Under review', roles: ['officer_l1', 'officer_l2', 'officer_l3', 'admin'] },
  ],
  Closed: [],
};

export function canTransition(from, to, role) {
  const options = TRANSITIONS[from] || [];
  return options.some((o) => o.to === to && o.roles.includes(role));
}

export function allowedTargets(from, role) {
  return (TRANSITIONS[from] || [])
    .filter((o) => o.roles.includes(role))
    .map((o) => o.to);
}
