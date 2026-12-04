/** Shared setup for integration tests (test DB: rodic_test). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../src/auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function testPool() {
  const { pool } = await import('../src/db.js');
  return pool;
}

export async function resetDb(pool) {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
  await pool.query(schema);
  await pool.query(`TRUNCATE notifications, audit_log, escalations, attachments,
    notes, grievances, routing_rules, holidays, sessions, users, packages,
    companies, leave RESTART IDENTITY CASCADE`);
  await pool.query("SELECT setval('grievance_seq', 1, false)");
}

/** Minimal seed: 1 company, 5 users, 1 package, 1 routing rule, 1 holiday. */
export async function seedMinimal(pool) {
  const { rows: [co] } = await pool.query(
    "INSERT INTO companies (name) VALUES ('Test Constructions') RETURNING id");
  const mk = async (name, email, role, companyId = null) => {
    const { rows: [r] } = await pool.query(
      `INSERT INTO users (name, email, password_hash, role, company_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [name, email, await hashPassword('rodic123'), role, companyId]);
    return r.id;
  };
  const ids = {
    company: co.id,
    admin: await mk('Admin', 'admin@test.demo', 'admin'),
    l1: await mk('L1 Officer', 'l1@test.demo', 'officer_l1'),
    l2: await mk('L2 Officer', 'l2@test.demo', 'officer_l2'),
    l3: await mk('L3 Officer', 'l3@test.demo', 'officer_l3'),
    contractor: await mk('Contractor', 'contractor@test.demo', 'contractor', co.id),
  };
  const { rows: [pkg] } = await pool.query(
    "INSERT INTO packages (code, name) VALUES ('PKG-T', 'Test Package') RETURNING id");
  ids.package = pkg.id;
  await pool.query('INSERT INTO holidays (day, label) VALUES ($1, $2)',
    ['2026-12-07', 'Test holiday']);
  await pool.query(
    `INSERT INTO routing_rules (category, package_id, level1_officer_id, level2_officer_id, level3_officer_id, effective_from)
     VALUES ('payment_delay', $1, $2, $3, $4, '2026-11-01T00:00:00Z')`,
    [pkg.id, ids.l1, ids.l2, ids.l3]);
  // NOTE (4 Dec 2026): effective_from is set explicitly to 1 Nov 2026,
  // NOT the now() default. The rule lookup requires
  // effective_from <= <test clock>, and the suites pin the test clock to
  // fixed dates (earliest 25 Nov 2026). With the now() default, the rule
  // was effective only while the real date was before the test clock —
  // once the real clock passed Fri 4 Dec 17:00 IST (the api.test.js
  // clock), every grievance create failed with "No routing rule" and
  // 28 api tests failed. A fixed early effective_from makes the seed
  // independent of the real date.
  return ids;
}

/** Insert a grievance row directly (bypassing the API) for sweep tests. */
export async function insertGrievance(pool, g) {
  const { rows: [row] } = await pool.query(
    `INSERT INTO grievances
       (number, company_id, raised_by_id, package_id, category, subject, description,
        status, level, breached, level1_officer_id, level2_officer_id, level3_officer_id,
        current_officer_id, submitted_at, sla_start_date, ack_deadline, acknowledged_at,
        resolve_deadline, original_resolve_deadline, resolved_at, closed_at,
        paused_at, pause_start_date)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
     RETURNING *`,
    [g.number, g.company_id, g.raised_by_id, g.package_id, g.category, g.subject,
     g.description || 'test', g.status || 'Submitted', g.level || 1, g.breached || false,
     g.l1, g.l2, g.l3, g.current_officer_id || g.l1,
     g.submitted_at, g.sla_start_date, g.ack_deadline || null, g.acknowledged_at || null,
     g.resolve_deadline, g.original_resolve_deadline || g.resolve_deadline,
     g.resolved_at || null, g.closed_at || null,
     g.paused_at || null, g.pause_start_date || null]
  );
  return row;
}

export async function setTestClock(pool, iso) {
  await pool.query(
    `INSERT INTO settings (key, value) VALUES ('test_clock_enabled', 'true')
     ON CONFLICT (key) DO UPDATE SET value = 'true'`);
  await pool.query(
    `INSERT INTO settings (key, value) VALUES ('test_clock', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [iso]);
}
