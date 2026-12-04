/**
 * Dashboard filter tests (gap b, 1 Dec 2026): officer + submitted-date
 * range filters narrow every aggregate; invalid values are 400; the
 * response lists the officers present in the scoped set.
 * Run: npm test
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://rodic:rodic@127.0.0.1:5432/rodic_test_dash';

const { testPool, resetDb, seedMinimal, insertGrievance } = await import('./helpers.js');
const { createApp } = await import('../src/index.js');

let pool;
let ids;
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

describe('dashboard filters', () => {
  let admin;
  before(async () => {
    pool = await testPool();
    await resetDb(pool);
    ids = await seedMinimal(pool);
    // Two open grievances: different officers, different submitted dates.
    await insertGrievance(pool, {
      number: 'GRV-2026-0001', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay', subject: 'November case',
      status: 'Submitted', level: 1, l1: ids.l1, l2: ids.l2, l3: ids.l3,
      current_officer_id: ids.l1,
      submitted_at: '2026-11-20T06:30:00Z', sla_start_date: '2026-11-20',
      resolve_deadline: '2026-11-27T12:30:00Z',
    });
    await insertGrievance(pool, {
      number: 'GRV-2026-0002', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay', subject: 'December case',
      status: 'Submitted', level: 1, l1: ids.l1, l2: ids.l2, l3: ids.l3,
      current_officer_id: ids.l2,
      submitted_at: '2026-12-01T06:30:00Z', sla_start_date: '2026-12-01',
      resolve_deadline: '2026-12-10T12:30:00Z',
    });
    const app = createApp();
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    port = server.address().port;
    admin = await login('admin@test.demo');
  });
  after(async () => { server.close(); await pool.end(); });

  it('returns all grievances unfiltered, with the officers list', async () => {
    const r = await api('/api/dashboard', json('GET', admin));
    await expectStatus(r, 200, 'dashboard unfiltered');
    const d = await r.json();
    assert.equal(d.totals.total, 2);
    assert.equal(d.totals.open, 2);
    assert.deepEqual(d.filters, { officer_id: null, from: null, to: null });
    assert.deepEqual(
      d.officers.map((o) => o.name).sort(),
      ['L1 Officer', 'L2 Officer']);
  });

  it('officer filter narrows every aggregate to that officer', async () => {
    const r = await api(`/api/dashboard?officer_id=${ids.l1}`, json('GET', admin));
    await expectStatus(r, 200, 'dashboard officer filter');
    const d = await r.json();
    assert.equal(d.totals.total, 1);
    assert.equal(d.totals.open, 1);
    assert.equal(d.filters.officer_id, ids.l1);
    assert.equal(d.breach_rate_per_officer.length, 1);
    assert.equal(d.breach_rate_per_officer[0].officer, 'L1 Officer');
    assert.equal(d.oldest_open.length, 1);
    assert.equal(d.oldest_open[0].number, 'GRV-2026-0001');
    // The officers list is NOT narrowed by the officer filter itself.
    assert.equal(d.officers.length, 2);
  });

  it('date-range filter narrows to grievances submitted in range (IST dates)', async () => {
    const r = await api('/api/dashboard?from=2026-12-01&to=2026-12-01', json('GET', admin));
    await expectStatus(r, 200, 'dashboard date filter');
    const d = await r.json();
    assert.equal(d.totals.total, 1);
    assert.equal(d.oldest_open[0].number, 'GRV-2026-0002');
    assert.deepEqual(d.filters, { officer_id: null, from: '2026-12-01', to: '2026-12-01' });

    const r2 = await api('/api/dashboard?from=2026-12-02', json('GET', admin));
    const d2 = await r2.json();
    assert.equal(d2.totals.total, 0);
    assert.equal(d2.totals.open, 0);
  });

  it('officer + date filters combine', async () => {
    const r = await api(
      `/api/dashboard?officer_id=${ids.l2}&from=2026-11-01&to=2026-11-30`, json('GET', admin));
    await expectStatus(r, 200, 'dashboard combined filters');
    const d = await r.json();
    assert.equal(d.totals.total, 0, 'L2 officer has no November case');
  });

  it('rejects invalid filter values with 400', async () => {
    await expectStatus(
      await api('/api/dashboard?from=not-a-date', json('GET', admin)), 400, 'bad from');
    await expectStatus(
      await api('/api/dashboard?from=2026-12-02&to=2026-12-01', json('GET', admin)),
      400, 'from after to');
    await expectStatus(
      await api('/api/dashboard?officer_id=abc', json('GET', admin)), 400, 'bad officer_id');
  });

  it('filters still respect role scoping for contractors', async () => {
    const contractor = await login('contractor@test.demo');
    const r = await api(`/api/dashboard?officer_id=${ids.l1}`, json('GET', contractor));
    await expectStatus(r, 200, 'contractor dashboard filter');
    const d = await r.json();
    assert.equal(d.totals.total, 1, 'own company only, officer-filtered');
  });

  it('L-2: aggregates select only needed columns and report truncation', async () => {
    const r = await api('/api/dashboard', json('GET', admin));
    await expectStatus(r, 200, 'dashboard');
    const d = await r.json();
    assert.equal(d.truncated, false, 'two grievances cannot hit the 5000-row cap');
    assert.equal(d.totals.total, 2);
    assert.equal(d.totals.open, 2);
    assert.ok(d.open_by_level);
    assert.ok(d.ageing_buckets_working_days);
    assert.ok(Array.isArray(d.breach_rate_per_officer));
  });
});
