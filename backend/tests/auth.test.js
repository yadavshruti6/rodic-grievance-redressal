/**
 * Auth tests (fix pass 7): bcrypt password hashing with transparent
 * legacy-hash upgrade, and login rate limiting.
 *
 * - Seeded users carry bcrypt hashes and log in with rodic123.
 * - A user whose stored hash is still the old SHA-256 logs in fine, and
 *   the stored hash is upgraded to bcrypt in place (a second login still
 *   works) — so the live database needs no password reset.
 * - 5 failed logins in 15 minutes for one email+IP lock that account out
 *   with 429 (with a Retry-After header); other accounts are unaffected,
 *   and a successful login clears the failure counter.
 *
 * Run: npm test
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

process.env.DATABASE_URL = 'postgres://rodic:rodic@127.0.0.1:5432/rodic_test_auth';

const { testPool, resetDb, seedMinimal } = await import('./helpers.js');
const { createApp } = await import('../src/index.js');
const { hashPassword } = await import('../src/auth.js');

let pool;
let server;
let port;
const api = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, opts);
const json = (method, token, body) => ({
  method,
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});
const tryLogin = (email, password) =>
  api('/api/auth/login', json('POST', null, { email, password }));

async function hashOf(email) {
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE email = $1', [email]);
  return rows[0]?.password_hash;
}

describe('auth: bcrypt + rate limiting', () => {
  before(async () => {
    pool = await testPool();
    await resetDb(pool);
    await seedMinimal(pool);
    const app = createApp();
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    port = server.address().port;
  });

  after(async () => {
    server.close();
    await pool.end();
  });

  it('seeded users have bcrypt hashes and log in', async () => {
    const stored = await hashOf('admin@test.demo');
    assert.ok(stored.startsWith('$2'), 'seeded hash must be bcrypt');
    const r = await tryLogin('admin@test.demo', 'rodic123');
    assert.equal(r.status, 200);
    const bad = await tryLogin('admin@test.demo', 'wrong-password');
    assert.equal(bad.status, 401);
  });

  it('a legacy SHA-256 hash logs in and upgrades to bcrypt', async () => {
    const legacy = createHash('sha256').update('rodic123').digest('hex');
    await pool.query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ('Legacy User', 'legacy@test.demo', $1, 'contractor')`,
      [legacy]
    );
    assert.equal(await hashOf('legacy@test.demo'), legacy);

    const r = await tryLogin('legacy@test.demo', 'rodic123');
    assert.equal(r.status, 200, 'legacy hash must still verify');
    const upgraded = await hashOf('legacy@test.demo');
    assert.ok(upgraded.startsWith('$2'), 'hash must be upgraded to bcrypt after login');
    assert.notEqual(upgraded, legacy);

    const again = await tryLogin('legacy@test.demo', 'rodic123');
    assert.equal(again.status, 200, 'login still works after the upgrade');
    const wrong = await tryLogin('legacy@test.demo', 'not-the-password');
    assert.equal(wrong.status, 401);
  });

  it('locks out after 5 failed logins, and only that account', async () => {
    const email = 'ratelimit@test.demo';
    for (let i = 0; i < 5; i++) {
      const r = await tryLogin(email, 'wrong');
      assert.equal(r.status, 401, `failure ${i + 1} must be 401`);
    }
    const locked = await tryLogin(email, 'wrong');
    assert.equal(locked.status, 429, '6th attempt must be rate-limited');
    assert.ok(locked.headers.get('retry-after'), '429 must carry a Retry-After header');
    const body = await locked.json();
    assert.match(body.error, /Too many failed login attempts/);

    // A different account on the same IP is unaffected.
    const other = await tryLogin('other@test.demo', 'wrong');
    assert.equal(other.status, 401);
  });

  it('a successful login resets the failure counter', async () => {
    await pool.query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ('Reset User', 'reset@test.demo', $1, 'contractor')`,
      [await hashPassword('rodic123')]
    );
    for (let i = 0; i < 4; i++) {
      assert.equal((await tryLogin('reset@test.demo', 'wrong')).status, 401);
    }
    assert.equal((await tryLogin('reset@test.demo', 'rodic123')).status, 200);
    // Without the reset, the very next failure would be the 5th and the
    // one after it a 429. With it, two failures in a row are plain 401s.
    assert.equal((await tryLogin('reset@test.demo', 'wrong')).status, 401);
    assert.equal((await tryLogin('reset@test.demo', 'wrong')).status, 401);
  });
});
