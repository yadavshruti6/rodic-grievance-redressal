import { useEffect, useState, useCallback, useRef } from 'react';
import { cachedApi, fmtDay, getToken, apiUrl, CATEGORIES, STATUSES } from '../api.js';
import { Spinner, EmptyState, StatusBadge, LevelBadge, CategoryLabel } from '../components.jsx';

const AGE_BUCKETS = {
  '0–7 days': [0, 7],
  '8–15 days': [8, 15],
  '16–30 days': [16, 30],
  '30+ days': [31, 9999],
};

export default function Grievances({ user, preset, onOpen, onNew }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState(preset?.status || '');
  const [category, setCategory] = useState(preset?.category || '');
  const [level, setLevel] = useState(preset?.level ? String(preset.level) : '');
  const [ageBucket, setAgeBucket] = useState(preset?.ageBucket || '');
  const [packages, setPackages] = useState([]);
  const [packageId, setPackageId] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const hasRows = useRef(false);

  // Defect 8: previously every keystroke/filter change set loading=true and
  // replaced the whole list with a full "Loading grievances…" skeleton for
  // ~8 s. Search is debounced (350 ms, below) and refetches are now cached
  // (30 s) and keep the current rows on screen — only the first load ever
  // shows the full spinner; later loads show a small "Updating…" note.
  const load = useCallback(async () => {
    if (!hasRows.current) setLoading(true);
    else setRefreshing(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (category) params.set('category', category);
      if (level) params.set('level', level);
      if (packageId) params.set('package_id', packageId);
      if (q.trim()) params.set('q', q.trim());
      const data = await cachedApi(`/api/grievances?${params.toString()}`, 30000);
      hasRows.current = true;
      setRows(Array.isArray(data) ? data : []);
    } catch (err) {
      setError(err.message || 'Could not load grievances');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [status, category, level, packageId, q]);

  useEffect(() => {
    cachedApi('/api/packages', 300000).then(setPackages).catch(() => setPackages([]));
  }, []);

  useEffect(() => {
    const t = setTimeout(load, q ? 350 : 0); // debounce search typing
    return () => clearTimeout(t);
  }, [load, q]);

  // Apply a dashboard preset (level / bucket) when navigating in.
  useEffect(() => {
    if (preset?.level) setLevel(String(preset.level));
    if (preset?.ageBucket) setAgeBucket(preset.ageBucket);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visible = rows.filter((g) => {
    if (!ageBucket) return true;
    const [lo, hi] = AGE_BUCKETS[ageBucket];
    const age = g.age_working_days;
    return age != null && age >= lo && age <= hi;
  });

  const clearFilters = () => {
    setQ(''); setStatus(''); setCategory(''); setLevel(''); setAgeBucket(''); setPackageId('');
  };
  const anyFilter = q || status || category || level || ageBucket || packageId;

  // Stretch (1 Dec 2026): Excel register export — public fields only.
  const exportRegister = async () => {
    try {
      const res = await fetch(apiUrl('/api/grievances/export.xlsx'), {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'grievance-register.xlsx';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Grievances</h1>
          <p>
            {user.role === 'contractor'
              ? 'Only your company’s grievances are shown.'
              : user.role === 'admin'
                ? 'All grievances across packages and contractors.'
                : 'Grievances assigned to you now, or handled by you earlier.'}
          </p>
        </div>
        {user.role === 'contractor' && (
          <button className="btn" onClick={onNew}>+ Raise grievance</button>
        )}
        {user.role !== 'contractor' && (
          <button className="btn ghost" onClick={exportRegister}>Export register (.xlsx)</button>
        )}
      </div>

      <div className="card">
        <div className="filters">
          <div className="field" style={{ flex: 2, minWidth: 260 }}>
            <label htmlFor="f-q">Search</label>
            <input id="f-q" value={q} onChange={(e) => setQ(e.target.value)}
              placeholder="Search number or subject" />
          </div>
          <div className="field">
            <label htmlFor="f-status">Status</label>
            <select id="f-status" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-cat">Category</label>
            <select id="f-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">All categories</option>
              {Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-level">Level</label>
            <select id="f-level" value={level} onChange={(e) => setLevel(e.target.value)}>
              <option value="">All levels</option>
              <option value="1">Level 1</option>
              <option value="2">Level 2</option>
              <option value="3">Level 3</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-age">Ageing bucket</label>
            <select id="f-age" value={ageBucket} onChange={(e) => setAgeBucket(e.target.value)}>
              <option value="">Any age</option>
              {Object.keys(AGE_BUCKETS).map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          </div>
          {packages.length > 0 && (
            <div className="field">
              <label htmlFor="f-pkg">Package</label>
              <select id="f-pkg" value={packageId} onChange={(e) => setPackageId(e.target.value)}>
                <option value="">All packages</option>
                {packages.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}
              </select>
            </div>
          )}
          {anyFilter && <button className="btn ghost" onClick={clearFilters}>Clear filters</button>}
        </div>
      </div>

      {loading && <Spinner label="Loading grievances…" />}
      {refreshing && !loading && <p className="muted" role="status" style={{ padding: '4px 4px 0' }}>Updating…</p>}
      {error && <div className="err" role="alert">{error} <button className="btn ghost small" onClick={load}>Retry</button></div>}
      {!loading && !error && visible.length === 0 && (
        <div className="card">
          <EmptyState icon="🔍" title="No grievances match" text="Try clearing a filter or searching a different number or subject." action={anyFilter ? <div className="btn-row" style={{ justifyContent: 'center' }}><button className="btn ghost" onClick={clearFilters}>Clear all filters</button></div> : null} />
        </div>
      )}
      {!loading && !error && visible.length > 0 && (
        <div className="card" style={{ padding: '6px 12px' }}>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Number</th><th>Subject</th><th>Category</th><th>Package</th>
                  <th>Level</th><th>Status</th><th className="num">Age</th><th className="num">Resolve by</th><th>Action</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((g) => (
                  <tr key={g.id} className="clickable" onClick={() => onOpen(g.id, g.number)}>
                    <td><strong>{g.number}</strong><br /><span className="muted">{g.company_name}</span></td>
                    <td>{g.subject}</td>
                    <td><CategoryLabel category={g.category} /></td>
                    <td>{g.package_code}</td>
                    <td><LevelBadge level={g.level} breached={g.breached} /></td>
                    <td><StatusBadge status={g.status} /></td>
                    <td className="num">{g.age_working_days != null ? `${g.age_working_days} wd` : '—'}</td>
                    <td className="num">{fmtDay(g.resolve_deadline)}</td>
                    <td><button className="btn ghost small" onClick={(e) => { e.stopPropagation(); onOpen(g.id, g.number); }}>Open →</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ padding: '8px 4px 4px' }}>
            Showing{' '}{visible.length}{' '}grievance{visible.length === 1 ? '' : 's'}{' '}· ages and deadlines in working days (IST).
          </p>
        </div>
      )}
    </>
  );
}
