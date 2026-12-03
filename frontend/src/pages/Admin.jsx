import { useEffect, useState, useCallback } from 'react';
import { api, fetchAdminAudit, deleteAdminPackage, deleteAdminHoliday, getLastServerTime, fmtDate, fmtDay, CATEGORIES, roleLabel } from '../api.js';
import { Spinner, EmptyState } from '../components.jsx';

/** Format a Date as a `datetime-local` value in IST (for the test-clock input). */
function toDateTimeLocalIST(d) {
  if (!d || Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

/** Parse a pasted date string into YYYY-MM-DD (defect 16). Accepts ISO
 * (2026-12-25), Indian DD/MM/YYYY and DD-MM-YYYY, and unambiguous
 * MM/DD/YYYY (first part ≤ 12 while the second is > 12). Returns '' if
 * it cannot be parsed. */
function parsePastedDate(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    // Indian DD/MM/YYYY is the default; MM/DD/YYYY only when it is the
    // only reading that makes sense (first ≤ 12, second > 12).
    const [day, month] = a > 12 || b <= 12 ? [a, b] : [b, a];
    if (day < 1 || day > 31 || month < 1 || month > 12) return '';
    return `${m[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  return '';
}

/**
 * Admin — routing, packages, holidays, test clock, outbox, users, audit.
 *
 * Redesign, 3 Dec 2026: the sidebar links each admin area directly, so
 * this page accepts `initialTab` + `visibleTabs` (a single-tab view
 * hides the tab bar entirely). `title`/`subtitle` come from the route.
 * The full Admin view (no props) still shows every tab, as before.
 * Packages moved out of the Users tab into their own tab — the sidebar
 * has a "Packages & Routing" item, so packages need a real destination.
 */
export default function Admin({ initialTab = 'routing', title, subtitle, visibleTabs }) {
  const [tab, setTab] = useState(initialTab);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [rules, setRules] = useState([]);
  const [holidays, setHolidays] = useState([]);
  const [users, setUsers] = useState([]);
  const [packages, setPackages] = useState([]);
  const [companies, setCompanies] = useState([]);
  const [clock, setClock] = useState(null);
  // Gap (c): the outbox list/retry endpoints exist, but there was no
  // Outbox tab in this UI. Read-only list + one "retry pass" button.
  const [outbox, setOutbox] = useState(null);
  // Fix pass 7: the admin config audit trail (users/packages/routing
  // changes) — read-only list, newest first.
  const [adminAudit, setAdminAudit] = useState([]);

  const [ruleForm, setRuleForm] = useState({ category: '', package_id: '', level1_officer_id: '', level2_officer_id: '', level3_officer_id: '' });
  const [holForm, setHolForm] = useState({ day: '', label: '' });
  const [userForm, setUserForm] = useState({ name: '', email: '', role: '', company_id: '' });
  const [pkgForm, setPkgForm] = useState({ code: '', name: '' });
  const [clockForm, setClockForm] = useState({ enabled: false, value: '' });
  const [busy, setBusy] = useState(false);
  // Fix pass 10: delete confirmations used to be native confirm() calls.
  // A native confirm is inert under automated/headless browsers — the
  // live verification (1 Dec 2026) proved it: the modal opens with no
  // handler attached, the renderer thread parks on it forever, and the
  // DELETE never fires (8 clicks, no dialog, no message, row persists).
  // Confirmations are in-app React state now, so they work in every
  // browser and need no native-dialog handler. { kind: 'package', code }
  // or { kind: 'holiday', id, label }.
  const [pendingDelete, setPendingDelete] = useState(null);
  // Defect 17, fixed 1 Dec 2026: the server's current time used to come
  // from the HTTP Date header of the last API response (api.js captures
  // it) — but browsers cannot read that header cross-origin, so the
  // Test clock tab stayed on "loading…" forever on the live deployment.
  // The test-clock endpoint now returns server_now / effective_now in
  // its JSON body; the header is only a fallback for an older backend.
  const [serverTime, setServerTime] = useState(null);
  const [effectiveNow, setEffectiveNow] = useState(null);

  const applyClockResponse = useCallback((c) => {
    setClock(c);
    // The stored value is an ISO timestamp; show it as IST wall time in
    // the datetime-local input (fix pass 6: slicing the UTC string showed
    // UTC hours labelled IST, and saving re-parsed it as browser-local).
    setClockForm({ enabled: !!c.enabled, value: c.value ? toDateTimeLocalIST(new Date(c.value)) : '' });
    setServerTime(c.server_now ? new Date(c.server_now) : getLastServerTime());
    setEffectiveNow(c.effective_now ? new Date(c.effective_now) : null);
  }, []);

  const refreshServerTime = useCallback(async () => {
    try {
      applyClockResponse(await api('/api/admin/test-clock'));
    } catch { /* keep the last known server time */ }
  }, [applyClockResponse]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [r, h, u, p, c, o, co, au] = await Promise.all([
        api('/api/admin/routing'),
        api('/api/admin/holidays'),
        api('/api/admin/users'),
        api('/api/packages'),
        api('/api/admin/test-clock'),
        api('/api/admin/outbox'),
        api('/api/admin/companies'),
        fetchAdminAudit(),
      ]);
      setRules(r); setHolidays(h); setUsers(u); setPackages(p); setCompanies(co);
      applyClockResponse(c);
      setOutbox(o);
      setAdminAudit(au);
    } catch (err) {
      setError(err.message || 'Could not load admin data');
    } finally {
      setLoading(false);
    }
  }, [applyClockResponse]);

  useEffect(() => { load(); }, [load]);

  // Redesign, 3 Dec 2026: a sidebar route that lands on a different
  // admin tab re-syncs the tab (the component may be reused across
  // routes, so the prop alone is not enough).
  useEffect(() => { setTab(initialTab); }, [initialTab]);

  // Fix pass 9: the Admin audit tab used to load once on mount and never
  // again — a user/package/rule added in this session only appeared after
  // a full page reload. Refetch the audit list after every admin mutation
  // that writes an audit row, and whenever the audit tab is opened.
  const refreshAudit = useCallback(async () => {
    try { setAdminAudit(await fetchAdminAudit()); } catch { /* keep the last list */ }
  }, []);

  useEffect(() => { if (tab === 'audit') refreshAudit(); }, [tab, refreshAudit]);

  const officers = (level) => users.filter((u) => u.role === `officer_l${level}`);
  const allOfficers = users.filter((u) => u.role.startsWith('officer'));

  const addRule = async (e) => {
    e.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try {
      await api('/api/admin/routing', {
        method: 'POST',
        body: {
          category: ruleForm.category,
          package_id: Number(ruleForm.package_id),
          level1_officer_id: Number(ruleForm.level1_officer_id),
          level2_officer_id: ruleForm.level2_officer_id ? Number(ruleForm.level2_officer_id) : undefined,
          level3_officer_id: ruleForm.level3_officer_id ? Number(ruleForm.level3_officer_id) : undefined,
        },
      });
      setRuleForm({ category: '', package_id: '', level1_officer_id: '', level2_officer_id: '', level3_officer_id: '' });
      setNotice('Routing rule added. It applies only to grievances raised after this change — existing cases keep their original officers.');
      await load();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const addHoliday = async (e) => {
    e.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try {
      // Defect 16: the old code reset the form and then awaited a full
      // load(), which set loading=true and unmounted the whole Admin page
      // behind a "Loading admin…" spinner — the form remounted with an
      // empty date input shown in the browser's invalid styling, and the
      // remount also lost paste/focus state. The POST returns the saved
      // holiday row, so append it locally and reset the form in place:
      // no remount, no invalid styling, and the date field stays usable.
      const created = await api('/api/admin/holidays', { method: 'POST', body: holForm });
      setHolidays((prev) => [...prev, created].sort((a, b) => String(a.day).localeCompare(String(b.day))));
      setHolForm({ day: '', label: '' });
      setNotice('Holiday saved — the SLA calculator skips it from now on.');
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  // Fix pass 10: opening the in-app confirm dialog (see pendingDelete
  // above). The DELETE itself only fires from confirmPendingDelete, after
  // the admin presses Delete in the dialog — never from the table button.
  const deleteHoliday = (id) => {
    const h = holidays.find((x) => x.id === id);
    setPendingDelete({ kind: 'holiday', id, label: h ? `${h.label} (${h.day})` : `holiday ${id}` });
  };

  // Fix pass 6: the Admin screen could only READ users and packages — the
  // assignment says Admin "manages users, packages, the routing table and
  // the holiday list". New users get the demo password rodic123 (same as
  // every seeded account); change it before any real use.
  const addUser = async (e) => {
    e.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try {
      const created = await api('/api/admin/users', {
        method: 'POST',
        body: {
          name: userForm.name.trim(),
          email: userForm.email.trim(),
          role: userForm.role,
          company_id: userForm.company_id ? Number(userForm.company_id) : undefined,
        },
      });
      setUsers((prev) => [...prev, { ...created, company: companies.find((c) => c.id === created.company_id)?.name || null }].sort((a, b) => String(a.name).localeCompare(String(b.name))));
      setUserForm({ name: '', email: '', role: '', company_id: '' });
      setNotice(`User ${created.name} added (demo password rodic123).`);
      await refreshAudit();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const addPackage = async (e) => {
    e.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try {
      const created = await api('/api/admin/packages', { method: 'POST', body: pkgForm });
      setPackages((prev) => [...prev, created].sort((a, b) => String(a.code).localeCompare(String(b.code))));
      setPkgForm({ code: '', name: '' });
      setNotice(`Package ${created.code} added.`);
      await refreshAudit();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  // Fix pass 9: Admin can delete a package the UI could only create.
  // Fix pass 10: the confirm is an in-app dialog now (pendingDelete) —
  // the native confirm() parked the renderer thread under automated/headless
  // browsers and the DELETE never fired (live-verified 1 Dec 2026).
  // The server refuses (400) a package still named by a routing rule or
  // a grievance and says which — that message is shown as the error.
  const deletePackage = (code) => {
    setPendingDelete({ kind: 'package', code });
  };

  // The single place a delete DELETE is issued, after the admin confirms
  // in the in-app dialog. A 400 (package still referenced) surfaces the
  // server's message naming the rule/grievance; the dialog closes so the
  // error is readable, and the row stays — nothing is removed locally
  // until the server confirms the deletion.
  const confirmPendingDelete = async () => {
    const target = pendingDelete;
    if (!target) return;
    setPendingDelete(null);
    setBusy(true); setError(''); setNotice('');
    try {
      if (target.kind === 'package') {
        await deleteAdminPackage(target.code);
        setPackages((prev) => prev.filter((p) => p.code !== target.code));
        setNotice(`Package ${target.code} deleted.`);
        await refreshAudit();
      } else {
        await deleteAdminHoliday(target.id);
        setHolidays((prev) => prev.filter((h) => h.id !== target.id));
        setNotice('Holiday deleted.');
      }
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  // Defect 16 (paste): native date inputs reject pasted text that is not
  // already ISO in some browsers. Accept a pasted date in ISO or Indian
  // DD/MM/YYYY form and normalise it into the input instead of blocking it.
  const onHolidayDatePaste = (e) => {
    const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
    const parsed = parsePastedDate(pasted);
    if (!parsed) return; // let the browser handle anything else normally
    e.preventDefault();
    setHolForm((prev) => ({ ...prev, day: parsed }));
  };

  const saveClock = async (e) => {
    e.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try {
      // The input is IST wall time (labelled IST): parse it as IST, not
      // browser-local time (fix pass 6 — the old code shifted the instant
      // by the browser's UTC offset outside IST).
      const value = clockForm.enabled && clockForm.value ? new Date(`${clockForm.value}:00+05:30`).toISOString() : null;
      const updated = await api('/api/admin/test-clock', {
        method: 'POST',
        body: { enabled: clockForm.enabled, value },
      });
      setClock(updated);
      setNotice(clockForm.enabled
        ? `Test clock set to ${fmtDate(updated.value)} IST. All deadlines and escalations now use this time.`
        : 'Test clock disabled — the server is back on real time.');
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const runSweep = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      const r = await api('/api/admin/sweep', { method: 'POST' });
      // Fix pass 3 (1 Dec 2026): the sweep returns ARRAYS for escalated /
      // autoClosed (see services/escalation.js) and a `checked` count —
      // the old message read them as plain numbers and as fields that
      // never existed (`auto_closed`), so a no-op sweep rendered
      // "escalated, 0 checked" with no number before "escalated".
      // `count()` is tolerant of both shapes so an older backend still
      // renders a number instead of a blank.
      const count = (v) => (Array.isArray(v) ? v.length : (v ?? 0));
      setNotice(`Escalation sweep finished: ${count(r.escalated)} escalated, ${count(r.checked)} checked, ${count(r.autoClosed)} auto-closed, ${count(r.nudged)} nudged.`);
      await load();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  // Gap (c): one bounded retry pass over due email rows (backoff
  // 1m/5m/15m/1h/6h, max 5 attempts, then `failed`). No real email
  // provider is configured in this build, so the pass reports `skipped`
  // and leaves rows pending — the backend says so in its note, shown
  // below. This is a pass, not a per-row retry (the endpoint is
  // POST /api/admin/outbox/retry).
  const retryOutbox = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      const r = await api('/api/admin/outbox/retry', { method: 'POST' });
      setNotice(`Outbox retry pass finished: ${r.processed ?? 0} processed, ${r.sent ?? 0} sent, ${r.failed ?? 0} failed, ${r.skipped ?? 0} skipped.${r.note ? ` ${r.note}` : ''}`);
      setOutbox(await api('/api/admin/outbox'));
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  if (loading) return <Spinner label="Loading admin…" />;

  const allTabs = [
    ['routing', 'Routing rules'],
    ['packages', 'Packages'],
    ['holidays', 'Holidays'],
    ['clock', 'Test clock'],
    ['outbox', 'Outbox'],
    ['users', 'Users'],
    ['audit', 'Admin audit'],
  ];
  // Redesign, 3 Dec 2026: a single-tab sidebar view hides the tab bar.
  const shownTabs = visibleTabs ? allTabs.filter(([key]) => visibleTabs.includes(key)) : allTabs;
  const showTabBar = shownTabs.length > 1;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{title || 'Admin'}</h1>
          <p>{subtitle || 'Routing rules, holidays, the test clock, the notification outbox and the escalation sweep. Changes here affect new grievances only, unless noted.'}</p>
        </div>
        <button className="btn ghost" onClick={runSweep} disabled={busy}>▶ Run escalation sweep now</button>
      </div>

      {error && <div className="err" role="alert">{error}</div>}
      {notice && <div className="ok" role="status">{notice}</div>}

      {/* Fix pass 10: in-app delete confirmation. Rendered above the tabs
          so it is visible whichever tab the delete came from. */}
      {pendingDelete && (
        <div className="modal-backdrop">
          <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="delete-confirm-title">
            <h3 id="delete-confirm-title">
              {pendingDelete.kind === 'package'
                ? `Delete package ${pendingDelete.code}?`
                : `Delete ${pendingDelete.label}?`}
            </h3>
            <p>
              {pendingDelete.kind === 'package'
                ? 'This cannot be undone. The server will refuse if a routing rule or a grievance still uses this package.'
                : 'Future SLA calculations will treat it as a working day.'}
            </p>
            <div className="btn-row">
              <button className="btn danger" type="button" onClick={confirmPendingDelete} disabled={busy}>Delete</button>
              <button className="btn ghost" type="button" onClick={() => setPendingDelete(null)} disabled={busy}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {showTabBar && (
        <div className="tabs" role="tablist">
          {shownTabs.map(([key, label]) => (
            <button key={key} role="tab" className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>{label}</button>
          ))}
        </div>
      )}

      {tab === 'routing' && (
        <div className="card">
          <h2>Routing rules</h2>
          <p className="sub">Category + package → officers per level. The latest rule is used when a grievance is raised; older cases keep their snapshot.</p>
          {/* Fix pass 7: every level must name an officer — the server
              rejects a rule with a missing L2/L3 (400), and the form
              now requires both selects as well. */}
          <p className="sub">All three levels are required: a rule with no L2 or L3 officer would leave an escalated grievance with nobody to assign to.</p>
          {rules.length === 0 ? (
            <EmptyState icon="🗺️" title="No routing rules" text="Add the first rule below." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Category</th><th>Package</th><th>Level 1</th><th>Level 2</th><th>Level 3</th><th>From</th></tr></thead>
                <tbody>
                  {rules.map((r) => (
                    <tr key={r.id}>
                      <td>{CATEGORIES[r.category] || r.category}</td>
                      <td>{r.package_code}</td>
                      <td>{r.l1_name || '—'}</td>
                      <td>{r.l2_name || '—'}</td>
                      <td>{r.l3_name || '—'}</td>
                      <td className="num">{fmtDay(r.effective_from)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h3 style={{ marginTop: 22 }}>Add / change a rule</h3>
          <form onSubmit={addRule}>
            <div className="row">
              <div>
                <label htmlFor="r-cat">Category</label>
                <select id="r-cat" value={ruleForm.category} onChange={(e) => setRuleForm({ ...ruleForm, category: e.target.value })} required>
                  <option value="">Select…</option>
                  {Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="r-pkg">Package</label>
                <select id="r-pkg" value={ruleForm.package_id} onChange={(e) => setRuleForm({ ...ruleForm, package_id: e.target.value })} required>
                  <option value="">Select…</option>
                  {packages.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}
                </select>
              </div>
            </div>
            <div className="row">
              <div>
                <label htmlFor="r-l1">Level 1 officer</label>
                <select id="r-l1" value={ruleForm.level1_officer_id} onChange={(e) => setRuleForm({ ...ruleForm, level1_officer_id: e.target.value })} required>
                  <option value="">Select…</option>
                  {officers(1).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="r-l2">Level 2 officer</label>
                <select id="r-l2" value={ruleForm.level2_officer_id} onChange={(e) => setRuleForm({ ...ruleForm, level2_officer_id: e.target.value })} required>
                  <option value="">Select…</option>
                  {officers(2).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="r-l3">Level 3 officer</label>
                <select id="r-l3" value={ruleForm.level3_officer_id} onChange={(e) => setRuleForm({ ...ruleForm, level3_officer_id: e.target.value })} required>
                  <option value="">Select…</option>
                  {officers(3).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
            </div>
            <div className="btn-row">
              <button className="btn" type="submit" disabled={busy}>Save routing rule</button>
            </div>
          </form>
        </div>
      )}

      {tab === 'holidays' && (
        <div className="card">
          <h2>Holidays</h2>
          <p className="sub">Days the SLA clock skips, in addition to Sundays and 2nd / 4th Saturdays.</p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Label</th><th>Action</th></tr></thead>
              <tbody>
                {holidays.map((h) => (
                  <tr key={h.id}>
                    <td className="num">{fmtDay(h.day)}</td>
                    <td>{h.label}</td>
                    <td><button className="btn ghost small" type="button" onClick={() => deleteHoliday(h.id)} disabled={busy}>Delete</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3 style={{ marginTop: 22 }}>Add a holiday</h3>
          <form onSubmit={addHoliday}>
            <div className="row">
              <div>
                <label htmlFor="h-day">Date</label>
                <input id="h-day" type="date" value={holForm.day} onChange={(e) => setHolForm({ ...holForm, day: e.target.value })} onPaste={onHolidayDatePaste} placeholder="YYYY-MM-DD" required />
                <p className="muted" style={{ margin: '4px 0 0' }}>Tip: you can also paste a date (YYYY-MM-DD or DD/MM/YYYY).</p>
              </div>
              <div>
                <label htmlFor="h-label">Label</label>
                <input id="h-label" value={holForm.label} onChange={(e) => setHolForm({ ...holForm, label: e.target.value })} placeholder="e.g. Diwali" required />
              </div>
            </div>
            <div className="btn-row">
              <button className="btn" type="submit" disabled={busy}>Add holiday</button>
            </div>
          </form>
        </div>
      )}

      {tab === 'clock' && (
        <div className="card">
          <h2>Test clock (development only)</h2>
          <p className="sub">
            Move the server clock forward to verify SLA expiry and escalation without waiting days.
            Every deadline and every sweep uses this time while it is enabled.
            On the live (production) deployment the test clock is disabled — run the panel scenario
            on the local / Docker deployment instead.
          </p>
          {/* Defect 17, fixed 1 Dec 2026: the current server time and the
              effective time in use are now always shown. Both come from
              the test-clock endpoint's JSON body (server_now /
              effective_now) — the old Date-header source is unreadable
              cross-origin, which is why this screen used to stay on
              "loading…" on the live deployment. In production the test
              clock is ignored by design (clock.js honours it only outside
              production), so the effective time is always real time. */}
          <dl className="kv" style={{ margin: '0 0 12px' }}>
            <dt>Current server time</dt>
            <dd><strong>{serverTime ? fmtDate(serverTime) : '—'}</strong>{' '}IST{!serverTime ? ' (loading…)' : ''}</dd>
            <dt>Effective time in use</dt>
            <dd>
              {clock?.enabled && clock?.value
                ? <><strong>{fmtDate(clock.value)}</strong>{' '}IST — test clock is ON</>
                : <>{effectiveNow ? fmtDate(effectiveNow) : serverTime ? fmtDate(serverTime) : '—'}{' '}IST — test clock is OFF, server uses real time</>}
            </dd>
            <dt>Test clock status</dt>
            <dd>{clock?.enabled ? `Enabled — set to ${fmtDate(clock.value)} IST.` : 'Off — the server uses real time.'}</dd>
          </dl>
          <div className="btn-row" style={{ marginTop: 0, marginBottom: 12 }}>
            <button className="btn ghost small" type="button" onClick={refreshServerTime} disabled={busy}>↻ Refresh server time</button>
          </div>
          <form onSubmit={saveClock}>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 500, color: 'var(--text)' }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={clockForm.enabled}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  // Prefill with the current server time so the field is
                  // never left empty when the test clock is switched on.
                  setClockForm((prev) => ({
                    enabled,
                    value: enabled && !prev.value ? toDateTimeLocalIST(serverTime || new Date()) : prev.value,
                  }));
                }} />
              Enable test clock
            </label>
            <label htmlFor="clock-val">Test server time (IST)</label>
            <input id="clock-val" type="datetime-local" value={clockForm.value}
              disabled={!clockForm.enabled}
              onChange={(e) => setClockForm({ ...clockForm, value: e.target.value })} />
            {!clockForm.enabled && <p className="muted" style={{ margin: '4px 0 0' }}>Tick “Enable test clock” to set a test time — the field stays disabled until then, by design.</p>}
            <div className="btn-row">
              <button className="btn" type="submit" disabled={busy}>Save test clock</button>
              <button className="btn ghost" type="button" disabled={busy} onClick={() => runSweep()}>Run sweep with this time</button>
            </div>
          </form>
          <p className="muted" style={{ marginTop: 12 }}>
            Tip: set the clock just past a grievance’s resolve deadline, run the sweep, and watch it
            escalate a level — then check the audit trail and notifications.
          </p>
        </div>
      )}

      {tab === 'outbox' && (
        <div className="card">
          <h2>Notification outbox</h2>
          <p className="sub">
            Email notifications waiting to be sent, with their delivery status and retry count.
            {outbox?.note ? ` ${outbox.note}` : ''}
          </p>
          {outbox?.counts && (
            <p className="sub">
              {Object.entries(outbox.counts).map(([s, n]) => `${n} ${s}`).join(' · ') || 'No email rows yet.'}
            </p>
          )}
          <div className="btn-row" style={{ marginTop: 0, marginBottom: 12 }}>
            <button className="btn ghost small" type="button" onClick={retryOutbox} disabled={busy}>↻ Run retry pass</button>
          </div>
          {!outbox || outbox.rows.length === 0 ? (
            <EmptyState icon="📬" title="Outbox is empty" text="No email notifications have been queued yet." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Created</th><th>To</th><th>Kind</th><th>Title</th><th>Status</th><th>Attempts</th></tr></thead>
                <tbody>
                  {outbox.rows.map((n) => (
                    <tr key={n.id}>
                      <td className="num">{fmtDate(n.created_at)}</td>
                      <td>{n.user_name || n.user_email || '—'}</td>
                      <td>{n.kind}</td>
                      <td>{n.title}</td>
                      <td>{n.status}</td>
                      <td className="num">{n.attempts ?? 0}{n.attempts >= 5 ? ' (max)' : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'users' && (
        <div className="card">
          <h2>Users</h2>
          <p className="sub">Seed accounts for the demo. Password for every demo account is <code>rodic123</code> — change it before any real use.</p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Company</th></tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>{u.name}</td>
                    <td>{u.email}</td>
                    <td>{roleLabel(u.role)}</td>
                    <td>{u.company || 'Rodic Consultants'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3 style={{ marginTop: 22 }}>Add a user</h3>
          <form onSubmit={addUser}>
            <div className="row">
              <div>
                <label htmlFor="u-name">Name</label>
                <input id="u-name" value={userForm.name} onChange={(e) => setUserForm({ ...userForm, name: e.target.value })} placeholder="e.g. Priya Sharma" required />
              </div>
              <div>
                <label htmlFor="u-email">Email</label>
                <input id="u-email" type="email" value={userForm.email} onChange={(e) => setUserForm({ ...userForm, email: e.target.value })} placeholder="name@example.com" required />
              </div>
            </div>
            <div className="row">
              <div>
                <label htmlFor="u-role">Role</label>
                <select id="u-role" value={userForm.role} onChange={(e) => setUserForm({ ...userForm, role: e.target.value })} required>
                  <option value="">Select a role…</option>
                  <option value="contractor">Contractor</option>
                  <option value="officer_l1">Officer · Level 1</option>
                  <option value="officer_l2">Officer · Level 2</option>
                  <option value="officer_l3">Officer · Level 3</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
              <div>
                <label htmlFor="u-company">Company {userForm.role === 'contractor' ? '(required for contractors)' : '(optional)'}</label>
                <select id="u-company" value={userForm.company_id} onChange={(e) => setUserForm({ ...userForm, company_id: e.target.value })} required={userForm.role === 'contractor'}>
                  <option value="">Select a company…</option>
                  {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            </div>
            <div className="btn-row">
              <button className="btn" type="submit" disabled={busy}>Add user</button>
            </div>
            <p className="muted" style={{ marginTop: 8 }}>New users get the demo password <code>rodic123</code>.</p>
          </form>
        </div>
      )}

      {/* Redesign, 3 Dec 2026: packages have their own tab now (the
          sidebar links "Packages & Routing" here) instead of living at
          the bottom of the Users tab. Same handlers, same table. */}
      {tab === 'packages' && (
        <div className="card">
          <h2>Packages</h2>
          <p className="sub">Work packages that grievances are raised against. Routing rules and grievances name a package by its code.</p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Code</th><th>Name</th><th>Action</th></tr></thead>
              <tbody>
                {packages.map((p) => (
                  <tr key={p.id}><td>{p.code}</td><td>{p.name}</td><td><button className="btn ghost small" type="button" onClick={() => deletePackage(p.code)} disabled={busy}>Delete</button></td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3 style={{ marginTop: 22 }}>Add a package</h3>
          <form onSubmit={addPackage}>
            <div className="row">
              <div>
                <label htmlFor="p-code">Code</label>
                <input id="p-code" value={pkgForm.code} onChange={(e) => setPkgForm({ ...pkgForm, code: e.target.value })} placeholder="e.g. PKG-4" required />
              </div>
              <div>
                <label htmlFor="p-name">Name</label>
                <input id="p-name" value={pkgForm.name} onChange={(e) => setPkgForm({ ...pkgForm, name: e.target.value })} placeholder="e.g. Package 4 — Eastern bypass" required />
              </div>
            </div>
            <div className="btn-row">
              <button className="btn" type="submit" disabled={busy}>Add package</button>
            </div>
          </form>
        </div>
      )}

      {tab === 'audit' && (
        <div className="card">
          <h2>Admin audit trail</h2>
          <p className="sub">
            Every admin config change — users, packages and routing rules — who made it and when.
            Grievance audit rows live on each grievance’s detail page; this tab is for config only.
            {/* Fix pass 9: the list refetches whenever this tab is opened
                and after every admin change, so new rows appear without a
                page reload. The button below refetches on demand. */}
          </p>
          <div className="btn-row" style={{ marginTop: 0, marginBottom: 12 }}>
            <button className="btn ghost small" type="button" onClick={refreshAudit} disabled={busy}>↻ Refresh audit trail</button>
          </div>
          {adminAudit.length === 0 ? (
            <EmptyState icon="📜" title="No admin changes yet" text="User, package and routing-rule changes will appear here." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>When</th><th>Action</th><th>Details</th><th>By</th></tr></thead>
                <tbody>
                  {adminAudit.map((a) => (
                    <tr key={a.id}>
                      <td className="num">{fmtDate(a.created_at)}</td>
                      <td>{String(a.action || '').replace(/_/g, ' ')}</td>
                      <td>{a.new_value || a.field || '—'}</td>
                      <td>{a.actor_name || 'System'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}
