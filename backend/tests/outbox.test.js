/**
 * Outbox tests (gap c, 1 Dec 2026): notify() idempotency, bounded retry
 * with backoff, cron bearer auth on POST /api/admin/sweep, the admin
 * outbox endpoints, and the status-change Idempotency-Key header.
 * Run: npm test
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://rodic:rodic@127.0.0.1:5432/rodic_test_outbox';
process.env.CRON_SECRET = 'test-cron-secret';

const { testPool, resetDb, seedMinimal } = await import('./helpers.js');
const { createApp } = await import('../src/index.js');
const {
  MAX_OUTBOX_ATTEMPTS,
  notify,
  processOutbox,
} = await import('../src/services/notifications.js');

let pool;
let ids;
let server;
let port;
// The db.js pool is a module singleton shared by every suite in this
// file: it must be ended exactly once, after all suites finish.
after(async () => { if (pool) await pool.end(); });
const api = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, opts);
const json = (method, token, body, extraHeaders = {}) => ({
  method,
  headers: {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extraHeaders,
  },
  body: body ? JSON.stringify(body) : undefined,
});

async function expectStatus(r, status, label) {
  if (r.status !== status) {
    const t = await r.text();
    assert.fail(`${label}: expected ${status}, got ${r.status}: ${t}`);
  }
}

async function login(email) {
  const r = await api('/api/auth/login', json('POST', null, { email, password: 'rodic123' }));
  await expectStatus(r, 200, `login ${email}`);
  return (await r.json()).token;
}

async function countNotifications(where, params = []) {
  const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM notifications ${where}`, params);
  return rows[0].n;
}

describe('notify() idempotency', () => {
  before(async () => {
    pool = await testPool();
    await resetDb(pool);
    ids = await seedMinimal(pool);
  });

  it('same key twice inserts once; a different key inserts again; no key inserts plainly', async () => {
    const before = await countNotifications('');
    const inserted1 = await notify(pool, [ids.admin, ids.l1], null, 'test_kind', 'T1', 'B1', 'evt-1');
    assert.equal(inserted1, 4, '2 users x 2 channels');
    assert.equal(await countNotifications(''), before + 4);
    const inserted2 = await notify(pool, [ids.admin, ids.l1], null, 'test_kind', 'T1', 'B1', 'evt-1');
    assert.equal(inserted2, 0, 'replayed key inserts nothing');
    assert.equal(await countNotifications(''), before + 4);
    const inserted3 = await notify(pool, [ids.admin, ids.l1], null, 'test_kind', 'T1', 'B1', 'evt-2');
    assert.equal(inserted3, 4, 'new key inserts again');
    const inserted4 = await notify(pool, [ids.admin], null, 'test_kind', 'T1', 'B1');
    assert.equal(inserted4, 2, 'no key: plain insert, 1 user x 2 channels');
    // in_app rows are delivered at write time; email rows wait in the outbox.
    const { rows } = await pool.query(
      `SELECT channel, status, COUNT(*)::int AS n FROM notifications
        WHERE kind = 'test_kind' GROUP BY channel, status ORDER BY channel`);
    assert.deepEqual(rows, [
      { channel: 'email', status: 'pending', n: 5 },
      { channel: 'in_app', status: 'sent', n: 5 },
    ]);
  });
});

describe('processOutbox() retry', () => {
  before(async () => {
    pool = await testPool();
    await resetDb(pool);
    ids = await seedMinimal(pool);
  });

  async function insertEmailRow(title, attempts = 0) {
    const { rows: [r] } = await pool.query(
      `INSERT INTO notifications (user_id, kind, channel, title, body, status, attempts)
       VALUES ($1, 'test_mail', 'email', $2, 'body', 'pending', $3) RETURNING *`,
      [ids.admin, title, attempts]);
    return r;
  }
  async function getRow(id) {
    const { rows: [r] } = await pool.query('SELECT * FROM notifications WHERE id = $1', [id]);
    return r;
  }

  it('successful send marks the row sent', async () => {
    const row = await insertEmailRow('retry-ok');
    const result = await processOutbox(pool, async () => ({ ok: true }));
    assert.equal(result.sent, 1);
    const after = await getRow(row.id);
    assert.equal(after.status, 'sent');
    assert.equal(after.attempts, 1);
  });

  it('failed send counts an attempt, stays pending, and sets a backoff', async () => {
    const row = await insertEmailRow('retry-fail');
    const before = await getRow(row.id);
    const result = await processOutbox(pool, async () => ({ ok: false, error: 'SMTP down' }));
    assert.equal(result.failed, 1);
    const after = await getRow(row.id);
    assert.equal(after.attempts, before.attempts + 1);
    assert.equal(after.status, 'pending');
    assert.equal(after.last_error, 'SMTP down');
    assert.ok(after.next_attempt_at, 'backoff timestamp set');
    assert.ok(new Date(after.next_attempt_at) > new Date(), 'backoff is in the future');
  });

  it('fifth failure marks the row failed', async () => {
    const row = await insertEmailRow('retry-giveup', MAX_OUTBOX_ATTEMPTS - 1);
    await processOutbox(pool, async () => ({ ok: false, error: 'still down' }));
    const after = await getRow(row.id);
    assert.equal(after.attempts, MAX_OUTBOX_ATTEMPTS);
    assert.equal(after.status, 'failed');
    // A failed row at max attempts is never picked up again.
    const result = await processOutbox(pool, async () => ({ ok: true }));
    assert.equal(result.processed, 0);
  });

  it('skipped sender leaves rows exactly as they were', async () => {
    const row = await insertEmailRow('retry-skip');
    const result = await processOutbox(pool, async () => ({ ok: false, skipped: true, error: 'no provider' }));
    assert.equal(result.skipped, 1);
    const after = await getRow(row.id);
    assert.equal(after.attempts, row.attempts);
    assert.equal(after.status, 'pending');
    assert.equal(after.next_attempt_at, null);
  });
});

describe('sweep endpoint cron auth', () => {
  before(async () => {
    pool = await testPool();
    await resetDb(pool);
    ids = await seedMinimal(pool);
    const app = createApp();
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    port = server.address().port;
  });
  after(async () => { server.close(); });

  it('rejects missing auth (401) and a wrong bearer token (401)', async () => {
    await expectStatus(await api('/api/admin/sweep', { method: 'POST' }), 401, 'no auth');
    await expectStatus(
      await api('/api/admin/sweep', { method: 'POST', headers: { Authorization: 'Bearer wrong' } }),
      401, 'wrong bearer');
  });

  it('accepts the CRON_SECRET bearer token', async () => {
    const r = await api('/api/admin/sweep', {
      method: 'POST',
      headers: { Authorization: 'Bearer test-cron-secret' },
    });
    await expectStatus(r, 200, 'cron bearer sweep');
    const body = await r.json();
    // Fix pass 3: the sweep result also reports `checked` (grievances
    // examined in this pass) — 0 here, the test DB has no grievances.
    // Fix pass 7: it also reports `nudged` (awaiting-contractor
    // reminders sent) — empty here.
    assert.deepEqual(body, { escalated: [], breached: [], autoClosed: [], nudged: [], checked: 0, skipped: 0 });
  });

  it('still accepts an admin session and still rejects non-admins', async () => {
    const admin = await login('admin@test.demo');
    await expectStatus(await api('/api/admin/sweep', json('POST', admin)), 200, 'admin session sweep');
    const officer = await login('l1@test.demo');
    await expectStatus(await api('/api/admin/sweep', json('POST', officer)), 403, 'officer sweep');
  });
});

describe('admin outbox endpoints', () => {
  before(async () => {
    pool = await testPool();
    await resetDb(pool);
    ids = await seedMinimal(pool);
    const app = createApp();
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    port = server.address().port;
  });
  after(async () => { server.close(); });

  it('lists the outbox with counts (admin) and rejects others', async () => {
    await pool.query(
      `INSERT INTO notifications (user_id, kind, channel, title, body, status)
       VALUES ($1, 'test_mail', 'email', 'outbox-list', 'body', 'pending')`,
      [ids.admin]);
    const admin = await login('admin@test.demo');
    const r = await api('/api/admin/outbox', json('GET', admin));
    await expectStatus(r, 200, 'outbox list');
    const body = await r.json();
    assert.ok(body.rows.some((n) => n.title === 'outbox-list'));
    assert.equal(body.counts.pending, 1);
    const officer = await login('l1@test.demo');
    await expectStatus(await api('/api/admin/outbox', json('GET', officer)), 403, 'officer outbox list');
    await expectStatus(await api('/api/admin/outbox'), 401, 'no-auth outbox list');
  });

  it('retry pass with no provider leaves rows pending (skipped)', async () => {
    await pool.query(
      `INSERT INTO notifications (user_id, kind, channel, title, body, status)
       VALUES ($1, 'test_mail', 'email', 'outbox-retry', 'body', 'pending')`,
      [ids.admin]);
    const admin = await login('admin@test.demo');
    const r = await api('/api/admin/outbox/retry', json('POST', admin));
    await expectStatus(r, 200, 'outbox retry');
    const body = await r.json();
    assert.equal(body.sent, 0, 'no email provider: nothing is marked sent');
    assert.ok(body.skipped >= 1, 'rows reported skipped');
    const { rows } = await pool.query(
      "SELECT status, attempts FROM notifications WHERE title = 'outbox-retry'");
    assert.equal(rows[0].status, 'pending');
    assert.equal(rows[0].attempts, 0);
  });
});

describe('status-change Idempotency-Key', () => {
  before(async () => {
    pool = await testPool();
    await resetDb(pool);
    ids = await seedMinimal(pool);
    const app = createApp();
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    port = server.address().port;
  });
  after(async () => { server.close(); });

  it('a retried request with the same key returns the current grievance without re-executing', async () => {
    const contractor = await login('contractor@test.demo');
    const officer = await login('l1@test.demo');
    const c = await api('/api/grievances', json('POST', contractor, {
      package_id: ids.package, category: 'payment_delay',
      subject: 'Idempotency test grievance', description: 'test',
    }));
    await expectStatus(c, 201, 'create grievance');
    const g = await c.json();

    const headers = { 'Idempotency-Key': 'test-key-1' };
    const r1 = await api(`/api/grievances/${g.id}/status`, json('POST', officer, { to: 'Acknowledged' }, headers));
    await expectStatus(r1, 200, 'first acknowledge');
    const b1 = await r1.json();
    assert.equal(b1.status, 'Acknowledged');
    assert.equal(b1.duplicate, undefined);

    const r2 = await api(`/api/grievances/${g.id}/status`, json('POST', officer, { to: 'Acknowledged' }, headers));
    await expectStatus(r2, 200, 'replayed acknowledge');
    const b2 = await r2.json();
    assert.equal(b2.status, 'Acknowledged');
    assert.equal(b2.duplicate, true, 'replay is flagged');

    const { rows: audits } = await pool.query(
      "SELECT COUNT(*)::int AS n FROM audit_log WHERE grievance_id = $1 AND action = 'status_change'",
      [g.id]);
    assert.equal(audits[0].n, 1, 'exactly one status-change audit row');
    assert.equal(
      await countNotifications("WHERE grievance_id = $1 AND kind = 'status_change'", [g.id]),
      6, '3 recipients x 2 channels, no duplicates');

    // Without a header the same transition is still rejected as invalid —
    // no behaviour change for non-idempotent clients.
    const r3 = await api(`/api/grievances/${g.id}/status`, json('POST', officer, { to: 'Acknowledged' }));
    await expectStatus(r3, 400, 'repeat without header');
  });
});
