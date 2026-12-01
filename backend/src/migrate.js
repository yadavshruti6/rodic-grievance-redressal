/**
 * Database migrations — `backend/schema.sql` is the single source of
 * truth, and this module is the only way it is applied.
 *
 * Every statement in schema.sql is idempotent (CREATE ... IF NOT EXISTS,
 * ADD COLUMN IF NOT EXISTS, ALTER ... DROP NOT NULL on an already-nullable
 * column, ON CONFLICT upserts), so applying it twice — or on a database
 * that already has the newest schema — changes nothing. That is what
 * makes it safe to run on every server boot.
 *
 * Why boot-time migration exists (fix pass 8, 1 Dec 2026): fix pass 7
 * added the `audit_log.scope` column and relaxed `grievance_id` to
 * NULLABLE in schema.sql, but the Render web service starts with
 * `node src/index.js` and never ran `npm run migrate` — so the live
 * database never got the column. The deployed code then failed every
 * Admin write and the Admin audit read with "column a.scope does not
 * exist", and because the Admin page loads all its tabs with one
 * Promise.all, the whole Admin section went blank (users/packages/
 * routing dropdowns empty). The Docker entrypoint runs this file, but
 * Render does not use the entrypoint. `src/index.js` now calls
 * runMigrations() before it listens, so any future schema change in
 * schema.sql reaches the live database on the next deploy with no
 * manual step. The entrypoint's `node src/migrate.js` stays — the
 * double run is harmless, and it keeps `docker compose` and the CLI
 * working if the entrypoint command ever changes.
 *
 * Safety notes:
 * - Never run destructive SQL here (no DROP TABLE / TRUNCATE). schema.sql
 *   only creates or relaxes; data is never deleted or rewritten except
 *   the one idempotent backfill (in_app notifications marked 'sent').
 * - If the migration fails, the server refuses to start (index.js exits
 *   1) instead of serving a half-migrated schema. Render restarts the
 *   service and the next boot retries — the statements are idempotent,
 *   so a retry resumes cleanly.
 * - Overlap safety: during a Render deploy the old process (old code,
 *   no boot migration) and the new process (new code) can briefly run
 *   side by side against the same database. The migration only ADDS a
 *   column and RELAXES a constraint, which the old code tolerates (its
 *   INSERTs never name the new column), so the overlap cannot break the
 *   old process. Single-instance free tier, so no concurrent-migration
 *   race is possible.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Apply schema.sql idempotently against `dbPool` (default: the app pool). */
export async function runMigrations(dbPool = pool) {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
  await dbPool.query(sql);
  console.log('[migrate] schema applied');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runMigrations()
    .then(() => pool.end())
    .catch((err) => {
      console.error('[migrate] failed:', err.message);
      process.exit(1);
    });
}
