/**
 * API integration tests: auth, grievance CRUD, SLA deadlines, clock pause,
 * internal-note privacy, duplicate detection, routing snapshots, audit.
 * Run: npm test
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://rodic:rodic@127.0.0.1:5432/rodic_test_api';

const { testPool, resetDb, seedMinimal, insertGrievance } = await import('./helpers.js');
const { createApp } = await import('../src/index.js');
const { setActiveVariant } = await import('../src/variants.js');
const { computeDeadline, istDateKey } = await import('../src/workingDays.js');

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
    // Redesign, 3 Dec 2026: working days left to the deadline, counted
    // on the same calendar — Sat 5, Tue 8, Wed 9, Thu 10, Fri 11, Sat 12,
    // Tue 15 (Mon 7 is a holiday, Sun 6/13 are Sundays) = 7.
    assert.equal(g.sla_working_days_remaining, 7);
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

  it('test-clock endpoint returns real server time and the effective time (defect 4)', async () => {
    const admin = await login('admin@test.demo');
    const r = await api('/api/admin/test-clock', json('GET', admin));
    await expectStatus(r, 200, 'test-clock');
    const c = await r.json();
    // server_now is the real wall-clock time. It must travel in the JSON
    // body — the old source (the HTTP Date header) is unreadable
    // cross-origin, which is why the Admin screen used to stay on
    // "loading…" on the live deployment.
    assert.ok(c.server_now, 'test-clock response must include server_now');
    assert.ok(Math.abs(new Date(c.server_now).getTime() - Date.now()) < 120000,
      'server_now should be real time');
    // The pause test left the clock at Tue 17:00 IST, so the effective
    // time the SLA engine uses is the test clock, not real time.
    assert.equal(c.enabled, true);
    assert.equal(new Date(c.effective_now).toISOString(), TUE_1700_IST);
    // Reset the clock so later tests see real time.
    const off = await api('/api/admin/test-clock', json('POST', admin, { enabled: false, value: null }));
    await expectStatus(off, 200, 'disable test clock');
    const c2 = await (await api('/api/admin/test-clock', json('GET', admin))).json();
    assert.equal(c2.enabled, false);
    assert.ok(Math.abs(new Date(c2.effective_now).getTime() - Date.now()) < 120000,
      'with the test clock off, effective time is real time');
  });

  it('contractor audit shows friendly labels, never internal field names (defect 7)', async () => {
    const r = await api(`/api/grievances/${grievanceId}/audit`, json('GET', contractorToken));
    await expectStatus(r, 200, 'contractor audit');
    const rows = await r.json();
    assert.ok(rows.length > 0, 'contractor should see audit rows');
    const RAW = ['status', 'level', 'resolve_deadline', 'ack_deadline', 'breached', 'total_paused_working_days'];
    for (const a of rows) {
      assert.ok(!RAW.includes(a.field), `contractor saw raw DB field name: ${a.field}`);
    }
    // The pause/resume wrote a paused-days row — contractors see the
    // friendly label, not the column name.
    assert.ok(rows.some((a) => a.field === 'Paused working days'),
      'contractor audit should show "Paused working days"');
    // Officers still see the raw column names.
    const o = await api(`/api/grievances/${grievanceId}/audit`, json('GET', officerToken));
    const orows = await o.json();
    assert.ok(orows.some((a) => a.field === 'total_paused_working_days'),
      'officer audit should still show the raw field name');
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
    // (The chain must differ from BOTH the seed rule (l1, l2, l3) and the
    // rule the previous test created (l2, l2, l3) — changing only level 1
    // back to l1 reproduces the seed rule and is correctly a 409.)
    const r2 = await api('/api/admin/routing', json('POST', admin, {
      ...body, level1_officer_id: ids.l1, level2_officer_id: ids.l1,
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

  it('variant A (when active): amounts over Rs 25 lakh start at Level 2', async () => {
    // The latest routing rule for this category + package decides the
    // officers (earlier tests created several) — read it instead of
    // assuming the seed rule's officers.
    const admin = await login('admin@test.demo');
    const rules = await (await api('/api/admin/routing', json('GET', admin))).json();
    const latest = rules.find((x) => x.category === 'payment_delay' && x.package_id === ids.package);
    const mk = (subject, amount) => api('/api/grievances', json('POST', contractorToken, {
      package_id: ids.package, category: 'payment_delay', subject,
      description: 'Variant A probe.', amount_involved: amount, confirm_duplicate: true,
    }));
    // Default (inactive): a high-value grievance still starts at Level 1.
    let r = await mk('High-value bill unpaid (core rules)', 3000000);
    await expectStatus(r, 201, 'high-value create (core)');
    let g = await r.json();
    assert.equal(g.level, 1, 'core rules: high-value grievance starts at Level 1');
    assert.equal(g.current_officer_id, latest.level1_officer_id);

    setActiveVariant('A');
    try {
      r = await mk('High-value bill unpaid (variant A)', 3000000);
      await expectStatus(r, 201, 'high-value create (variant A)');
      g = await r.json();
      assert.equal(g.level, 2, 'variant A: over Rs 25 lakh starts at Level 2');
      assert.equal(g.current_officer_id, latest.level2_officer_id);
      assert.equal(g.ack_deadline, null, 'variant A: no L1 ack step at Level 2');
      r = await mk('Bill at the Rs 25 lakh threshold (variant A)', 2500000);
      g = await r.json();
      assert.equal(g.level, 1, 'variant A: exactly Rs 25 lakh stays at Level 1');
    } finally {
      setActiveVariant(null);
    }
  });

  it('variant C (when active): second dispute goes straight to Level 3 with a 3-day deadline', async () => {
    const officer = officerToken;
    // First dispute (core rules): normal reopen, level unchanged.
    let r = await api(`/api/grievances/${grievanceId}/status`, json('POST', officer, { to: 'Resolved', reply: 'Paid in full.' }));
    await expectStatus(r, 200, 'resolve');
    // Redesign, 3 Dec 2026: a resolved grievance has no live deadline.
    let resolved = await r.json();
    assert.equal(resolved.sla_working_days_remaining, null);
    r = await api(`/api/grievances/${grievanceId}/status`, json('POST', contractorToken, { to: 'Under review' }));
    await expectStatus(r, 200, 'first dispute (core)');
    let g = await r.json();
    assert.equal(g.status, 'Reopened', 'a dispute lands in the Reopened state, not straight back to Under review');
    assert.equal(g.level, 1, 'first dispute reopens at the same level');
    assert.equal(g.reopened_count, 1);
    // The officer then picks the reopened case back up.
    r = await api(`/api/grievances/${grievanceId}/status`, json('POST', officer, { to: 'Under review' }));
    await expectStatus(r, 200, 'officer resumes a reopened grievance');
    g = await r.json();
    assert.equal(g.status, 'Under review');

    // Second dispute with variant C active: straight to Level 3.
    r = await api(`/api/grievances/${grievanceId}/status`, json('POST', officer, { to: 'Resolved', reply: 'Paid again.' }));
    await expectStatus(r, 200, 'resolve again');
    setActiveVariant('C');
    try {
      r = await api(`/api/grievances/${grievanceId}/status`, json('POST', contractorToken, { to: 'Under review' }));
      await expectStatus(r, 200, 'second dispute (variant C)');
      g = await r.json();
      assert.equal(g.status, 'Reopened', 'a second dispute also lands in Reopened, at Level 3');
      assert.equal(g.level, 3, 'variant C: second dispute goes straight to Level 3');
      assert.equal(g.current_officer_id, ids.l3);
      assert.equal(g.reopened_count, 2);
      const expected = computeDeadline(istDateKey(new Date()), 3, new Set(['2026-12-07']));
      assert.equal(new Date(g.resolve_deadline).toISOString(), expected.toISOString(),
        'variant C: second dispute gets a 3-working-day deadline');
    } finally {
      setActiveVariant(null);
    }
  });

  it('exports the grievance register as Excel with public fields only', async () => {
    const ExcelJS = (await import('exceljs')).default;
    const admin = await login('admin@test.demo');
    const r = await api('/api/grievances/export.xlsx', json('GET', admin));
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /spreadsheetml\.sheet/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await r.arrayBuffer());
    const ws = wb.getWorksheet('Grievance register');
    assert.ok(ws, 'workbook must have a Grievance register sheet');
    const header = ws.getRow(1).values.map(String).join(' | ');
    assert.match(header, /Grievance no\./);
    assert.match(header, /Satisfaction/);
    let found = false;
    let leaked = false;
    ws.eachRow((row) => {
      const text = row.values.map(String).join(' | ');
      if (text.includes('GRV-2026-0001')) found = true;
      if (text.includes('INTERNAL SECRET')) leaked = true;
    });
    assert.ok(found, 'register must include GRV-2026-0001');
    assert.ok(!leaked, 'register must never contain internal-note text');
  });

  it('serves a PDF acknowledgement letter with the grievance number', async () => {
    const r = await api(`/api/grievances/${grievanceId}/acknowledgement.pdf`, json('GET', contractorToken));
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /application\/pdf/);
    const buf = Buffer.from(await r.arrayBuffer());
    assert.equal(buf.subarray(0, 4).toString(), '%PDF');
    // PDFKit writes text as hex strings even with compress:false, so
    // decode every <...> hex run before searching the letter's text.
    const raw = buf.toString('latin1');
    const parts = [];
    for (const m of raw.matchAll(/<([0-9A-Fa-f\s]+)>/g)) {
      const hex = m[1].replace(/\s+/g, '');
      if (hex.length > 0 && hex.length % 2 === 0) parts.push(Buffer.from(hex, 'hex').toString('latin1'));
    }
    const text = parts.join('');
    assert.ok(text.includes('GRV-2026-0001'), 'letter must show the grievance number');
    assert.ok(text.includes('Acknowledgement of Grievance'));
    assert.ok(!text.includes('INTERNAL SECRET'), 'letter must never contain internal-note text');
  });

  it('resolves grievance numbers in the detail route and never 500s on bad ids', async () => {
    // The shared grievance is GRV-2026-0001; its number must resolve.
    const admin = await login('admin@test.demo');
    let r = await api('/api/grievances/GRV-2026-0001', json('GET', admin));
    await expectStatus(r, 200, 'detail by grievance number');
    let g = await r.json();
    assert.equal(g.number, 'GRV-2026-0001');
    // Unknown number and garbage ids are 404, never 500 (previously
    // Number("GRV-...") was NaN and pg threw "invalid input syntax").
    r = await api('/api/grievances/GRV-2026-9999', json('GET', admin));
    assert.equal(r.status, 404);
    r = await api('/api/grievances/not-an-id', json('GET', admin));
    assert.equal(r.status, 404);
    r = await api('/api/grievances/99999', json('GET', admin));
    assert.equal(r.status, 404);
    // The acknowledgement PDF also accepts the number form.
    r = await api('/api/grievances/GRV-2026-0001/acknowledgement.pdf', json('GET', contractorToken));
    assert.equal(r.status, 200);
    // Invalid list filters are 400, not 500.
    r = await api('/api/grievances?level=abc', json('GET', admin));
    assert.equal(r.status, 400);
    r = await api('/api/grievances?package_id=abc', json('GET', admin));
    assert.equal(r.status, 400);
    // A fresh grievance's number resolves on the audit + status routes too.
    r = await api('/api/grievances', json('POST', contractorToken, {
      package_id: ids.package,
      category: 'payment_delay',
      subject: 'Retention money of Rs 4,00,000 not released after defect liability period',
      description: 'Retention money has not been released after the defect liability period ended.',
    }));
    await expectStatus(r, 201, 'create fresh grievance for number routes');
    const fresh = await r.json();
    r = await api(`/api/grievances/${fresh.number}/audit`, json('GET', admin));
    await expectStatus(r, 200, 'audit by grievance number');
    const l1 = await login('l1@test.demo');
    r = await api(`/api/grievances/${fresh.number}/status`, json('POST', l1, { to: 'Acknowledged' }));
    await expectStatus(r, 200, 'status by grievance number');
    const updated = await r.json();
    assert.equal(updated.status, 'Acknowledged');
  });

  it('lets the raising contractor rate a Closed grievance once, 1-5', async () => {
    // The shared grievance is Under review at Level 3 after the variant C
    // test — only its CURRENT officer (L3) may resolve it. The variant C
    // test left the shared grievance Reopened at Level 3, so L3 resumes it
    // (Reopened → Under review) before resolving.
    const l3 = await login('l3@test.demo');
    let r = await api(`/api/grievances/${grievanceId}/status`, json('POST', l3, { to: 'Under review' }));
    await expectStatus(r, 200, 'l3 resumes the reopened grievance');
    r = await api(`/api/grievances/${grievanceId}/status`, json('POST', l3, { to: 'Resolved', reply: 'Paid in full.' }));
    await expectStatus(r, 200, 'resolve for rating');
    r = await api(`/api/grievances/${grievanceId}/status`, json('POST', contractorToken, { to: 'Closed' }));
    await expectStatus(r, 200, 'contractor closes');
    r = await api(`/api/grievances/${grievanceId}/satisfaction`, json('POST', contractorToken, {
      rating: 5, comment: 'Resolved quickly, thank you.',
    }));
    await expectStatus(r, 200, 'rate 5 stars');
    const g = await r.json();
    assert.equal(g.satisfaction_rating, 5);
    assert.equal(g.satisfaction_comment, 'Resolved quickly, thank you.');
    // A second rating is rejected; an out-of-range rating is rejected;
    // an officer may not rate it.
    r = await api(`/api/grievances/${grievanceId}/satisfaction`, json('POST', contractorToken, { rating: 4 }));
    assert.equal(r.status, 409);
    r = await api(`/api/grievances/${grievanceId}/satisfaction`, json('POST', contractorToken, { rating: 6 }));
    assert.equal(r.status, 400);
    r = await api(`/api/grievances/${grievanceId}/satisfaction`, json('POST', l3, { rating: 5 }));
    assert.equal(r.status, 403);
  });

  it('requires a written reply to resolve, and reopens to the Reopened state', async () => {
    const l1 = await login('l1@test.demo');
    let r = await api('/api/grievances', json('POST', contractorToken, {
      package_id: ids.package,
      category: 'payment_delay',
      subject: 'Cement bags delivered are of the wrong grade',
      description: 'The delivered cement grade does not match the order.',
    }));
    await expectStatus(r, 201, 'create fresh grievance');
    const fresh = await r.json();
    r = await api(`/api/grievances/${fresh.id}/status`, json('POST', l1, { to: 'Acknowledged' }));
    await expectStatus(r, 200, 'acknowledge');
    // Resolving with no reply (or a blank one) is rejected.
    r = await api(`/api/grievances/${fresh.id}/status`, json('POST', l1, { to: 'Resolved' }));
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /written reply/);
    r = await api(`/api/grievances/${fresh.id}/status`, json('POST', l1, { to: 'Resolved', reply: '  ' }));
    assert.equal(r.status, 400);
    r = await api(`/api/grievances/${fresh.id}/status`, json('POST', l1, { to: 'Resolved', reply: 'Released in full.' }));
    await expectStatus(r, 200, 'resolve with a written reply');
    // A dispute lands in Reopened (not straight back to Under review);
    // the officer then resumes it.
    r = await api(`/api/grievances/${fresh.id}/status`, json('POST', contractorToken, { to: 'Under review' }));
    await expectStatus(r, 200, 'contractor disputes');
    let g = await r.json();
    assert.equal(g.status, 'Reopened');
    assert.equal(g.reopened_count, 1);
    r = await api(`/api/grievances/${fresh.id}/status`, json('POST', l1, { to: 'Under review' }));
    await expectStatus(r, 200, 'officer resumes a reopened grievance');
    g = await r.json();
    assert.equal(g.status, 'Under review');
  });

  it('rejects invalid create inputs with 400, not 500', async () => {
    const base = {
      package_id: ids.package, category: 'payment_delay',
      subject: 'A brand new billing complaint', description: 'Details here.',
    };
    let r = await api('/api/grievances', json('POST', contractorToken, { ...base, category: 'not_a_category' }));
    assert.equal(r.status, 400);
    r = await api('/api/grievances', json('POST', contractorToken, { ...base, package_id: 99999 }));
    assert.equal(r.status, 400);
    r = await api('/api/grievances', json('POST', contractorToken, { ...base, amount_involved: 'abc' }));
    assert.equal(r.status, 400);
    r = await api('/api/grievances', json('POST', contractorToken, { ...base, amount_involved: -5 }));
    assert.equal(r.status, 400);
    r = await api('/api/grievances', json('POST', contractorToken, { ...base, link_to: 99999 }));
    assert.equal(r.status, 400);
    // A valid link (same company + category) creates normally.
    r = await api('/api/grievances', json('POST', contractorToken, { ...base, link_to: grievanceId }));
    await expectStatus(r, 201, 'create with a valid link_to');
  });

  it('admin can add users and packages; an unassigned officer cannot touch a grievance', async () => {
    const admin = await login('admin@test.demo');
    // Users: create, duplicate email, bad role, contractor without company.
    let r = await api('/api/admin/users', json('POST', admin, {
      name: 'Outsider Officer', email: 'outsider@test.demo', role: 'officer_l1',
    }));
    await expectStatus(r, 201, 'admin adds a user');
    const outsider = await r.json();
    assert.equal(outsider.email, 'outsider@test.demo');
    r = await api('/api/admin/users', json('POST', admin, {
      name: 'Dupe', email: 'outsider@test.demo', role: 'officer_l1',
    }));
    assert.equal(r.status, 409);
    r = await api('/api/admin/users', json('POST', admin, {
      name: 'Bad', email: 'bad@test.demo', role: 'superuser',
    }));
    assert.equal(r.status, 400);
    r = await api('/api/admin/users', json('POST', admin, {
      name: 'NoCo', email: 'noco@test.demo', role: 'contractor',
    }));
    assert.equal(r.status, 400);
    // A non-admin cannot add users.
    r = await api('/api/admin/users', json('POST', contractorToken, {
      name: 'Nope', email: 'nope@test.demo', role: 'officer_l1',
    }));
    assert.equal(r.status, 403);
    // Packages: create + duplicate code.
    r = await api('/api/admin/packages', json('POST', admin, { code: 'PKG-T2', name: 'Second Test Package' }));
    await expectStatus(r, 201, 'admin adds a package');
    r = await api('/api/admin/packages', json('POST', admin, { code: 'PKG-T2', name: 'Again' }));
    assert.equal(r.status, 409);
    // The new officer is not assigned to any grievance: notes 403 on a
    // fresh grievance whose Level 1 officer is L1.
    const outsiderToken = await login('outsider@test.demo');
    let fr = await api('/api/grievances', json('POST', contractorToken, {
      package_id: ids.package,
      category: 'payment_delay',
      subject: 'Price escalation claim for steel reinforcement',
      description: 'Claim for the steel price increase.',
    }));
    await expectStatus(fr, 201, 'create fresh grievance for the scope test');
    const fresh = await fr.json();
    r = await api(`/api/grievances/${fresh.id}/notes`, json('POST', outsiderToken, { body: 'Snooping.' }));
    assert.equal(r.status, 403);
    // The assigned officer CAN add a note (positive control).
    const l1 = await login('l1@test.demo');
    r = await api(`/api/grievances/${fresh.id}/notes`, json('POST', l1, { body: 'Assigned officer note.' }));
    await expectStatus(r, 201, 'assigned officer adds a note');
  });

  it('admin can delete an unreferenced package; referenced ones are refused with a clear 400 (fix pass 9)', async () => {
    const admin = await login('admin@test.demo');
    // Unreferenced package: delete succeeds, leaves the list, and writes
    // an admin audit row (old_value carries the deleted code + name).
    let r = await api('/api/admin/packages', json('POST', admin, { code: 'PKG-DEL', name: 'Deletable Package' }));
    await expectStatus(r, 201, 'create deletable package');
    r = await api('/api/admin/packages/PKG-DEL', json('DELETE', admin));
    await expectStatus(r, 200, 'delete unreferenced package');
    assert.equal((await r.json()).code, 'PKG-DEL');
    const list = await (await api('/api/admin/packages', json('GET', admin))).json();
    assert.ok(!list.some((p) => p.code === 'PKG-DEL'), 'deleted package must leave the list');
    const audit = await (await api('/api/admin/audit', json('GET', admin))).json();
    assert.ok(audit.some((a) => a.action === 'admin_package_deleted'
      && String(a.old_value || '').includes('PKG-DEL')),
      'deletion must be audited (scope admin, old_value carries the code)');
    // Deleting again is a 404, not a 500.
    r = await api('/api/admin/packages/PKG-DEL', json('DELETE', admin));
    assert.equal(r.status, 404);
    // The seeded package is referenced by a routing rule (and by
    // grievances from earlier tests): 400, and the message names the
    // reference instead of surfacing a foreign-key error.
    r = await api('/api/admin/packages/PKG-T', json('DELETE', admin));
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /routing rule/);
    // A package referenced ONLY by a grievance is refused too (inserted
    // directly — the API refuses to raise a grievance with no routing
    // rule, so the rule itself must not be the reference here).
    r = await api('/api/admin/packages', json('POST', admin, { code: 'PKG-GRV', name: 'Grievance Package' }));
    await expectStatus(r, 201, 'create grievance package');
    const grvPkg = await r.json();
    await insertGrievance(pool, {
      number: 'GRV-2026-0099', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: grvPkg.id, category: 'payment_delay',
      subject: 'Grievance on the to-be-kept package',
      l1: ids.l1, l2: ids.l2, l3: ids.l3,
      submitted_at: '2026-12-04T11:30:00.000Z', sla_start_date: '2026-12-04',
      ack_deadline: '2026-12-08T12:30:00.000Z', resolve_deadline: '2026-12-15T12:30:00.000Z',
    });
    r = await api('/api/admin/packages/PKG-GRV', json('DELETE', admin));
    assert.equal(r.status, 400);
    const grvErr = (await r.json()).error;
    assert.match(grvErr, /grievance/);
    assert.doesNotMatch(grvErr, /routing rule/);
    // A contractor cannot delete packages at all.
    r = await api('/api/admin/packages/PKG-GRV', json('DELETE', contractorToken));
    assert.equal(r.status, 403);
  });

  it('never sends the officer reason to the contractor in notifications', async () => {
    const admin = await login('admin@test.demo');
    const l1 = await login('l1@test.demo');
    let r = await api('/api/grievances', json('POST', contractorToken, {
      package_id: ids.package,
      category: 'payment_delay',
      subject: 'Mobilisation advance not released',
      description: 'Advance has not been released.',
    }));
    await expectStatus(r, 201, 'create fresh grievance');
    const fresh = await r.json();
    r = await api(`/api/grievances/${fresh.id}/status`, json('POST', l1, {
      to: 'Acknowledged', reason: 'INTERNAL REASON XYZ — do not share',
    }));
    await expectStatus(r, 200, 'acknowledge with an internal reason');
    const list = async (token) => {
      const res = await api('/api/notifications', json('GET', token));
      await expectStatus(res, 200, 'list notifications');
      return res.json();
    };
    const contractorRows = (await list(contractorToken))
      .filter((n) => n.grievance_number === fresh.number && n.kind === 'status_change');
    assert.ok(contractorRows.length >= 1, 'contractor should have a status-change notification');
    assert.ok(contractorRows.every((n) => !n.body.includes('INTERNAL REASON XYZ')),
      'contractor notification must not contain the internal reason');
    const adminRows = (await list(admin))
      .filter((n) => n.grievance_number === fresh.number && n.kind === 'status_change');
    assert.ok(adminRows.some((n) => n.body.includes('INTERNAL REASON XYZ')),
      'staff notification keeps the reason for officers/admins');
  });

  it('refuses the test clock in production mode instead of silently ignoring it', async () => {
    const admin = await login('admin@test.demo');
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const r = await api('/api/admin/test-clock', json('POST', admin, { enabled: true, value: '2026-12-20T11:30:00.000Z' }));
      assert.equal(r.status, 400);
      assert.match((await r.json()).error, /disabled in production/);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  // ---- fix pass 7 ------------------------------------------------------

  it('paginates the grievance list, and stays a bare array without page params', async () => {
    // Three fresh grievances so there is more than one page.
    for (let i = 1; i <= 3; i++) {
      const r = await api('/api/grievances', json('POST', contractorToken, {
        package_id: ids.package, category: 'payment_delay',
        subject: `Pagination probe ${i} — bill unpaid`,
        description: 'Pagination probe.', confirm_duplicate: true,
      }));
      await expectStatus(r, 201, `pagination probe ${i}`);
    }
    // No pagination params: the old bare-array response, unchanged.
    const all = await (await api('/api/grievances', json('GET', contractorToken))).json();
    assert.ok(Array.isArray(all), 'no page params must return a bare array');
    assert.ok(all.length >= 3);

    const page1 = await (await api('/api/grievances?page=1&page_size=2', json('GET', contractorToken))).json();
    assert.equal(page1.rows.length, 2);
    assert.equal(page1.total, all.length, 'total must count every matching row');
    assert.equal(page1.page, 1);
    assert.equal(page1.page_size, 2);
    assert.equal(page1.total_pages, Math.ceil(all.length / 2));
    // Walking every page covers exactly the unpaginated list (order aside).
    const collected = [...page1.rows];
    for (let p = 2; p <= page1.total_pages; p++) {
      const pg = await (await api(`/api/grievances?page=${p}&page_size=2`, json('GET', contractorToken))).json();
      assert.equal(pg.page, p);
      assert.equal(pg.total, all.length);
      collected.push(...pg.rows);
    }
    assert.equal(collected.length, all.length);
    const seen = new Set(collected.map((g) => g.id));
    assert.equal(seen.size, all.length);
    assert.ok(all.every((g) => seen.has(g.id)));

    const beyond = await (await api(`/api/grievances?page=${page1.total_pages + 1}&page_size=2`, json('GET', contractorToken))).json();
    assert.deepEqual(beyond.rows, []);
    assert.equal(beyond.total, all.length);

    for (const bad of ['page=0', 'page=-1', 'page=abc', 'page_size=0', 'page_size=101', 'page_size=abc']) {
      const r = await api(`/api/grievances?${bad}`, json('GET', contractorToken));
      assert.equal(r.status, 400, `${bad} must be rejected`);
    }
  });

  it('filters the list by breached status', async () => {
    await pool.query('UPDATE grievances SET breached = TRUE WHERE id = $1', [grievanceId]);
    const only = await (await api('/api/grievances?breached=true', json('GET', contractorToken))).json();
    assert.ok(only.length >= 1);
    assert.ok(only.every((g) => g.breached === true), 'every row must be breached');
    assert.ok(only.some((g) => g.id === grievanceId));
    const clean = await (await api('/api/grievances?breached=false', json('GET', contractorToken))).json();
    assert.ok(clean.every((g) => g.breached === false), 'no breached row may leak in');
    assert.ok(!clean.some((g) => g.id === grievanceId));
    const bad = await api('/api/grievances?breached=maybe', json('GET', contractorToken));
    assert.equal(bad.status, 400);
  });

  it('refuses routing rules with a null L2 or L3 officer', async () => {
    const admin = await login('admin@test.demo');
    const base = {
      category: 'other', package_id: ids.package,
      level1_officer_id: ids.l1, level2_officer_id: ids.l2, level3_officer_id: ids.l3,
    };
    const noL2 = await api('/api/admin/routing', json('POST', admin, { ...base, level2_officer_id: undefined }));
    assert.equal(noL2.status, 400);
    assert.match((await noL2.json()).error, /level2_officer_id and level3_officer_id are required/);
    const noL3 = await api('/api/admin/routing', json('POST', admin, { ...base, level3_officer_id: undefined }));
    assert.equal(noL3.status, 400);
    const ghost = await api('/api/admin/routing', json('POST', admin, { ...base, level2_officer_id: 999999 }));
    assert.equal(ghost.status, 400);
    const ok = await api('/api/admin/routing', json('POST', admin, base));
    await expectStatus(ok, 201, 'complete officer chain saves fine');
  });

  it('writes audit rows for attachment uploads, and hides internal ones from contractors', async () => {
    const upload = async (token, filename, internal) => {
      const form = new FormData();
      form.append('file', new Blob(['audit probe'], { type: 'text/plain' }), filename);
      form.append('is_internal', String(internal));
      return fetch(`http://127.0.0.1:${port}/api/grievances/${grievanceId}/attachments`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
    };
    const pub = await upload(officerToken, 'public-audit.txt', false);
    await expectStatus(pub, 201, 'public upload');
    const priv = await upload(officerToken, 'internal-audit.txt', true);
    await expectStatus(priv, 201, 'internal upload');

    const adminAudit = await (await api(`/api/grievances/${grievanceId}/audit`, json('GET', await login('admin@test.demo')))).json();
    const pubRow = adminAudit.find((a) => a.action === 'attachment_uploaded' && a.new_value === 'public-audit.txt');
    assert.ok(pubRow, 'officer audit must show the public upload');
    assert.equal(pubRow.field, 'attachment');
    const privRow = adminAudit.find((a) => a.action === 'attachment_uploaded' && a.new_value === 'internal-audit.txt');
    assert.ok(privRow, 'officer audit must show the internal upload');
    assert.equal(privRow.field, 'internal attachment');

    const contractorAudit = await (await api(`/api/grievances/${grievanceId}/audit`, json('GET', contractorToken))).json();
    assert.ok(contractorAudit.some((a) => a.action === 'attachment_uploaded' && a.new_value === 'public-audit.txt'),
      'contractor audit must show the public upload');
    assert.ok(!contractorAudit.some((a) => a.new_value === 'internal-audit.txt'),
      'contractor audit must never mention the internal upload');
    assert.ok(!contractorAudit.some((a) => a.field && String(a.field).toLowerCase().includes('internal')),
      'no internal field may leak to the contractor');
  });

  it('records admin config changes in the audit trail (admin-only endpoint)', async () => {
    const admin = await login('admin@test.demo');
    const u = await api('/api/admin/users', json('POST', admin, {
      name: 'Audit User', email: 'audit-user@test.demo', role: 'officer_l1',
    }));
    await expectStatus(u, 201, 'create audit user');
    const p = await api('/api/admin/packages', json('POST', admin, { code: 'PKG-AUDIT', name: 'Audit Package' }));
    await expectStatus(p, 201, 'create audit package');
    const r = await api('/api/admin/routing', json('POST', admin, {
      category: 'drawing_approval_delay', package_id: ids.package,
      level1_officer_id: ids.l1, level2_officer_id: ids.l2, level3_officer_id: ids.l3,
    }));
    await expectStatus(r, 201, 'create audit routing rule');

    const rows = await (await api('/api/admin/audit', json('GET', admin))).json();
    assert.ok(Array.isArray(rows));
    const userRow = rows.find((a) => a.action === 'admin_user_created');
    assert.ok(userRow, 'user creation must be audited');
    assert.match(userRow.new_value, /audit-user@test\.demo/);
    assert.ok(rows.some((a) => a.action === 'admin_package_created' && a.new_value.includes('PKG-AUDIT')));
    assert.ok(rows.some((a) => a.action === 'admin_routing_rule_created'));
    assert.ok(rows.every((a) => a.actor_name), 'audit rows carry the actor name');

    // The rows belong to no grievance (scope 'admin', grievance_id NULL).
    const { rows: dbRows } = await pool.query(
      "SELECT grievance_id, scope FROM audit_log WHERE action LIKE 'admin_%'");
    assert.ok(dbRows.length >= 3);
    assert.ok(dbRows.every((a) => a.grievance_id === null && a.scope === 'admin'));

    const forbidden = await api('/api/admin/audit', json('GET', contractorToken));
    assert.equal(forbidden.status, 403, 'contractors must not read the admin audit');
  });
});
