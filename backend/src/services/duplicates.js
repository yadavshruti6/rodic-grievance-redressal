/**
 * Duplicate detection (requirement 7).
 *
 * If the same contractor raises a grievance on the same package and
 * category with a similar subject within 30 days, the earlier one is
 * shown and the contractor may link the new one to it instead.
 *
 * Similarity: token-based Jaccard on normalised words, plus a substring
 * shortcut. Threshold 0.45 keeps obvious re-wordings together without
 * flagging unrelated subjects in the same category.
 *
 * Exact-subject matches are NOT time-limited: an identical subject on
 * the same package/category/contractor is a duplicate however old the
 * earlier grievance is. (Root cause of the GRV-2026-0007 miss: it was
 * submitted 2026-10-29, 33 days before the 2026-12-01 re-raise, so the
 * old 30-day-only SQL window silently excluded an EXACT duplicate.)
 */

const STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'is', 'are',
  'was', 'not', 'yet', 'still', 'please', 'regarding', 're', 'about', 'with',
  'delay', 'payment', 'pending', 'due', 'bill', 'work', 'road', 'project',
]);

export const DUPLICATE_WINDOW_DAYS = 30;

export function normalizeSubject(subject) {
  return String(subject || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function isExactSubject(a, b) {
  return normalizeSubject(a) === normalizeSubject(b) && normalizeSubject(a) !== '';
}

function tokens(subject) {
  return new Set(
    String(subject)
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOP.has(w))
  );
}

export function subjectSimilarity(a, b) {
  const A = tokens(a);
  const B = tokens(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

export function isSimilarSubject(a, b, threshold = 0.45) {
  if (isExactSubject(a, b)) return true;
  const na = String(a).toLowerCase();
  const nb = String(b).toLowerCase();
  if (na.includes(nb) || nb.includes(na)) return true;
  return subjectSimilarity(a, b) >= threshold;
}

/**
 * Find candidate duplicates for a new grievance. Returns rows.
 *
 * Candidates are grievances from the same company + package + category
 * that are either (a) submitted within the 30-day window and have a
 * similar subject, or (b) have an EXACT same subject (case/whitespace
 * insensitive) regardless of age. The exact-match arm is what stops a
 * re-raise of an old grievance such as GRV-2026-0007 from slipping
 * through once the 30-day window has passed.
 */
export async function findDuplicates(client, { companyId, packageId, category, subject, since }) {
  const { rows } = await client.query(
    `SELECT id, number, subject, status, level, submitted_at
       FROM grievances
      WHERE company_id = $1 AND package_id = $2 AND category = $3
        AND (submitted_at >= $4 OR lower(btrim(subject)) = lower(btrim($5)))
      ORDER BY submitted_at DESC`,
    [companyId, packageId, category, since, subject]
  );
  return rows.filter((r) => isSimilarSubject(r.subject, subject));
}
