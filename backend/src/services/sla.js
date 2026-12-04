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
  ACK_HOURS,
  RESOLVE_HOURS_L1,
  RESOLVE_HOURS_L2_L3,
  WORK_MINUTES_PER_DAY,
  addWorkingDays,
  addWorkingHours,
  computeDeadline,
  computeDeadlineHours,
  computeSlaStart,
  computeSlaStartHours,
  istAtHour,
  istDateKey,
  workingDaysBetween,
  workingMinutesBetween,
} from '../workingDays.js';
import { slaMode } from '../variants.js';

export const ACK_DAYS = 2;
export const RESOLVE_DAYS_L1 = 7;
export const RESOLVE_DAYS_L2_L3 = 5;
export const AUTO_CLOSE_DAYS = 10;
export const REOPEN_WINDOW_DAYS = 10;

export function resolveDaysForLevel(level) {
  return level === 1 ? RESOLVE_DAYS_L1 : RESOLVE_DAYS_L2_L3;
}

/** Variant B hour budget for a level (8.5 working hours = 1 working day). */
export function resolveHoursForLevel(level) {
  return level === 1 ? RESOLVE_HOURS_L1 : RESOLVE_HOURS_L2_L3;
}

/** Deadlines for a freshly submitted grievance. `level` is the level the
 * grievance starts at (1 by default; 2 under variant A, which skips L1).
 * The resolve deadline follows the SLA table for that level: 7 working
 * days at L1, 5 at L2/L3. The ack deadline is always the L1 ack (2 wd);
 * callers starting at L2 discard it (ack_deadline = null).
 * VARIANT-DEPENDENT (variant B): when B is active the same budgets are
 * counted in working hours (17 h ack, 59.5 h L1 resolve, 42.5 h L2/L3
 * resolve) from the working-hours SLA start; the returned `slaStart`
 * is still the IST date key (the DATE column), the deadlines are exact
 * timestamps. Inactive by default — core behaviour is unchanged. */
export function initialDeadlines(submittedAt, holidays, level = 1) {
  if (slaMode() === 'working-hours') {
    const slaStartDate = computeSlaStartHours(submittedAt, holidays);
    const ack = computeDeadlineHours(slaStartDate, ACK_HOURS, holidays);
    const resolve = computeDeadlineHours(slaStartDate, resolveHoursForLevel(level), holidays);
    return { slaStart: istDateKey(slaStartDate), ack, resolve };
  }
  const slaStart = computeSlaStart(submittedAt, holidays);
  const ack = computeDeadline(slaStart, ACK_DAYS, holidays);
  const resolve = computeDeadline(slaStart, resolveDaysForLevel(level), holidays);
  return { slaStart, ack, resolve };
}

/** Shift a deadline forward by `pausedDays` working days (18:00 IST). */
export function shiftDeadline(deadline, pausedDays, holidays) {
  if (!deadline || pausedDays <= 0) return deadline;
  return istAtHour(addWorkingDays(istDateKey(deadline), pausedDays, holidays), 18);
}

/** VARIANT-DEPENDENT (variant B): shift a deadline forward by
 * `pausedHours` of working-window time (09:30–18:00 IST, working days
 * only). Inactive by default. */
export function shiftDeadlineHours(deadline, pausedHours, holidays) {
  if (!deadline || pausedHours <= 0) return deadline;
  return addWorkingHours(new Date(deadline), pausedHours, holidays);
}

/** VARIANT-DEPENDENT (variant B): working hours the grievance has been
 * paused, from the exact pause instant (`paused_at`) to `now`, counting
 * only 09:30–18:00 IST on working days. Inactive by default. */
export function pausedWorkingHours(g, now, holidays) {
  if (!g.paused_at) return 0;
  return workingMinutesBetween(new Date(g.paused_at), now, holidays) / 60;
}

/** Ageing: working days from SLA start to `now`, minus paused days.
 * In variant B the paused time is stored in hours, so it is converted
 * back at 8.5 working hours per working day. */
export function ageWorkingDays(g, now, holidays) {
  const age = workingDaysBetween(g.sla_start_date, istDateKey(now), holidays);
  const pausedDays = (g.total_paused_working_days || 0)
    + (g.total_paused_working_hours || 0) / (WORK_MINUTES_PER_DAY / 60);
  return Math.max(0, age - pausedDays);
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
