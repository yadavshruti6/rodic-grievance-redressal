/**
 * Integration tests for boot-time migrations (fix pass 8).
 *
 * The live failure: fix pass 7 added the `audit_log.scope` column and
 * relaxed `grievance_id` to NULLABLE in schema.sql, but the Render web
 * service starts with `node src/index.js` and never ran `npm run
 * migrate` — so the live database never got the column. Every Admin
 * write and the Admin audit read then failed with "column a.scope
 * does not exist", and because the Admin page loads all its tabs with
 * one Promise.all, the whole Admin section went blank.
 *
 * `src/index.js` now calls runMigrations() before it listens. These
 * tests prove: (1) runMigrations() upgrades a pre-fix-pass-7 database
 * in place (the live Render shape), (2) it is idempotent, and (3) a
 * real server boot against an old-schema database heals it and the
 * Admin endpoints work afterwards.
 *
 * Run: npm test
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

process.env.DATABASE_URL = 'postgres://rodic:rodic@127.0.0.1:5432/rodic_test_migrate';

const { testPool, resetDb, seedMinimal, insertGrievance } = await import('./helpers.js');
const { runMigrations } = await import('../src/migrate.js');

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

/** Rebuild audit_log in its PRE-fix-pass-7 shape: grievance_id NOT NULL, no scope column. */
async function createOldShapeAuditLog(pool) {
  await pool.query('DROP TABLE IF EXISTS audit_log CASCADE');
  await pool.query(`CREATE TABLE audit_log (
    id SERIAL PRIMARY KEY,
    grievance_id INTEGER NOT NULL REFERENCES grievances(id) ON DELETE CASCADE,
    actor_id INTEGER REFERENCES users(id),
    action TEXT NOT NULL,
    field TEXT,
    old_value TEXT,
    new_value TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
}

async function columnInfo(pool, table, column) {
  const { rows } = await pool.query(
    `SELECT is_nullable, column_default FROM information_schema.columns
      WHERE table_name = $1 AND column_name = $2`,
    [table, column]
  );
  return rows[0] || null;
}

describe('boot-time migrations (fix pass 8)', () => {
  let pool;

  before(async () => {
    await ensureDb('rodic_test_migrate');
    pool = await testPool();
  });

  after(async () => {
    await pool.end();
  });

  it('upgrades a pre-fix-pass-7 audit_log in place (the live Render bug)', async () => {
    // Fresh schema + empty tables, then roll audit_log back to the shape
    // the live Render database still has: NOT NULL grievance_id, no scope.
    await resetDb(pool);
    await createOldShapeAuditLog(pool);
    const ids = await seedMinimal(pool);
    const g = await insertGrievance(pool, {
      number: 'GRV-T-0009', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay',
      subject: 'Legacy grievance', l1: ids.l1, l2: ids.l2, l3: ids.l3,
      status: 'Submitted',
      submitted_at: '2026-11-25T05:00:00.000Z', sla_start_date: '2026-11-25',
      resolve_deadline: '2026-12-10T12:30:00.000Z',
    });
    await pool.query(
      `INSERT INTO audit_log (grievance_id, actor_id, action, field, old_value, new_value)
       VALUES ($1, $2, 'status_change', 'status', 'Submitted', 'Acknowledged')`,
      [g.id, ids.admin]
    );

    // Pre-condition: the old shape really is old.
    assert.equal(await columnInfo(pool, 'audit_log', 'scope'), null);
    assert.equal((await columnInfo(pool, 'audit_log', 'grievance_id')).is_nullable, 'NO');

    // The upgrade — exactly what a server boot now does.
    await runMigrations(pool);

    const scope = await columnInfo(pool, 'audit_log', 'scope');
    assert.ok(scope, 'scope column exists after migration');
    assert.equal(scope.is_nullable, 'NO', 'scope keeps its NOT NULL');
    assert.equal((await columnInfo(pool, 'audit_log', 'grievance_id')).is_nullable, 'YES');

    // The legacy row picked up the default scope, nothing was lost.
    const { rows: [legacy] } = await pool.query(
      "SELECT scope FROM audit_log WHERE action = 'status_change'");
    assert.equal(legacy.scope, 'grievance');

    // The exact query behind GET /api/admin/audit now runs.
    const { rows: adminRows } = await pool.query(
      `SELECT a.id FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
        WHERE a.scope = 'admin' ORDER BY a.created_at DESC, a.id DESC LIMIT 100`);
    assert.deepEqual(adminRows, []);

    // Admin audit writes (NULL grievance, scope='admin') now succeed.
    const { rows: [adminRow] } = await pool.query(
      `INSERT INTO audit_log (grievance_id, scope, actor_id, action, field, old_value, new_value)
       VALUES (NULL, 'admin', $1, 'admin_user_created', 'user', NULL, 'Test <t@test.demo> (admin)')
       RETURNING id, scope`,
      [ids.admin]
    );
    assert.equal(adminRow.scope, 'admin');
  });

  it('is idempotent: repeated runs change nothing', async () => {
    const before = await pool.query('SELECT (SELECT COUNT(*)::int FROM audit_log) AS a, (SELECT COUNT(*)::int FROM grievances) AS g, last_value, is_called FROM grievance_seq');
    await runMigrations(pool);
    await runMigrations(pool);
    const after = await pool.query('SELECT (SELECT COUNT(*)::int FROM audit_log) AS a, (SELECT COUNT(*)::int FROM grievances) AS g, last_value, is_called FROM grievance_seq');
    assert.deepEqual(after.rows[0], before.rows[0], 'no rows added, sequence untouched');
  });
});

describe('server boot heals an old-schema database (the production path)', () => {
  const BOOT_DB = 'rodic_test_boot';
  const PORT = 4599;
  let pool;
  let child;

  before(async () => {
    await ensureDb(BOOT_DB);
    pool = new pg.Pool({ connectionString: `postgres://rodic:rodic@127.0.0.1:5432/${BOOT_DB}` });
    // Fresh full schema + empty tables, then roll audit_log back to the live shape.
    await resetDb(pool);
    await createOldShapeAuditLog(pool);
    // Minimal live-like data: a grievance the legacy audit row can
    // reference, and the seeded admin (admin@test.demo / rodic123).
    const ids = await seedMinimal(pool);
    const g = await insertGrievance(pool, {
      number: 'GRV-T-0010', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay',
      subject: 'Legacy grievance', l1: ids.l1, l2: ids.l2, l3: ids.l3,
      status: 'Submitted',
      submitted_at: '2026-11-25T05:00:00.000Z', sla_start_date: '2026-11-25',
      resolve_deadline: '2026-12-10T12:30:00.000Z',
    });
    await pool.query(
      `INSERT INTO audit_log (grievance_id, actor_id, action, field, old_value, new_value)
       VALUES ($1, $2, 'status_change', 'status', 'Submitted', 'Acknowledged')`,
      [g.id, ids.admin]
    );
  });

  after(async () => {
    if (child && !child.killed) {
      child.kill('SIGTERM');
      await new Promise((resolve) => { child.on('exit', resolve); setTimeout(resolve, 5000); });
    }
    await pool.end();
  });

  it('boots, migrates, and serves working Admin endpoints', async () => {
    // Pre-condition: the old shape is really there before boot.
    assert.equal(await columnInfo(pool, 'audit_log', 'scope'), null);

    child = spawn('node', ['src/index.js'], {
      cwd: path.join(__dirname, '..'),
      env: {
        ...process.env,
        DATABASE_URL: `postgres://rodic:rodic@127.0.0.1:5432/${BOOT_DB}`,
        PORT: String(PORT),
        NODE_ENV: 'development',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });

    // Wait for the health endpoint (boot migration runs before listen).
    const deadline = Date.now() + 15000;
    let healthy = false;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${PORT}/api/health`);
        if (r.ok) { healthy = true; break; }
      } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(healthy, `server did not become healthy; output:\n${output}`);
    assert.match(output, /\[migrate\] schema applied/, 'boot ran the migration');

    // The boot healed the database.
    assert.ok(await columnInfo(pool, 'audit_log', 'scope'), 'scope column exists after boot');

    const api = (p, opts = {}) => fetch(`http://127.0.0.1:${PORT}${p}`, opts);
    const login = await api('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@test.demo', password: 'rodic123' }),
    });
    if (login.status !== 200) assert.fail(`admin login: ${login.status}: ${await login.text()}`);
    const { token } = await login.json();
    const auth = { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };

    // The exact Admin calls that failed live now work.
    const audit = await api('/api/admin/audit', auth);
    assert.equal(audit.status, 200, `GET /api/admin/audit: ${await audit.text()}`);

    const users = await api('/api/admin/users', auth);
    assert.equal(users.status, 200, `GET /api/admin/users: ${await users.text()}`);

    const pkg = await api('/api/admin/packages', {
      method: 'POST', ...auth,
      body: JSON.stringify({ code: 'PKG-B', name: 'Boot Package' }),
    });
    assert.equal(pkg.status, 201, `POST /api/admin/packages: ${await pkg.text()}`);

    // The admin audit now lists the package creation.
    const audit2 = await api('/api/admin/audit', auth);
    const rows = await audit2.json();
    assert.ok(rows.some((r) => r.action === 'admin_package_created'),
      'admin audit lists the package creation');

    // Routing validation (fix pass 7) works through the real server:
    // empty L2/L3 is a 400 with the clear message, not a 500.
    const badRule = await api('/api/admin/routing', {
      method: 'POST', ...auth,
      body: JSON.stringify({ category: 'payment_delay', package_id: 1, level1_officer_id: 1 }),
    });
    assert.equal(badRule.status, 400);
    const badBody = await badRule.json();
    assert.match(badBody.error, /level2_officer_id and level3_officer_id are required/);
  });
});
