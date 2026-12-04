/**
 * Auth tests: bcrypt-only password hashing (SHA-256 fallback deleted,
 * 3 Dec 2026), the boot migration that upgrades legacy hashes, the
 * change-password flow, session hashing + logout-all, and login rate
 * limiting.
 *
 * - Seeded users carry bcrypt hashes and log in with rodic123.
 * - A user whose stored hash is still the old SHA-256 is REJECTED (401)
 *   — there is no fallback. The boot migration is what upgrades legacy
 *   hashes: a legacy hash of the published demo password is re-hashed to
 *   bcrypt in place; any other legacy hash is replaced with a random
 *   bcrypt hash and the account is flagged password_reset_required.
 * - change-password: wrong current password / weak new password /
 *   same-as-current are all 400; a successful change invalidates every
 *   session and the old password stops working.
 * - A reset-required account gets 403 password_change_required on login
 *   and recovers via change-password.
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
const { runMigrations } = await import('../src/migrate.js');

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

/** H-1 (4 Dec 2026): the session is an HttpOnly cookie. Node's fetch
 * does not store cookies, so the tests pass the cookie back by hand
 * (exactly what a browser does automatically) and set an Origin header
 * on cookie POSTs (browsers always send one; undici does not). */
// The raw session cookie value (rodic_session=<token>) from a login.
const loginCookie = async (email = 'admin@test.demo') => {
  const r = await tryLogin(email, 'rodic123');
  assert.equal(r.status, 200);
  const setCookie = r.headers.get('set-cookie') || '';
  return { setCookie, cookie: setCookie.split(';')[0], body: await r.json() };
};
const withCookie = (cookie, extra = {}) => ({
  headers: { Cookie: cookie, ...extra },
});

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

  it('a legacy SHA-256 hash is rejected (no fallback) and left untouched', async () => {
    const legacy = createHash('sha256').update('rodic123').digest('hex');
    await pool.query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ('Legacy User', 'legacy@test.demo', $1, 'contractor')`,
      [legacy]
    );
    assert.equal(await hashOf('legacy@test.demo'), legacy);

    const r = await tryLogin('legacy@test.demo', 'rodic123');
    assert.equal(r.status, 401, 'a SHA-256 hash must never verify');
    assert.equal(await hashOf('legacy@test.demo'), legacy,
      'a rejected login must not rewrite the stored hash');
    const wrong = await tryLogin('legacy@test.demo', 'not-the-password');
    assert.equal(wrong.status, 401);
  });

  it('the boot migration upgrades a demo-password legacy hash and flags an unknown one', async () => {
    const demoLegacy = createHash('sha256').update('rodic123').digest('hex');
    const unknownLegacy = createHash('sha256').update('some-other-password').digest('hex');
    await pool.query(
      `INSERT INTO users (name, email, password_hash, role) VALUES
       ('Demo Legacy', 'demo-legacy@test.demo', $1, 'contractor'),
       ('Unknown Legacy', 'unknown-legacy@test.demo', $2, 'contractor')`,
      [demoLegacy, unknownLegacy]
    );
    await runMigrations(pool);
    // Demo-password hash: upgraded to bcrypt in place, no flag.
    const demoHash = await hashOf('demo-legacy@test.demo');
    assert.ok(demoHash.startsWith('$2'), 'demo legacy hash must be bcrypt after migration');
    const { rows: [demoRow] } = await pool.query(
      'SELECT password_reset_required FROM users WHERE email = $1', ['demo-legacy@test.demo']);
    assert.equal(demoRow.password_reset_required, false);
    assert.equal((await tryLogin('demo-legacy@test.demo', 'rodic123')).status, 200);
    // Unknown legacy hash: replaced with a random bcrypt hash + flagged.
    // The old password cannot verify against the random hash, so the
    // account is locked pending an admin reset; the flag documents why.
    const unknownHash = await hashOf('unknown-legacy@test.demo');
    assert.ok(unknownHash.startsWith('$2'), 'unknown legacy hash must be bcrypt after migration');
    assert.notEqual(unknownHash, unknownLegacy);
    const { rows: [unknownRow] } = await pool.query(
      'SELECT password_reset_required FROM users WHERE email = $1', ['unknown-legacy@test.demo']);
    assert.equal(unknownRow.password_reset_required, true);
    const blocked = await tryLogin('unknown-legacy@test.demo', 'some-other-password');
    assert.equal(blocked.status, 401, 'a randomized legacy hash accepts no password');
  });

  it('change-password: wrong current / weak new / same-as-current are 400; success invalidates sessions', async () => {
    await pool.query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ('Changer', 'changer@test.demo', $1, 'contractor')`,
      [await hashPassword('OldPassword2026')]
    );
    const change = (current, next) =>
      api('/api/auth/change-password', json('POST', null, {
        email: 'changer@test.demo', current_password: current, new_password: next,
      }));
    assert.equal((await change('wrong-password', 'NewPassword2026')).status, 400);
    assert.equal((await change('OldPassword2026', 'short')).status, 400);
    assert.equal((await change('OldPassword2026', 'rodic123')).status, 400);
    assert.equal((await change('OldPassword2026', 'OldPassword2026')).status, 400);

    // Two live sessions before the change.
    const t1 = (await (await tryLogin('changer@test.demo', 'OldPassword2026')).json()).token;
    const t2 = (await (await tryLogin('changer@test.demo', 'OldPassword2026')).json()).token;
    assert.equal((await api('/api/auth/me', json('GET', t1))).status, 200);
    assert.equal((await api('/api/auth/me', json('GET', t2))).status, 200);

    const ok = await change('OldPassword2026', 'NewPassword2026');
    assert.equal(ok.status, 200, 'a valid change must succeed');
    // Old password is dead and both pre-change sessions are invalidated.
    assert.equal((await tryLogin('changer@test.demo', 'OldPassword2026')).status, 401);
    assert.equal((await api('/api/auth/me', json('GET', t1))).status, 401);
    assert.equal((await api('/api/auth/me', json('GET', t2))).status, 401);
    // New password works.
    assert.equal((await tryLogin('changer@test.demo', 'NewPassword2026')).status, 200);
  });

  it('a reset-required account recovers via change-password, then logs in', async () => {
    await pool.query(
      `INSERT INTO users (name, email, password_hash, role, password_reset_required)
       VALUES ('Flagged', 'flagged@test.demo', $1, 'contractor', TRUE)`,
      [await hashPassword('FlaggedPass2026')]
    );
    const blocked = await tryLogin('flagged@test.demo', 'FlaggedPass2026');
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).password_change_required, true);
    const changed = await api('/api/auth/change-password', json('POST', null, {
      email: 'flagged@test.demo', current_password: 'FlaggedPass2026', new_password: 'RecoveredPass2026',
    }));
    assert.equal(changed.status, 200, 'a flagged account can recover without logging in');
    assert.equal((await tryLogin('flagged@test.demo', 'RecoveredPass2026')).status, 200);
  });

  it('logout-all invalidates every session for the user', async () => {
    const t1 = (await (await tryLogin('admin@test.demo', 'rodic123')).json()).token;
    const t2 = (await (await tryLogin('admin@test.demo', 'rodic123')).json()).token;
    const r = await api('/api/auth/logout-all', json('POST', t1, {}));
    assert.equal(r.status, 200);
    assert.equal((await api('/api/auth/me', json('GET', t1))).status, 401);
    assert.equal((await api('/api/auth/me', json('GET', t2))).status, 401);
    // A single logout only kills its own token (sessions are hashed).
    const t3 = (await (await tryLogin('admin@test.demo', 'rodic123')).json()).token;
    const t4 = (await (await tryLogin('admin@test.demo', 'rodic123')).json()).token;
    assert.equal((await api('/api/auth/logout', json('POST', t3, {}))).status, 200);
    assert.equal((await api('/api/auth/me', json('GET', t3))).status, 401);
    assert.equal((await api('/api/auth/me', json('GET', t4))).status, 200);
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

  it('login sets an HttpOnly cookie and still returns the token for API clients', async () => {
    const { setCookie, body } = await loginCookie();
    assert.match(setCookie, /rodic_session=/, 'login must set the session cookie');
    assert.match(setCookie, /HttpOnly/i, 'the cookie must be HttpOnly');
    assert.match(setCookie, /Path=\/api/i, 'the cookie must be scoped to /api');
    assert.match(setCookie, /SameSite=Lax/i, 'plain HTTP dev gets SameSite=Lax (None needs Secure)');
    assert.doesNotMatch(setCookie, /Secure/i, 'no Secure flag over plain HTTP (it would break dev)');
    assert.ok(body.token, 'the token is still returned in the body for API clients');
    assert.ok(body.user && body.user.email === 'admin@test.demo');
  });

  it('/me works with the cookie alone — no Authorization header', async () => {
    const { cookie } = await loginCookie();
    const me = await api('/api/auth/me', withCookie(cookie));
    assert.equal(me.status, 200);
    assert.equal((await me.json()).email, 'admin@test.demo');
    assert.equal((await api('/api/auth/me')).status, 401, 'no cookie and no token is 401');
  });

  it('logout with the cookie deletes that session and clears the cookie', async () => {
    const { cookie } = await loginCookie();
    // Browsers send Origin on POSTs; the CSRF guard requires it.
    const out = await api('/api/auth/logout', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: 'http://localhost:5173' },
    });
    assert.equal(out.status, 200);
    const cleared = out.headers.get('set-cookie') || '';
    assert.match(cleared, /rodic_session=;/, 'logout must clear the cookie');
    assert.equal((await api('/api/auth/me', withCookie(cookie))).status, 401,
      'the logged-out session must stop working');
  });

  it('a cookie POST from a foreign origin is rejected (CSRF), and the session survives', async () => {
    const { cookie } = await loginCookie();
    const forged = await api('/api/auth/logout', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: 'https://evil.example.com' },
    });
    assert.equal(forged.status, 403, 'cross-site cookie POST must be rejected');
    assert.equal((await api('/api/auth/me', withCookie(cookie))).status, 200,
      'a rejected forgery must not log the user out');
  });

  it('a cookie POST from an allowed origin succeeds', async () => {
    const { cookie } = await loginCookie('l1@test.demo');
    const ok = await api('/api/auth/logout', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: 'http://localhost:5173' },
    });
    assert.equal(ok.status, 200);
  });

  it('Bearer tokens still work alongside the cookie', async () => {
    const t = (await (await tryLogin('admin@test.demo', 'rodic123')).json()).token;
    assert.equal((await api('/api/auth/me', json('GET', t))).status, 200);
  });
});
