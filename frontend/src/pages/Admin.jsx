import { useEffect, useState, useCallback, useRef } from 'react';
import { Sun, Moon, Map, Mail, ScrollText, Eye, EyeOff, KeyRound, ShieldCheck, UserRound, Building2, Info, CalendarDays } from 'lucide-react';
import { api, fetchAdminAudit, deleteAdminPackage, deleteAdminHoliday, getLastServerTime, fmtDate, fmtDay, fmtValue, CATEGORIES, roleLabel } from '../api.js';
import { demoEnabled } from '../demo.js';
import { readStoredTheme, writeStoredTheme } from '../theme.js';
import { Spinner, EmptyState, RoutingMatrix, WorkingDayCalendar, ActivityTimeline, workingDayStrip, useModalFocus } from '../components.jsx';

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

/**
 * Generate a password that satisfies the server policy (POST
 * /api/admin/users, backend change Dec 2026): at least 12 characters,
 * at least one letter and one digit, never the demo password.
 * 16 unambiguous characters from crypto randomness; the first two slots
 * are forced to one letter + one digit so the policy always holds.
 * Nothing is prefilled or hardcoded — the admin can regenerate or type
 * their own, and the value is only ever sent to the server in the POST.
 */
function generatePassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ';
  const digits = '23456789';
  const all = letters + digits;
  const buf = new Uint32Array(16);
  crypto.getRandomValues(buf);
  const chars = Array.from(buf, (n) => all[n % all.length]);
  chars[0] = letters[buf[0] % letters.length];
  chars[1] = digits[buf[1] % digits.length];
  return chars.join('');
}

/** Mirror of the server password policy, for a fast client-side check
 * before the round trip. The server's own 400 message is still surfaced
 * verbatim when it rejects (see addUser's catch). */
function passwordPolicyError(pw) {
  if (!pw || pw.length < 12) return 'Password must be at least 12 characters long.';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return 'Password must contain at least one letter and one digit.';
  if (pw === 'rodic123') return 'Password cannot be the demo password.';
  return '';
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
export default function Admin({ initialTab = 'routing', title, subtitle, visibleTabs, theme, onThemeChange }) {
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
  // Variant D (officer leave, backend commit c53a987): leave rows with
  // a named alternate officer. Configuration only — variant D is
  // INACTIVE by default, so rows do not change routing until activated.
  const [leaveRows, setLeaveRows] = useState([]);
  const [leaveForm, setLeaveForm] = useState({ officer_id: '', alternate_id: '', from_date: '', to_date: '' });

  const [ruleForm, setRuleForm] = useState({ category: '', package_id: '', level1_officer_id: '', level2_officer_id: '', level3_officer_id: '' });
  const [holForm, setHolForm] = useState({ day: '', label: '' });
  const [userForm, setUserForm] = useState({ name: '', email: '', role: '', company_id: '', password: '' });
  const [showPw, setShowPw] = useState(false);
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
  // 100/100 polish: the delete-confirm dialog manages focus (hook in
  // components.jsx) — focus moves into the dialog on open, Tab stays
  // inside it, Escape cancels, and focus returns to the Delete button
  // that opened it.
  const deleteDialogRef = useModalFocus(!!pendingDelete, () => setPendingDelete(null));
  // Defect 17, fixed 1 Dec 2026: the server's current time used to come
  // from the HTTP Date header of the last API response (api.js captures
  // it) — but browsers cannot read that header cross-origin, so the
  // Test clock tab stayed on "loading…" forever on the live deployment.
  // The test-clock endpoint now returns server_now / effective_now in
  // its JSON body; the header is only a fallback for an older backend.
  const [serverTime, setServerTime] = useState(null);
  const [effectiveNow, setEffectiveNow] = useState(null);
  // Settings tab: App owns the theme — its state drives the topbar
  // icon and the footer switch. When App passes its theme + setter,
  // the Settings buttons call straight into App, so the two can never
  // disagree. The pre-100/100 bug was that this tab wrote localStorage
  // and <html data-theme> directly while App's state stayed stale, so
  // the topbar icon showed the old theme until reload. Without the
  // props (standalone use / tests) it falls back to local state.
  const [localThemePref, setLocalThemePref] = useState(() => readStoredTheme());
  const themePref = theme ?? localThemePref;
  const applyThemePref = (t) => {
    if (onThemeChange) { onThemeChange(t); return; }
    setLocalThemePref(t);
    writeStoredTheme(t);
    document.documentElement.setAttribute('data-theme', t);
  };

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

  // 100/100 polish: the old load() fired all 9 admin endpoints in one
  // Promise.all behind a single spinner — one failure blanked the whole
  // page with a bare error and no way back. Each endpoint now loads
  // independently (Promise.allSettled): sections that succeed render,
  // the ones that fail are named in the error banner, and the banner
  // carries a Retry button. The full-page spinner shows only on the
  // very first load; a reload (e.g. after adding a rule) keeps the
  // current data on screen instead of unmounting the page.
  const loadedOnce = useRef(false);
  const load = useCallback(async () => {
    if (!loadedOnce.current) setLoading(true);
    setError('');
    const jobs = [
      { label: 'routing rules', run: () => api('/api/admin/routing'), apply: setRules },
      { label: 'holidays', run: () => api('/api/admin/holidays'), apply: setHolidays },
      { label: 'users', run: () => api('/api/admin/users'), apply: setUsers },
      { label: 'packages', run: () => api('/api/packages'), apply: setPackages },
      { label: 'test clock', run: () => api('/api/admin/test-clock'), apply: applyClockResponse },
      { label: 'outbox', run: () => api('/api/admin/outbox'), apply: setOutbox },
      { label: 'companies', run: () => api('/api/admin/companies'), apply: setCompanies },
      { label: 'admin audit', run: () => fetchAdminAudit(), apply: setAdminAudit },
      { label: 'leave', run: () => api('/api/admin/leave'), apply: setLeaveRows },
    ];
    const results = await Promise.allSettled(jobs.map((j) => j.run()));
    const failed = [];
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') jobs[i].apply(r.value);
      else failed.push(jobs[i].label);
    });
    if (failed.length > 0) {
      setError(`Could not load: ${failed.join(', ')}. The sections that loaded are shown below — retry to load the missing ones.`);
    }
    loadedOnce.current = true;
    setLoading(false);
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

  // Variant D (officer leave): record leave with a named alternate.
  // Client-side checks mirror the server 400s (alternate ≠ officer,
  // same role, from ≤ to); the server's own message is still surfaced
  // verbatim when it rejects (overlap, missing officer, role mismatch).
  const addLeave = async (e) => {
    e.preventDefault();
    setError(''); setNotice('');
    const officer = allOfficers.find((u) => String(u.id) === String(leaveForm.officer_id));
    const alternate = allOfficers.find((u) => String(u.id) === String(leaveForm.alternate_id));
    if (!officer || !alternate) { setError('Choose an officer and an alternate officer.'); return; }
    if (officer.id === alternate.id) { setError('alternate_id must be a different officer than officer_id'); return; }
    if (officer.role !== alternate.role) {
      setError(`role mismatch: ${officer.name} is ${officer.role} but the alternate ${alternate.name} is ${alternate.role} — the alternate must hold the same officer role`);
      return;
    }
    if (leaveForm.from_date && leaveForm.to_date && leaveForm.from_date > leaveForm.to_date) {
      setError('from_date must be on or before to_date');
      return;
    }
    setBusy(true);
    try {
      const created = await api('/api/admin/leave', {
        method: 'POST',
        body: {
          officer_id: Number(leaveForm.officer_id),
          alternate_id: Number(leaveForm.alternate_id),
          from_date: leaveForm.from_date,
          to_date: leaveForm.to_date,
        },
      });
      setLeaveRows((prev) => [...prev, created].sort((a, b) => String(a.from_date).localeCompare(String(b.from_date))));
      setLeaveForm({ officer_id: '', alternate_id: '', from_date: '', to_date: '' });
      setNotice(`Leave recorded: ${created.officer_name} on leave ${fmtDay(created.from_date)} to ${fmtDay(created.to_date)}, alternate ${created.alternate_name}. Variant D is inactive by default — this only records the configuration.`);
      await refreshAudit();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const deleteLeave = (id) => {
    const l = leaveRows.find((x) => x.id === id);
    setPendingDelete({
      kind: 'leave', id,
      label: l ? `${l.officer_name} on leave ${String(l.from_date).slice(0, 10)} to ${String(l.to_date).slice(0, 10)}` : `leave ${id}`,
    });
  };

  // Fix pass 6: the Admin screen could only READ users and packages — the
  // assignment says Admin "manages users, packages, the routing table and
  // the holiday list". Backend change Dec 2026: POST /api/admin/users now
  // REQUIRES a password and enforces a policy (≥12 chars, ≥1 letter and
  // ≥1 digit, not the demo password); the old silent demo-password
  // default is gone. The form collects it (see the password row below);
  // a client-side check mirrors the policy for a fast error, and any
  // server 400 surfaces the API's own message via setError.
  const addUser = async (e) => {
    e.preventDefault();
    setError(''); setNotice('');
    const pwError = passwordPolicyError(userForm.password);
    if (pwError) { setError(pwError); return; }
    setBusy(true);
    try {
      const created = await api('/api/admin/users', {
        method: 'POST',
        body: {
          name: userForm.name.trim(),
          email: userForm.email.trim(),
          role: userForm.role,
          company_id: userForm.company_id ? Number(userForm.company_id) : undefined,
          password: userForm.password,
        },
      });
      setUsers((prev) => [...prev, { ...created, company: companies.find((c) => c.id === created.company_id)?.name || null }].sort((a, b) => String(a.name).localeCompare(String(b.name))));
      setUserForm({ name: '', email: '', role: '', company_id: '', password: '' });
      setShowPw(false);
      // The password is deliberately NOT echoed here — share it with the
      // new user through a secure channel; it is not shown again.
      setNotice(`User ${created.name} added. Share their password with them securely — it is not shown again.`);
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
      } else if (target.kind === 'leave') {
        await api(`/api/admin/leave/${target.id}`, { method: 'DELETE' });
        setLeaveRows((prev) => prev.filter((l) => l.id !== target.id));
        setNotice('Leave record deleted.');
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
    ['leave', 'Leave'],
    ['clock', 'Test clock'],
    ['outbox', 'Outbox'],
    ['users', 'Users'],
    ['audit', 'Admin audit'],
    ['settings', 'Settings'],
  ];
  // Redesign, 3 Dec 2026: a single-tab sidebar view hides the tab bar.
  const shownTabs = visibleTabs ? allTabs.filter(([key]) => visibleTabs.includes(key)) : allTabs;
  const showTabBar = shownTabs.length > 1;

  // Test-clock deadline progression: the next working days from the
  // effective time, on the SLA calendar — deadlines and escalations
  // advance along these days while the test clock is on.
  const clockFrom = effectiveNow || serverTime;
  const clockDays = clockFrom
    ? workingDayStrip(clockFrom, new Date(new Date(clockFrom).getTime() + 14 * 86400000))
    : [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{title || 'Admin'}</h1>
          <p>{subtitle || 'Routing rules, holidays, the test clock, the notification outbox and the escalation sweep. Changes here affect new grievances only, unless noted.'}</p>
        </div>
        <button className="btn ghost" onClick={runSweep} disabled={busy}>▶ Run escalation sweep now</button>
      </div>

      {error && (
        <div className="err" role="alert">
          {error}{' '}
          <button className="btn ghost small" type="button" onClick={load} disabled={loading}>Retry</button>
        </div>
      )}
      {notice && <div className="ok" role="status">{notice}</div>}

      {/* Fix pass 10: in-app delete confirmation. Rendered above the tabs
          so it is visible whichever tab the delete came from. */}
      {pendingDelete && (
        <div className="modal-backdrop">
          <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="delete-confirm-title" ref={deleteDialogRef} tabIndex={-1}>
            <h3 id="delete-confirm-title">
              {pendingDelete.kind === 'package'
                ? `Delete package ${pendingDelete.code}?`
                : pendingDelete.kind === 'leave'
                  ? `Delete leave record?`
                  : `Delete ${pendingDelete.label}?`}
            </h3>
            <p>
              {pendingDelete.kind === 'package'
                ? 'This cannot be undone. The server will refuse if a routing rule or a grievance still uses this package.'
                : pendingDelete.kind === 'leave'
                  ? `This removes the leave record for ${pendingDelete.label}. The alternate officer will no longer be recorded for those dates.`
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
            <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>{label}</button>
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
            <EmptyState icon={<Map size={34} />} title="No routing rules" text="Add the first rule below." />
          ) : (
            <RoutingMatrix rules={rules} packages={packages} />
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
          <WorkingDayCalendar holidays={holidays} />
          <h3 style={{ marginTop: 22 }}>Holiday list</h3>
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

      {tab === 'leave' && (
        <div className="card">
          <h2>Officer leave — variant D</h2>
          <p className="sub">Leave rows name the alternate officer who covers while an officer is away. The alternate must hold the same officer role, and cannot be the officer themselves.</p>
          <div className="route-note" style={{ marginBottom: 14 }}>
            <Info size={15} aria-hidden="true" />
            <span><strong>Variant D is INACTIVE by default.</strong> This tab manages configuration only — leave rows do not change routing or escalation until the variant is activated. Existing grievances are unaffected.</span>
          </div>
          {leaveRows.length === 0 ? (
            <EmptyState icon={<CalendarDays size={34} />} title="No leave recorded" text="Record the first leave below." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Officer</th><th>Alternate officer</th><th>From</th><th>To</th><th>Action</th></tr></thead>
                <tbody>
                  {leaveRows.map((l) => (
                    <tr key={l.id}>
                      <td>{l.officer_name}</td>
                      <td>{l.alternate_name}</td>
                      <td className="num">{fmtDay(l.from_date)}</td>
                      <td className="num">{fmtDay(l.to_date)}</td>
                      <td><button className="btn ghost small" type="button" onClick={() => deleteLeave(l.id)} disabled={busy}>Delete</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h3 style={{ marginTop: 22 }}>Record leave</h3>
          <form onSubmit={addLeave}>
            <div className="row">
              <div>
                <label htmlFor="lv-officer">Officer on leave</label>
                <select
                  id="lv-officer"
                  value={leaveForm.officer_id}
                  onChange={(e) => setLeaveForm({ ...leaveForm, officer_id: e.target.value, alternate_id: '' })}
                  required
                >
                  <option value="">Select…</option>
                  {allOfficers.map((u) => <option key={u.id} value={u.id}>{u.name} — {roleLabel(u.role)}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="lv-alt">Alternate officer (same role)</label>
                <select
                  id="lv-alt"
                  value={leaveForm.alternate_id}
                  onChange={(e) => setLeaveForm({ ...leaveForm, alternate_id: e.target.value })}
                  required
                  disabled={!leaveForm.officer_id}
                >
                  <option value="">{leaveForm.officer_id ? 'Select…' : 'Choose the officer first…'}</option>
                  {allOfficers
                    .filter((u) => {
                      const officer = allOfficers.find((o) => String(o.id) === String(leaveForm.officer_id));
                      return officer && u.role === officer.role && String(u.id) !== String(leaveForm.officer_id);
                    })
                    .map((u) => <option key={u.id} value={u.id}>{u.name} — {roleLabel(u.role)}</option>)}
                </select>
                <p className="muted" style={{ margin: '4px 0 0' }}>Only officers holding the same role are offered — the server enforces this too.</p>
              </div>
            </div>
            <div className="row">
              <div>
                <label htmlFor="lv-from">From</label>
                <input id="lv-from" type="date" value={leaveForm.from_date} onChange={(e) => setLeaveForm({ ...leaveForm, from_date: e.target.value })} required />
              </div>
              <div>
                <label htmlFor="lv-to">To</label>
                <input id="lv-to" type="date" value={leaveForm.to_date} onChange={(e) => setLeaveForm({ ...leaveForm, to_date: e.target.value })} required />
              </div>
            </div>
            <div className="btn-row">
              <button className="btn" type="submit" disabled={busy}>Record leave</button>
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
          {clockDays.length > 0 && (
            <div className="clock-strip" style={{ marginBottom: 14 }}>
              <div className="clock-row">
                <span className="clock-lbl">Deadline progression</span>
                <span className="wd-cal">
                  {clockDays.slice(0, 10).map((d, i) => (
                    <span key={d.date.toISOString()} className={`wd-day ${i === 0 ? 'today' : 'future'}`} title={fmtDay(d.date)}>{d.day}</span>
                  ))}
                  {clockDays.length > 10 && <span className="wd-more">+{clockDays.length - 10} more</span>}
                </span>
              </div>
              <p className="muted" style={{ margin: 0 }}>Next working days from the effective time above — Sundays, 2nd &amp; 4th Saturdays and holidays are skipped. Set the clock past a deadline, run the sweep, and watch the case escalate.</p>
            </div>
          )}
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
            <EmptyState icon={<Mail size={34} />} title="Outbox is empty" text="No email notifications have been queued yet." />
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
          {/* C-1: the demo-password note renders only in dev / localhost —
              a production build never prints the demo credential. */}
          {demoEnabled() && <p className="sub">Seed accounts for the demo. Password for every demo account is <code>rodic123</code> — change it before any real use.</p>}
          <div className="table-wrap">
            <table>
              <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Company</th></tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>{u.name}</td>
                    <td>{u.email}</td>
                    <td>
                      <span className={`role-chip ${u.role === 'admin' ? 'admin' : u.role === 'contractor' ? 'contractor' : 'officer'}`}>
                        {u.role === 'admin' ? <ShieldCheck aria-hidden="true" /> : u.role === 'contractor' ? <Building2 aria-hidden="true" /> : <UserRound aria-hidden="true" />}
                        {roleLabel(u.role)}
                      </span>
                      <span className="perm-list">
                        {(u.role === 'admin'
                          ? ['Users', 'Packages', 'Routing', 'Holidays', 'Leave', 'Clock', 'Audit']
                          : u.role === 'contractor'
                            ? ['Raise grievance', 'Track own cases']
                            : ['Grievances', 'Escalations', 'Reports']
                        ).map((p) => <span key={p} className="chip">{p}</span>)}
                      </span>
                    </td>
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
            <div className="row">
              <div>
                <label htmlFor="u-password">Password</label>
                <div className="pw-field">
                  <input
                    id="u-password"
                    type={showPw ? 'text' : 'password'}
                    value={userForm.password}
                    onChange={(e) => setUserForm({ ...userForm, password: e.target.value })}
                    placeholder="At least 12 characters, letter + digit"
                    autoComplete="new-password"
                    minLength={12}
                    required
                  />
                  <button
                    className="icon-btn"
                    type="button"
                    onClick={() => setShowPw((v) => !v)}
                    aria-label={showPw ? 'Hide password' : 'Show password'}
                    title={showPw ? 'Hide password' : 'Show password'}
                  >
                    {showPw ? <EyeOff /> : <Eye />}
                  </button>
                  <button
                    className="btn ghost small"
                    type="button"
                    onClick={() => { setUserForm((prev) => ({ ...prev, password: generatePassword() })); setShowPw(true); }}
                    title="Generate a password that meets the policy"
                  >
                    <KeyRound size={15} /> Generate
                  </button>
                </div>
              </div>
            </div>
            <div className="btn-row">
              <button className="btn" type="submit" disabled={busy}>Add user</button>
            </div>
            <p className="muted" style={{ marginTop: 8 }}>Password must be at least 12 characters with at least one letter and one digit, and cannot be the demo password. Share it with the new user securely — it is not shown again after adding.</p>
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
            <EmptyState icon={<ScrollText size={34} />} title="No admin changes yet" text="User, package and routing-rule changes will appear here." />
          ) : (
            <ActivityTimeline items={adminAudit.map((a) => ({
              id: a.id,
              icon: <ScrollText size={15} />,
              tone: 'orange',
              title: (
                <>
                  <strong>{String(a.action || '').replace(/_/g, ' ')}</strong>
                  {a.new_value ? <> — {fmtValue(a.new_value)}</> : a.field ? <> — {a.field}</> : null}
                </>
              ),
              time: `${a.actor_name || 'System'} · ${fmtDate(a.created_at)}`,
            }))} />
          )}
        </div>
      )}

      {tab === 'settings' && (
        <div className="card">
          <h2>Settings</h2>
          <p className="sub">Portal preferences and build information.</p>
          <h3>Appearance</h3>
          <p className="sub">The theme applies to every page immediately and is remembered on this device (same setting as the toggle in the top navigation).</p>
          <div className="btn-row" style={{ marginTop: 0 }} role="group" aria-label="Theme preference">
            <button type="button" className={themePref === 'light' ? 'btn' : 'btn ghost'} onClick={() => applyThemePref('light')}>
              <Sun size={15} aria-hidden="true" /> Light
            </button>
            <button type="button" className={themePref === 'dark' ? 'btn' : 'btn ghost'} onClick={() => applyThemePref('dark')}>
              <Moon size={15} aria-hidden="true" /> Dark
            </button>
          </div>
          <p className="muted" style={{ marginTop: 10 }}>Current theme: <strong>{themePref === 'dark' ? 'Dark' : 'Light'}</strong> — stored in this browser, kept after refresh.</p>
          <h3 style={{ marginTop: 22 }}>About this build</h3>
          <dl className="kv">
            <dt>Version</dt><dd>1.0.0 — Case Study, Assignment 2</dd>
            <dt>Stack</dt><dd>React + Node.js/Express + PostgreSQL</dd>
            <dt>Server time</dt><dd>{serverTime ? fmtDate(serverTime) : '—'} IST</dd>
            <dt>Effective time</dt><dd>{effectiveNow ? fmtDate(effectiveNow) : serverTime ? fmtDate(serverTime) : '—'} IST{clock?.enabled ? ' — test clock is ON' : ''}</dd>
            <dt>Data</dt><dd>Demo build — sample seed data for the case-study evaluation.</dd>
          </dl>
          <div className="btn-row">
            <button className="btn ghost small" type="button" onClick={refreshServerTime} disabled={busy}>↻ Refresh server time</button>
          </div>
        </div>
      )}
    </>
  );
}
