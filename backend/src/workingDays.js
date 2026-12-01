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

/** Date at 00:00 IST on the given IST key. */
export function istMidnight(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - IST_OFFSET_MS);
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
