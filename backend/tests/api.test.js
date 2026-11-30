/**
 * API integration tests: auth, grievance CRUD, SLA deadlines, clock pause,
 * internal-note privacy, duplicate detection, routing snapshots, audit.
 * Run: npm test
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://rodic:rodic@127.0.0.1:5432/rodic_test_api';

const { testPool, resetDb, seedMinimal } = await import('./helpers.js');
const { createApp } = await import('../src/index.js');

const FRI_1700_IST = '2026-12-04T11:30:00.000Z'; // Friday 17:00 IST
const TUE_1700_IST = '2026-12-08T11:30:00.000Z'; // Tuesday 17:00 IST

let pool;
let ids;
let server;
let port;
const api = (p, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, opts);
const json = (method, token, body) => ({
  method,
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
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
  const data = await r.json();
  return data.token;
}

describe('grievance API', () => {
  before(async () => {
    pool = await testPool();
    await resetDb(pool);
    ids = await seedMinimal(pool);
    const app = createApp();
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    port = server.address().port;

    // Fix the server clock to Friday 17:00 IST for deterministic deadlines.
    const admin = await login('admin@test.demo');
    const r = await api('/api/admin/test-clock', json('POST', admin, { enabled: true, value: FRI_1700_IST }));
    await expectStatus(r, 200, 'set test clock');
  });

  after(async () => {
    server.close();
    await pool.end();
  });

  let contractorToken;
  let officerToken;
  let grievanceId;

  it('contractor creates a grievance with correct SLA deadlines', async () => {
    contractorToken = await login('contractor@test.demo');
    const r = await api('/api/grievances', json('POST', contractorToken, {
      package_id: ids.package,
      category: 'payment_delay',
      subject: 'Running bill RB-1 unpaid for 60 days',
      description: 'Bill RB-1 for Rs 10,00,000 is unpaid for 60 days.',
      amount_involved: 1000000,
      related_reference: 'RB-1',
    }));
    await expectStatus(r, 201, 'create grievance');
    const g = await r.json();
    grievanceId = g.id;
    assert.match(g.number, /^GRV-2026-\d{4}$/);
    assert.equal(g.status, 'Submitted');
    assert.equal(g.level, 1);
    assert.equal(g.sla_start_date, '2026-12-04');
    // Ack = Fri + 2 working days (Sat 5, Tue 8; Mon 7 is a holiday) -> Tue 18:00 IST.
    assert.equal(new Date(g.ack_deadline).toISOString(), '2026-12-08T12:30:00.000Z');
    // Resolve = Fri + 7 working days -> Tue 15 Dec 18:00 IST.
    assert.equal(new Date(g.resolve_deadline).toISOString(), '2026-12-15T12:30:00.000Z');
    assert.equal(g.original_resolve_deadline, g.resolve_deadline);
    assert.equal(g.current_officer_id, ids.l1);
    assert.equal(g.duplicate_warning, null);
  });

  it('blocks a similar grievance raised within 30 days (409) until confirmed, then creates it', async () => {
    const r = await api('/api/grievances', json('POST', contractorToken, {
      package_id: ids.package,
      category: 'payment_delay',
      subject: 'Running bill RB-1 unpaid 60 days — reminder',
      description: 'Following up on the same unpaid bill.',
    }));
    assert.equal(r.status, 409);
    const blocked = await r.json();
    assert.ok(blocked.duplicates, 'expected duplicates in the 409 body');
    assert.equal(blocked.duplicates[0].number, 'GRV-2026-0001');
    assert.equal(blocked.duplicate_warning.matches[0].number, 'GRV-2026-0001');

    // Confirmed re-raise is a legitimate new grievance: created (201)
    // with the duplicate warning attached.
    const r2 = await api('/api/grievances', json('POST', contractorToken, {
      package_id: ids.package,
      category: 'payment_delay',
      subject: 'Running bill RB-1 unpaid 60 days — reminder',
      description: 'Following up on the same unpaid bill.',
      confirm_duplicate: true,
    }));
    assert.equal(r2.status, 201);
    const g = await r2.json();
    assert.ok(g.duplicate_warning, 'expected a duplicate warning');
    assert.equal(g.duplicate_warning.matches[0].number, 'GRV-2026-0001');
  });

  it('exposes duplicates live via GET /grievances/duplicates while typing', async () => {
    const r = await api(
      `/api/grievances/duplicates?package_id=${ids.package}&category=payment_delay&subject=${encodeURIComponent('Running bill RB-1 unpaid')}`,
      json('GET', contractorToken)
    );
    await expectStatus(r, 200, 'GET duplicates');
    const body = await r.json();
    assert.ok(Array.isArray(body.duplicates));
    assert.ok(body.duplicates.some((d) => d.number === 'GRV-2026-0001'));
    // An unrelated subject in the same category is not a duplicate.
    const r2 = await api(
      `/api/grievances/duplicates?package_id=${ids.package}&category=payment_delay&subject=${encodeURIComponent('Refund for cancelled cement order')}`,
      json('GET', contractorToken)
    );
    await expectStatus(r2, 200, 'GET duplicates (unrelated)');
    assert.equal((await r2.json()).duplicates.length, 0);
  });

  it('never shows internal notes or attachments to contractors', async () => {
    officerToken = await login('l1@test.demo');
    // Officer adds an internal note and a public note.
    let r = await api(`/api/grievances/${grievanceId}/notes`, json('POST', officerToken, {
      body: 'INTERNAL SECRET: verify certification with accounts first.', is_internal: true,
    }));
    await expectStatus(r, 201, 'internal note');
    r = await api(`/api/grievances/${grievanceId}/notes`, json('POST', officerToken, {
      body: 'Public note: asked contractor for the measurement book.', is_internal: false,
    }));
    assert.equal(r.status, 201);

    // Officer uploads an internal file.
    const form = new FormData();
    form.append('file', new Blob(['internal only'], { type: 'text/plain' }), 'secret.txt');
    form.append('is_internal', 'true');
    r = await fetch(`http://127.0.0.1:${port}/api/grievances/${grievanceId}/attachments`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${officerToken}` },
      body: form,
    });
    await expectStatus(r, 201, 'internal attachment');
    const att = await r.json();

    // Contractor fetches the grievance: no internal content anywhere.
    r = await api(`/api/grievances/${grievanceId}`, json('GET', contractorToken));
    const text = await r.text();
    assert.ok(!text.includes('INTERNAL SECRET'), 'internal note leaked in detail payload');
    assert.ok(!text.includes('secret.txt'), 'internal attachment leaked in detail payload');
    assert.ok(text.includes('Public note'), 'public note should be visible');

    // Contractor tries the direct download URL for the internal file.
    r = await api(`/api/grievances/attachments/${att.id}/download`, json('GET', contractorToken));
    assert.equal(r.status, 403);

    // Defect 2: the audit trail must not leak internal-note metadata to
    // the contractor — no 'internal note' entry, author or timestamp.
    r = await api(`/api/grievances/${grievanceId}/audit`, json('GET', contractorToken));
    await expectStatus(r, 200, 'contractor audit');
    const auditText = await r.text();
    assert.ok(!auditText.includes('internal note'), 'internal-note audit entry leaked to contractor');
    assert.ok(!auditText.includes('INTERNAL SECRET'), 'internal note content leaked via audit');
    const contractorAudit = JSON.parse(auditText);
    assert.ok(contractorAudit.every((a) => a.action !== 'note_added' || a.field !== 'internal note'));
    // Officers/admins still see the internal-note audit entry.
    r = await api(`/api/grievances/${grievanceId}/audit`, json('GET', officerToken));
    const officerAudit = await r.json();
    assert.ok(officerAudit.some((a) => a.action === 'note_added' && a.field === 'internal note'),
      'officer should still see the internal-note audit entry');

    // Officer can download it.
    r = await api(`/api/grievances/attachments/${att.id}/download`, json('GET', officerToken));
    assert.equal(r.status, 200);
  });

  it('pauses the clock while Awaiting contractor and shifts deadlines by exactly the paused working days', async () => {
    // Officer: Submitted -> Acknowledged -> Under review -> Awaiting contractor.
    for (const to of ['Acknowledged', 'Under review', 'Awaiting contractor']) {
      const r = await api(`/api/grievances/${grievanceId}/status`, json('POST', officerToken, { to }));
      await expectStatus(r, 200, `transition to ${to}`);
    }
    // Move the test clock to Tuesday 17:00 IST (paused Fri 17:00 -> Tue 17:00
    // = 2 working days: Sat 5 and Tue 8; Sun 6 and Mon 7 holiday skipped).
    const admin = await login('admin@test.demo');
    let r = await api('/api/admin/test-clock', json('POST', admin, { enabled: true, value: TUE_1700_IST }));
    await expectStatus(r, 200, 'move test clock');

    // Contractor replies -> back Under review, clock resumes.
    r = await api(`/api/grievances/${grievanceId}/status`, json('POST', contractorToken, {
      to: 'Under review', reply: 'Measurement book attached.',
    }));
    await expectStatus(r, 200, 'contractor reply');
    const g = await r.json();
    assert.equal(g.total_paused_working_days, 2);
    // Resolve deadline moved by exactly 2 working days: Tue 15 -> Thu 17 Dec.
    assert.equal(new Date(g.resolve_deadline).toISOString(), '2026-12-17T12:30:00.000Z');
    // Original deadline is preserved for display.
    assert.equal(new Date(g.original_resolve_deadline).toISOString(), '2026-12-15T12:30:00.000Z');
  });

  it('rejects invalid transitions and wrong roles', async () => {
    const r = await api(`/api/grievances/${grievanceId}/status`, json('POST', contractorToken, { to: 'Resolved' }));
    assert.equal(r.status, 400);
    const body = await r.json();
    assert.match(body.error, /Cannot move/);
  });

  it('routing changes apply only to new grievances (snapshot)', async () => {
    const admin = await login('admin@test.demo');
    const r = await api('/api/admin/routing', json('POST', admin, {
      category: 'payment_delay', package_id: ids.package,
      level1_officer_id: ids.l2, level2_officer_id: ids.l2, level3_officer_id: ids.l3,
    }));
    await expectStatus(r, 201, 'new routing rule');
    const g = await (await api(`/api/grievances/${grievanceId}`, json('GET', admin))).json();
    assert.equal(g.current_officer_id, ids.l1, 'existing grievance must keep its officer');
  });

  it('rejects an exact duplicate routing rule with 409', async () => {
    const admin = await login('admin@test.demo');
    const body = {
      category: 'payment_delay', package_id: ids.package,
      level1_officer_id: ids.l2, level2_officer_id: ids.l2, level3_officer_id: ids.l3,
    };
    const r = await api('/api/admin/routing', json('POST', admin, body));
    assert.equal(r.status, 409);
    const data = await r.json();
    assert.match(data.error, /already exists/);
    // A different officer chain for the same category + package is fine.
    const r2 = await api('/api/admin/routing', json('POST', admin, {
      ...body, level1_officer_id: ids.l1,
    }));
    assert.equal(r2.status, 201);
  });

  it('notifies the admin on create and status changes, and explains the breach-rate bars', async () => {
    const admin = await login('admin@test.demo');
    const r = await api('/api/notifications', json('GET', admin));
    await expectStatus(r, 200, 'admin notifications');
    const rows = await r.json();
    // Admin was notified of the create and of every status change on
    // GRV-2026-0001 (defect 3: previously the admin list was empty).
    assert.ok(rows.length > 0, 'admin should have notifications');
    assert.ok(rows.some((n) => n.kind === 'created' && n.grievance_number === 'GRV-2026-0001'),
      'admin should have the created notification');
    assert.ok(rows.some((n) => n.kind === 'status_change' && n.grievance_number === 'GRV-2026-0001'),
      'admin should have status-change notifications');
    const unread = await (await api('/api/notifications/unread-count', json('GET', admin))).json();
    assert.equal(unread.unread, rows.filter((n) => !n.is_read).length,
      'badge count must use the same scope as the list (in_app, own, unread)');

    const d = await api('/api/dashboard', json('GET', admin));
    const dash = await d.json();
    // Defect 6: the response states exactly what the bars count.
    assert.ok(typeof dash.breach_rate_definition === 'string' && dash.breach_rate_definition.length > 20);
    assert.match(dash.breach_rate_definition, /currently assigned/);
    // Breached counts across officers reconcile with the headline total.
    const summed = dash.breach_rate_per_officer.reduce((acc, o) => acc + o.breached, 0);
    assert.equal(summed, dash.totals.breached);
    for (const o of dash.breach_rate_per_officer) {
      assert.equal(o.handled, o.handled_open + o.handled_resolved_closed);
    }
  });

  it('records an audit trail and serves the dashboard', async () => {
    const admin = await login('admin@test.demo');
    const r = await api(`/api/grievances/${grievanceId}/audit`, json('GET', admin));
    assert.equal(r.status, 200);
    const rows = await r.json();
    const actions = rows.map((x) => x.action);
    assert.ok(actions.includes('create'));
    assert.ok(actions.filter((a) => a === 'status_change').length >= 4);

    const d = await api('/api/dashboard', json('GET', admin));
    assert.equal(d.status, 200);
    const dash = await d.json();
    assert.ok(dash.totals.total >= 2);
    assert.ok(dash.open_by_level['1'] >= 1);
    assert.ok('0-7' in dash.ageing_buckets_working_days);
  });
});
