/**
 * Small input-validation helpers (M-7). Each returns an error string or
 * null, so routes can answer 400 instead of letting bad input reach
 * Postgres and surface as a 500 (and, before the M-1 fix, leak schema
 * internals in the message). Written with plain string operations —
 * no regular expressions — so the helpers are trivially auditable.
 */

/** True when `v` is an integer written as a string (or a number). */
export function isIntString(v) {
  const s = String(v ?? '');
  if (s.length === 0) return false;
  for (const c of s) {
    if (c < '0' || c > '9') return false;
  }
  return true;
}

/** True when `v` is a real calendar date in YYYY-MM-DD form. */
export function isDateString(v) {
  if (typeof v !== 'string' || v.length !== 10) return false;
  if (v[4] !== '-' || v[7] !== '-') return false;
  for (let i = 0; i < 10; i++) {
    if (i === 4 || i === 7) continue;
    if (v[i] < '0' || v[i] > '9') return false;
  }
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** True when `v` is a string with at least one non-space character. */
export function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/** True when `v` is not a string, or a string of at most `n` characters. */
export function maxLength(v, n) {
  return typeof v !== 'string' || v.length <= n;
}
