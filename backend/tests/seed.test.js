/**
 * Production-seed regression tests.
 *
 * Runs the REAL production seed (backend/src/seed.js, the same script
 * `npm run setup` / `docker compose up` executes) against a fresh DB,
 * then replays the panel scenario's first step: with the test clock set
 * to Friday 2026-12-04 17:00 IST (the Friday before the seeded holiday
 * Monday 2026-12-07), a contractor raises a PKG-1 payment_delay
 * grievance and it must be created (201) with the correct deadlines.
 *
 * REGRESSION (5 Dec 2026): the production seed inserted all 21 routing
 * rules WITHOUT effective_from, so they defaulted to now() at seed time.
 * The create handler only honours rules with effective_from <= <test
 * clock>. Any fresh seed after Fri 4 Dec 17:00 IST therefore made the
 * panel scenario's first create fail with 400 "No routing rule for this
 * category + package". The test helper (tests/helpers.js seedMinimal)
 * already carried the fix — an explicit early effective_from of
 * 1 Nov 2026 — since 4 Dec, when the same defect broke 28 api tests;
 * the production seed never got it. The seed now sets the same early
 * effective_from, and this test pins that behaviour on the real seed.
 *
 * Run: npm test
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

process.env.DATABASE_URL =
  'postgres://rodic:rodic@127.0.0.1:5432/rodic_test_seed';

const MAINTENANCE_URL = 'postgres://rodic:rodic@127.0.0.1:5432/postgres';

/** CREATE DATABASE if it does not exist yet (no IF NOT EXISTS in PG). */
async function ensureDb(name) {
  const client = new pg.Client({ connectionString: MAINTENANCE_URL });
  await client.connect();
  try {
    const { rows } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!rows[0]) await client.query(`CREATE DATABASE "${name}"`);
  } finally {
    await client.end();
  }
}

const { testPool, resetDb } = await import('./helpers.js');
const { createApp } = await import('../src/index.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = path.join(__dirname, '..');

const FRI_1700_IST = '2026-12-04T11:30:00.000Z'; // Friday 17:00 IST

let pool;
let server;
let port;
const api = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, opts);
const json = (method, token, body) => ({
  method,
  headers: {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  },
  body: body ? JSON.stringify(body) : undefined,
});

function runSeed() {
  return new Promise((resolve, reject) => {
    execFile(
      'node',
      ['src/seed.js'],
      { cwd: BACKEND_DIR, env: { ...process.env } },
      (err, stdout, stderr) => {
        if (err) reject(new Error(`seed failed: ${stderr || err.message}`));
        else resolve(stdout);
      }
    );
  });
}

async function login(email, password = 'rodic123') {
  const r = await api('/api/auth/login', json('POST', null, { email, password }));
  if (r.status !== 200) assert.fail(`login ${email}: ${await r.text()}`);
  return (await r.json()).token;
}

describe('production seed + panel scenario step 1', () => {
  before(async () => {
    // 5 Dec 2026: the test creates its own database (same pattern as
    // migrate.test.js). CI's "Create test databases" step does not create
    // rodic_test_seed, so without this the suite failed in CI with
    // `database "rodic_test_seed" does not exist` (3D000) while passing
    // locally where the DB already existed.
    await ensureDb('rodic_test_seed');
    pool = await testPool();
    await resetDb(pool);
    await runSeed();
    const app = createApp();
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    port = server.address().port;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (pool) await pool.end();
  });

  it('seeds all 21 routing rules effective from before any test-clock date', async () => {
    const { rows } = await pool.query(
      'SELECT COUNT(*)::int AS n, MIN(effective_from) AS earliest, MAX(effective_from) AS latest FROM routing_rules'
    );
    assert.equal(rows[0].n, 21);
    assert.ok(
      new Date(rows[0].latest) <= new Date('2026-11-01T00:00:00Z'),
      `latest effective_from ${rows[0].latest} must be <= 2026-11-01`
    );
  });

  it('creates a grievance with the test clock rolled back before seed time', async () => {
    const admin = await login('admin@rodic.demo');
    const clock = await api(
      '/api/admin/test-clock',
      json('POST', admin, { enabled: true, value: FRI_1700_IST })
    );
    if (clock.status !== 200) assert.fail(`set test clock: ${await clock.text()}`);

    const rohan = await login('rohan@shakti.demo');
    const { rows: [pkg] } = await pool.query(
      "SELECT id FROM packages WHERE code = 'PKG-1'"
    );
    const r = await api(
      '/api/grievances',
      json('POST', rohan, {
        package_id: pkg.id,
        category: 'payment_delay',
        subject: 'Audit panel scenario RA Bill 14 pending 45 days',
        description: 'Panel scenario grievance raised by the audit coordinator.',
        amount_involved: 950000,
      })
    );
    if (r.status !== 201) assert.fail(`create under rolled-back test clock: ${await r.text()}`);
    const g = await r.json();
    // Fri 17:00 IST + 2 working days ack (Mon 7 Dec is a holiday) = Tue 8 Dec 18:00 IST.
    assert.equal(g.ack_deadline, '2026-12-08T12:30:00.000Z');
    // Resolve: 7 working days from Tue 8 Dec = Tue 15 Dec 18:00 IST.
    assert.equal(g.resolve_deadline, '2026-12-15T12:30:00.000Z');
    assert.equal(g.level, 1);
    assert.equal(g.status, 'Submitted');
  });
});
