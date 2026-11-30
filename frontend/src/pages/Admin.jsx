import { useEffect, useState, useCallback } from 'react';
import { api, fmtDate, fmtDay, CATEGORIES, roleLabel } from '../api.js';
import { Spinner, EmptyState } from '../components.jsx';

export default function Admin() {
  const [tab, setTab] = useState('routing');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [rules, setRules] = useState([]);
  const [holidays, setHolidays] = useState([]);
  const [users, setUsers] = useState([]);
  const [packages, setPackages] = useState([]);
  const [clock, setClock] = useState(null);

  const [ruleForm, setRuleForm] = useState({ category: '', package_id: '', level1_officer_id: '', level2_officer_id: '', level3_officer_id: '' });
  const [holForm, setHolForm] = useState({ day: '', label: '' });
  const [clockForm, setClockForm] = useState({ enabled: false, value: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [r, h, u, p, c] = await Promise.all([
        api('/api/admin/routing'),
        api('/api/admin/holidays'),
        api('/api/admin/users'),
        api('/api/packages'),
        api('/api/admin/test-clock'),
      ]);
      setRules(r); setHolidays(h); setUsers(u); setPackages(p); setClock(c);
      setClockForm({ enabled: !!c.enabled, value: c.value ? c.value.slice(0, 16) : '' });
    } catch (err) {
      setError(err.message || 'Could not load admin data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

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
      await api('/api/admin/holidays', { method: 'POST', body: holForm });
      setHolForm({ day: '', label: '' });
      setNotice('Holiday saved — the SLA calculator skips it from now on.');
      await load();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const deleteHoliday = async (id) => {
    if (!window.confirm('Delete this holiday? Future SLA calculations will treat it as a working day.')) return;
    setBusy(true);
    try {
      await api(`/api/admin/holidays/${id}`, { method: 'DELETE' });
      setNotice('Holiday deleted.');
      await load();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const saveClock = async (e) => {
    e.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try {
      const value = clockForm.enabled && clockForm.value ? new Date(clockForm.value).toISOString() : null;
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
      setNotice(`Escalation sweep finished: ${r.escalated ?? 0} escalated, ${r.checked ?? 0} checked, ${r.auto_closed ?? 0} auto-closed.`);
      await load();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  if (loading) return <Spinner label="Loading admin…" />;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Admin</h1>
          <p>Routing rules, holidays, the test clock and the escalation sweep. Changes here affect new grievances only, unless noted.</p>
        </div>
        <button className="btn ghost" onClick={runSweep} disabled={busy}>▶ Run escalation sweep now</button>
      </div>

      {error && <div className="err" role="alert">{error}</div>}
      {notice && <div className="ok" role="status">{notice}</div>}

      <div className="tabs" role="tablist">
        {[
          ['routing', 'Routing rules'],
          ['holidays', 'Holidays'],
          ['clock', 'Test clock'],
          ['users', 'Users'],
        ].map(([key, label]) => (
          <button key={key} role="tab" className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>

      {tab === 'routing' && (
        <div className="card">
          <h2>Routing rules</h2>
          <p className="sub">Category + package → officers per level. The latest rule is used when a grievance is raised; older cases keep their snapshot.</p>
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
                <select id="r-l2" value={ruleForm.level2_officer_id} onChange={(e) => setRuleForm({ ...ruleForm, level2_officer_id: e.target.value })}>
                  <option value="">Select…</option>
                  {officers(2).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="r-l3">Level 3 officer</label>
                <select id="r-l3" value={ruleForm.level3_officer_id} onChange={(e) => setRuleForm({ ...ruleForm, level3_officer_id: e.target.value })}>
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
              <thead><tr><th>Date</th><th>Label</th><th></th></tr></thead>
              <tbody>
                {holidays.map((h) => (
                  <tr key={h.id}>
                    <td className="num">{fmtDay(h.day)}</td>
                    <td>{h.label}</td>
                    <td><button className="btn ghost small" onClick={() => deleteHoliday(h.id)} disabled={busy}>Delete</button></td>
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
                <input id="h-day" type="date" value={holForm.day} onChange={(e) => setHolForm({ ...holForm, day: e.target.value })} required />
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
            {clock?.enabled ? <><br /><strong>Currently set to {fmtDate(clock.value)} IST.</strong></> : <><br />Currently off — the server uses real time.</>}
          </p>
          <form onSubmit={saveClock}>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 500, color: 'var(--text)' }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={clockForm.enabled}
                onChange={(e) => setClockForm({ ...clockForm, enabled: e.target.checked })} />
              Enable test clock
            </label>
            <label htmlFor="clock-val">Server time (IST)</label>
            <input id="clock-val" type="datetime-local" value={clockForm.value}
              disabled={!clockForm.enabled}
              onChange={(e) => setClockForm({ ...clockForm, value: e.target.value })} />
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
                    <td>{u.company || 'Rodic'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
