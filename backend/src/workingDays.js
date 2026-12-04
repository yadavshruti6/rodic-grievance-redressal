/**
 * Working-day arithmetic in IST (Asia/Kolkata).
 *
 * Rules (from the assignment):
 *  - Working days skip Sundays, 2nd and 4th Saturdays, and holidays
 *    stored in the database.
 *  - All times are IST. IST has no daylight saving, so a fixed +05:30
 *    offset is exact.
 *  - A grievance raised after 18:00 IST counts from the next working day.
 *
 * Dates are handled as IST calendar keys 'YYYY-MM-DD'. Deadlines are
 * timestamps at 18:00 IST on the computed working day.
 *
 * Pure functions — no database access — so they are unit-testable.
 */

export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Normalise a value to an IST date key. Accepts 'YYYY-MM-DD' strings,
 * ISO strings, or Date objects (pg returns DATE columns as Dates).
 */
export function toKey(value) {
  if (value instanceof Date) return istDateKey(value);
  return String(value).slice(0, 10);
}

/** 'YYYY-MM-DD' of `date` in IST. */
export function istDateKey(date) {
  const d = new Date(new Date(date).getTime() + IST_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** IST hour (0-23) of `date`. */
export function istHour(date) {
  const d = new Date(new Date(date).getTime() + IST_OFFSET_MS);
  return d.getUTCHours();
}

/** Date at `hour`:00 IST on the given IST key. */
export function istAtHour(key, hour) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hour) - IST_OFFSET_MS);
}

/** Weekday (0=Sun..6=Sat) of an IST key. */
export function weekdayOf(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Next IST calendar day after `key`. */
export function nextDay(key) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + 24 * 60 * 60 * 1000);
  return istDateKey(t);
}

/** Previous IST calendar day before `key`. */
export function prevDay(key) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) - 24 * 60 * 60 * 1000);
  return istDateKey(t);
}

/** Is `key` the nth Saturday of its month (n = 2 or 4)? */
export function isNthSaturday(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  if (weekdayOf(key) !== 6) return false;
  // First Saturday of the month:
  const first = new Date(Date.UTC(y, m - 1, 1));
  const firstSat = 1 + ((6 - first.getUTCDay() + 7) % 7);
  const nthSat = firstSat + 7 * (n - 1);
  return d === nthSat;
}

/** Is `key` a working day? holidays is a Set of 'YYYY-MM-DD' keys. */
export function isWorkingDay(key, holidays = new Set()) {
  key = toKey(key);
  if (holidays.has(key)) return false;
  const wd = weekdayOf(key);
  if (wd === 0) return false; // Sunday
  if (wd === 6 && (isNthSaturday(key, 2) || isNthSaturday(key, 4))) return false;
  return true;
}

/** First working day on or after `key`. */
export function nextWorkingDay(key, holidays = new Set()) {
  let cur = toKey(key);
  while (!isWorkingDay(cur, holidays)) cur = nextDay(cur);
  return cur;
}

/**
 * Add `n` working days to `startKey`.
 * The first working day after the start counts as day 1, so the count is
 * correct even when the start itself is a weekend/holiday.
 * addWorkingDays('2026-12-04', 2) with Mon 7 Dec a holiday = '2026-12-08'
 * (Sat 5 = day 1, Tue 8 = day 2).
 */
export function addWorkingDays(startKey, n, holidays = new Set()) {
  startKey = toKey(startKey);
  if (n === 0) return nextWorkingDay(startKey, holidays);
  let cur = startKey;
  let counted = 0;
  while (counted < n) {
    cur = nextDay(cur);
    if (isWorkingDay(cur, holidays)) counted++;
  }
  return cur;
}

/**
 * Count working days in (startKey, endKey] — days strictly after start,
 * up to and including end. Returns 0 when endKey <= startKey.
 */
export function workingDaysBetween(startKey, endKey, holidays = new Set()) {
  startKey = toKey(startKey);
  endKey = toKey(endKey);
  if (endKey <= startKey) return 0;
  let count = 0;
  let cur = nextDay(startKey);
  while (cur <= endKey) {
    if (isWorkingDay(cur, holidays)) count++;
    cur = nextDay(cur);
  }
  return count;
}

/**
 * SLA start date for a grievance submitted at `submittedAt`.
 * After 18:00 IST the clock starts on the next working day; otherwise it
 * starts on the submission day (or the next working day if that day is a
 * holiday/weekend).
 */
export function computeSlaStart(submittedAt, holidays = new Set()) {
  const key = istDateKey(submittedAt);
  if (istHour(submittedAt) >= 18) return nextWorkingDay(nextDay(key), holidays);
  return nextWorkingDay(key, holidays);
}

/**
 * Deadline timestamp (18:00 IST) that is `n` working days after the SLA
 * start date.
 * VARIANT-DEPENDENT (variant B) — inactive until Rodic confirms A/B/C/D:
 * if variant B is ever activated (see backend/src/variants.js), SLA is
 * counted in working hours (09:30–18:00) instead of working days, and
 * this function gains a working-hours mode behind the slaMode() flag.
 * Until then the app always counts working days, as specified.
 */
export function computeDeadline(slaStartKey, n, holidays = new Set()) {
  return istAtHour(addWorkingDays(slaStartKey, n, holidays), 18);
}

// ------------------------------------------------------------------
// Variant B — working-hours SLA (09:30–18:00 IST).
// Inactive unless variant B is active (see backend/src/variants.js).
// One working day = 8.5 working hours, so the PDF's day budgets convert
// as: L1 ack 2 wd = 17 h, L1 resolve 7 wd = 59.5 h, L2/L3 resolve
// 5 wd = 42.5 h. That conversion is a documented assumption: the PDF
// states the variant as "counted in working hours (09:30–18:00)"
// without giving hour budgets. Working days are skipped exactly as in
// day mode (Sundays, 2nd + 4th Saturdays, DB holidays).
// ------------------------------------------------------------------

/** Working window, minutes since IST midnight. */
export const WORK_DAY_START_MINUTES = 9 * 60 + 30; // 09:30 IST
export const WORK_DAY_END_MINUTES = 18 * 60; // 18:00 IST
export const WORK_MINUTES_PER_DAY = WORK_DAY_END_MINUTES - WORK_DAY_START_MINUTES; // 510 = 8.5 h

/** Hour budgets for variant B (see the conversion note above). */
export const ACK_HOURS = 17; // 2 working days
export const RESOLVE_HOURS_L1 = 59.5; // 7 working days
export const RESOLVE_HOURS_L2_L3 = 42.5; // 5 working days

/** IST minutes since midnight (0–1439) of `date`. */
export function istMinutes(date) {
  const d = new Date(new Date(date).getTime() + IST_OFFSET_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** Date at `minutes` past IST midnight on the given IST key. */
export function istAtMinutes(key, minutes) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + (minutes * 60 * 1000) - IST_OFFSET_MS);
}

/**
 * SLA start instant for a grievance submitted at `submittedAt`, in
 * working-hours mode: before 09:30 starts at 09:30 the same working day;
 * 09:30–18:00 starts at the submission time; at/after 18:00 (or on a
 * non-working day) starts at 09:30 on the next working day.
 */
export function computeSlaStartHours(submittedAt, holidays = new Set()) {
  const key = istDateKey(submittedAt);
  if (!isWorkingDay(key, holidays)) return istAtMinutes(nextWorkingDay(key, holidays), WORK_DAY_START_MINUTES);
  const mins = istMinutes(submittedAt);
  if (mins < WORK_DAY_START_MINUTES) return istAtMinutes(key, WORK_DAY_START_MINUTES);
  if (mins >= WORK_DAY_END_MINUTES) return istAtMinutes(nextWorkingDay(nextDay(key), holidays), WORK_DAY_START_MINUTES);
  return new Date(submittedAt);
}

/**
 * Add `hours` of working-window time to `startDate`, skipping
 * non-working days and the hours outside 09:30–18:00 IST. The start
 * instant itself is normalised the same way as computeSlaStartHours
 * (a start before 09:30 begins at 09:30; a start at/after 18:00 — or on
 * a non-working day — begins at 09:30 on the next working day).
 */
export function addWorkingHours(startDate, hours, holidays = new Set()) {
  let remaining = Math.round(hours * 60); // whole minutes
  if (remaining <= 0) return new Date(startDate);
  let cur = new Date(startDate);
  // Guard against an unbounded loop on pathological input.
  for (let guard = 0; guard < 3660 && remaining > 0; guard++) {
    const key = istDateKey(cur);
    if (!isWorkingDay(key, holidays)) {
      cur = istAtMinutes(nextWorkingDay(key, holidays), WORK_DAY_START_MINUTES);
      continue;
    }
    const mins = istMinutes(cur);
    if (mins < WORK_DAY_START_MINUTES) {
      cur = istAtMinutes(key, WORK_DAY_START_MINUTES);
      continue;
    }
    if (mins >= WORK_DAY_END_MINUTES) {
      cur = istAtMinutes(nextWorkingDay(nextDay(key), holidays), WORK_DAY_START_MINUTES);
      continue;
    }
    const available = WORK_DAY_END_MINUTES - mins;
    const take = Math.min(remaining, available);
    cur = new Date(cur.getTime() + take * 60 * 1000);
    remaining -= take;
  }
  return cur;
}

/** Deadline instant `hours` of working-window time after `slaStartDate`. */
export function computeDeadlineHours(slaStartDate, hours, holidays = new Set()) {
  return addWorkingHours(slaStartDate, hours, holidays);
}

/**
 * Working-window minutes in [startDate, endDate): only the minutes
 * inside 09:30–18:00 IST on working days count. Used for variant-B
 * pause accounting (a pause from Fri 17:00 to Tue 09:30 with Monday a
 * holiday is exactly 60 minutes, not 3.5 days).
 */
export function workingMinutesBetween(startDate, endDate, holidays = new Set()) {
  const start = new Date(startDate);
  const end = new Date(endDate);
  if (end <= start) return 0;
  let total = 0;
  let key = istDateKey(start);
  const endKey = istDateKey(end);
  while (key <= endKey) {
    if (isWorkingDay(key, holidays)) {
      const winStart = istAtMinutes(key, WORK_DAY_START_MINUTES);
      const winEnd = istAtMinutes(key, WORK_DAY_END_MINUTES);
      const from = start > winStart ? start : winStart;
      const to = end < winEnd ? end : winEnd;
      if (to > from) total += (to - from) / 60000;
    }
    key = nextDay(key);
  }
  return total;
}

/** Human-readable IST timestamp for user-facing text, e.g. '27/11/2026, 6:00:00 pm'.
 * Raw ISO strings (2026-12-03T12:30:00.000Z) must never reach a user —
 * every notification body and audit value shown on screen goes through
 * this (or the frontend fmtDate/fmtValue) instead of toISOString(). */
export function formatIST(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

/** Load holiday keys from the DB into a Set.
 * NOTE: pg returns DATE columns as Date objects at local midnight; calling
 * toISOString() on one shifts it back a day in IST (+05:30), so use toKey()
 * (IST-aware) instead — otherwise a holiday lands on the wrong date. */
export async function loadHolidays(client) {
  const { rows } = await client.query('SELECT day FROM holidays');
  return new Set(rows.map((r) => toKey(r.day)));
}
