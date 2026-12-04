/**
 * Regression tests for the API client's GET cache (fix pass 3, 1 Dec 2026).
 *
 * The cache used to be keyed by URL only, so after a sign-out + sign-in as
 * a different user the dashboard briefly served the PREVIOUS user's
 * role-scoped figures (a contractor saw the admin's global figures,
 * including other companies' grievances, until Refresh was clicked).
 * These tests prove a session change — login, logout, user switch — never
 * serves another user's cached data.
 *
 * H-1 (4 Dec 2026): the session is an HttpOnly cookie, not a Bearer token
 * in localStorage. The client sends `credentials: 'include'` and never an
 * Authorization header; the cache is namespaced by the session user's id.
 * The tests below prove that, and that localStorage is never touched.
 *
 * Run: npm test   (node --test; no browser, no Vite, no Postgres)
 * The browser globals the client needs (localStorage, fetch) are stubbed
 * here; the client is imported dynamically AFTER the stubs are in place.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

// --- browser stubs -------------------------------------------------------
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

// The "server" answers /api/dashboard differently per session user —
// the admin sees global figures, the contractor only their own company.
// The audit endpoint answers with admin audit rows (fix pass 9).
// The stub keys off the session user the client reports (the cookie is
// invisible to this code, exactly as in a real browser — H-1), and
// records every request's credentials + headers for the assertions.
const ADMIN_DASH = { totals: { total: 8, open: 6 }, scope: 'admin-global' };
const CONTRACTOR_DASH = { totals: { total: 2, open: 2 }, scope: 'contractor-own-company' };
const AUDIT_ROWS = [
  { id: 1, action: 'admin_package_created', field: 'package', old_value: null, new_value: 'PKG-1 — Test', created_at: '2026-12-01T10:00:00.000Z', actor_name: 'Anita Deshmukh' },
  { id: 2, action: 'admin_package_deleted', field: 'package', old_value: 'PKG-0 — Old', new_value: null, created_at: '2026-12-01T11:00:00.000Z', actor_name: 'Anita Deshmukh' },
];
let fetchCalls = 0;
let lastOpts = null;
globalThis.fetch = async (url, opts = {}) => {
  fetchCalls += 1;
  lastOpts = opts;
  if (String(url).endsWith('/api/admin/audit')) {
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify(AUDIT_ROWS),
    };
  }
  // H-1: the client sends no Authorization header; the session is the
  // cookie. The stub reads the session user from the client module to
  // decide which payload to return (the real server reads the cookie).
  const uid = api.getSessionUserId();
  const payload = uid === 'contractor' ? CONTRACTOR_DASH : ADMIN_DASH;
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => JSON.stringify(payload),
  };
};

const api = await import('./api.js');

describe('H-1 HttpOnly cookie session (4 Dec 2026)', () => {
  it('api() sends credentials:include and never an Authorization header', async () => {
    api.setSessionUser({ id: 'admin' });
    fetchCalls = 0;
    await api.api('/api/dashboard');
    assert.equal(lastOpts.credentials, 'include', 'the cookie must be sent on every call');
    assert.equal(lastOpts.headers.Authorization, undefined, 'no Bearer token may be sent');
  });

  it('never writes the session to localStorage', async () => {
    api.setSessionUser({ id: 'admin' });
    api.setSessionUser(null);
    api.setSessionUser({ id: 'contractor' });
    await api.api('/api/dashboard');
    assert.equal(store.size, 0, 'localStorage must stay empty — the session lives in the cookie');
  });
});

describe('cachedApi user scoping (fix pass 3)', () => {
  it('caches within the TTL for the same user', async () => {
    api.setSessionUser({ id: 'admin' });
    fetchCalls = 0;
    const first = await api.cachedApi('/api/dashboard', 60000);
    const second = await api.cachedApi('/api/dashboard', 60000);
    assert.equal(first.scope, 'admin-global');
    assert.equal(second.scope, 'admin-global');
    assert.equal(fetchCalls, 1, 'second call must come from the cache');
  });

  it('never serves the previous user’s data after a user switch', async () => {
    api.setSessionUser({ id: 'admin' });
    const asAdmin = await api.cachedApi('/api/dashboard', 60000);
    assert.equal(asAdmin.scope, 'admin-global');

    // Sign out as admin, sign in as a contractor: the cached admin
    // figures must NOT be served to the contractor.
    api.setSessionUser({ id: 'contractor' });
    const asContractor = await api.cachedApi('/api/dashboard', 60000);
    assert.equal(asContractor.scope, 'contractor-own-company');
    assert.equal(asContractor.totals.total, 2, 'contractor sees only their own company');
    assert.notEqual(asContractor.totals.total, asAdmin.totals.total);
  });

  it('refetches after logout + login as the first user again', async () => {
    api.setSessionUser({ id: 'admin' });
    await api.cachedApi('/api/dashboard', 60000);
    api.setSessionUser(null); // logout clears the cache
    api.setSessionUser({ id: 'admin' }); // login again
    fetchCalls = 0;
    const again = await api.cachedApi('/api/dashboard', 60000);
    assert.equal(again.scope, 'admin-global');
    assert.equal(fetchCalls, 1, 'logout must have cleared the cache');
  });

  it('invalidateCache(prefix) still invalidates namespaced keys', async () => {
    api.setSessionUser({ id: 'admin' });
    await api.cachedApi('/api/dashboard', 60000);
    fetchCalls = 0;
    api.invalidateCache('/api/dashboard');
    await api.cachedApi('/api/dashboard', 60000);
    assert.equal(fetchCalls, 1, 'Refresh must refetch after invalidation');
    // …but an unrelated cached entry survives.
    await api.cachedApi('/api/packages', 60000);
    await api.cachedApi('/api/packages', 60000);
    assert.equal(fetchCalls, 2, 'packages fetched once, dashboard once');
  });

  it('apiUrl() builds download URLs from the API base, not the frontend origin', async () => {
    // Fix pass 6: file downloads used to use relative /api/... URLs, which
    // work in local dev (Vite proxy) but on Vercel hit the SPA rewrite and
    // returned the HTML shell instead of the file. apiUrl() prefixes the
    // configured VITE_API_URL. Under plain Node (this test) import.meta.env
    // does not exist, so the base is '' and the path is returned unchanged
    // — the configured-base case is proven by the production build + the
    // live download check (see audit-2026-12-01.md).
    const { apiUrl } = await import('./api.js');
    assert.equal(
      apiUrl('/api/grievances/1/acknowledgement.pdf'),
      '/api/grievances/1/acknowledgement.pdf',
    );
    assert.equal(apiUrl('/api/grievances/export.xlsx'), '/api/grievances/export.xlsx');
  });
});

describe('fetchAdminAudit (fix pass 9)', () => {
  it('hits /api/admin/audit and returns the rows', async () => {
    const rows = await api.fetchAdminAudit();
    assert.equal(rows.length, 2);
    assert.equal(rows[0].action, 'admin_package_created');
    assert.equal(rows[1].action, 'admin_package_deleted');
    assert.equal(rows[1].old_value, 'PKG-0 — Old');
  });

  it('refetches on every call — the audit tab must never serve a stale list', async () => {
    // Fix pass 9 regression: the Admin audit tab used to load once on
    // mount and never again, so a change made in the session only
    // appeared after a full page reload. fetchAdminAudit bypasses the
    // GET cache entirely; each call is a fresh request.
    fetchCalls = 0;
    await api.fetchAdminAudit();
    await api.fetchAdminAudit();
    assert.equal(fetchCalls, 2, 'each refresh must hit the server');
  });
});

describe('buildGrievanceQuery (fix pass 7)', () => {
  it('builds the full filter + pagination query', async () => {
    const { buildGrievanceQuery } = await import('./api.js');
    const q = buildGrievanceQuery({
      status: 'Under review', category: 'payment_delay', level: 2,
      packageId: 3, q: 'GRV-2026-0001', breached: true, page: 2, pageSize: 20,
    });
    const params = new URLSearchParams(q);
    assert.equal(params.get('status'), 'Under review');
    assert.equal(params.get('category'), 'payment_delay');
    assert.equal(params.get('level'), '2');
    assert.equal(params.get('package_id'), '3');
    assert.equal(params.get('q'), 'GRV-2026-0001');
    assert.equal(params.get('breached'), 'true');
    assert.equal(params.get('page'), '2');
    assert.equal(params.get('page_size'), '20');
  });

  it('omits empty filters, and sends no pagination params unless asked', async () => {
    const { buildGrievanceQuery } = await import('./api.js');
    // No pagination params: the API returns the legacy bare array — the
    // deep-link resolver in GrievanceDetail depends on that shape.
    assert.equal(buildGrievanceQuery({}), '');
    assert.equal(buildGrievanceQuery({ status: '', q: '   ', breached: false }), '');
    assert.equal(
      buildGrievanceQuery({ status: 'Submitted', page: 1, pageSize: 20 }),
      'status=Submitted&page=1&page_size=20',
    );
    // A search term is trimmed; breached=false sends nothing.
    assert.equal(
      buildGrievanceQuery({ q: '  bill unpaid ', breached: false }),
      'q=bill+unpaid',
    );
  });
});

describe('monthlyTrend + slaCompliance (UI polish, 3 Dec 2026)', () => {
  it('buckets raised/resolved by IST month, oldest to newest', async () => {
    const { monthlyTrend } = await import('./api.js');
    const now = new Date('2026-12-03T10:00:00+05:30');
    const rows = [
      { submitted_at: '2026-12-01T04:00:00.000Z', resolved_at: null, closed_at: null, level: 1 },
      { submitted_at: '2026-11-15T04:00:00.000Z', resolved_at: '2026-12-02T04:00:00.000Z', closed_at: null, level: 2 },
      { submitted_at: '2026-06-01T04:00:00.000Z', resolved_at: null, closed_at: null, level: 3 }, // outside a 6-month window ending Dec
    ];
    const trend = monthlyTrend(rows, 6, now);
    assert.equal(trend.length, 6);
    assert.deepEqual(trend.map((m) => m.label), ['Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec']);
    const dec = trend[5];
    assert.equal(dec.raised, 1);
    assert.equal(dec.resolved, 1); // November case resolved in December
    assert.equal(dec.l1, 1);
    const nov = trend[4];
    assert.equal(nov.raised, 1);
    assert.equal(nov.l2, 1);
    assert.equal(nov.resolved, 0);
  });

  it('slaCompliance is null with no handled cases, else handled-minus-breached', async () => {
    const { slaCompliance } = await import('./api.js');
    assert.equal(slaCompliance([]), null);
    assert.equal(slaCompliance([{ handled: 0, breached: 0 }]), null);
    assert.equal(slaCompliance([{ handled: 8, breached: 1 }]), 88);
    assert.equal(slaCompliance([
      { handled: 2, breached: 0 }, { handled: 2, breached: 1 },
    ]), 75);
  });
});

describe('fmtRelative (mockup notification timestamps)', () => {
  it('renders just now / minutes / hours / days, then the IST day', async () => {
    const { fmtRelative } = await import('./api.js');
    const now = new Date('2026-12-03T10:00:00+05:30');
    assert.equal(fmtRelative('2026-12-03T09:59:30+05:30', now), 'just now');
    assert.equal(fmtRelative('2026-12-03T09:55:00+05:30', now), '5 min ago');
    assert.equal(fmtRelative('2026-12-03T08:00:00+05:30', now), '2 h ago');
    assert.equal(fmtRelative('2026-11-30T10:00:00+05:30', now), '3 d ago');
    assert.equal(fmtRelative('2026-10-01T10:00:00+05:30', now), '1/10/2026');
    assert.equal(fmtRelative(null, now), '—');
    assert.equal(fmtRelative('not-a-date', now), '—');
  });
});
