import { useEffect, useState, useCallback, useRef } from 'react';
import { PlusCircle, Download, SearchX } from 'lucide-react';
import { cachedApi, fmtDay, getToken, apiUrl, buildGrievanceQuery, CATEGORIES, STATUSES } from '../api.js';
import { EmptyState, StatusBadge, LevelBadge, CategoryLabel, SlaCountdown, DeadlineProgress, SkeletonCard } from '../components.jsx';

// Fix pass 7: the list is paginated (20 rows per page). The demo dataset
// fits on one page today, but the list used to cap silently at 200 rows
// with no way to see the rest.
const PAGE_SIZE = 20;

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
  // Redesign, 3 Dec 2026: sorting (client-side over the loaded page).
  const [sort, setSort] = useState('newest');
  const SORTS = {
    newest: { label: 'Newest first', fn: (a, b) => new Date(b.submitted_at || 0) - new Date(a.submitted_at || 0) },
    oldest: { label: 'Oldest first', fn: (a, b) => new Date(a.submitted_at || 0) - new Date(b.submitted_at || 0) },
    deadline: { label: 'Deadline soonest', fn: (a, b) => new Date(a.resolve_deadline || '9999') - new Date(b.resolve_deadline || '9999') },
    age: { label: 'Age (highest first)', fn: (a, b) => (b.age_working_days ?? -1) - (a.age_working_days ?? -1) },
    number: { label: 'Grievance number', fn: (a, b) => String(a.number).localeCompare(String(b.number)) },
  };
  const [breachedOnly, setBreachedOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [refreshing, setRefreshing] = useState(false);
  const hasRows = useRef(false);

  // Changing any filter restarts the list at page 1 — a page-5 filter
  // that only has one page of results would otherwise show an empty list.
  const setFilter = (setter, value) => { setter(value); setPage(1); };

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
      const query = buildGrievanceQuery({
        status, category, level, packageId, q, breached: breachedOnly,
        page, pageSize: PAGE_SIZE,
      });
      const data = await cachedApi(`/api/grievances?${query}`, 30000);
      hasRows.current = true;
      // The API returns a page envelope when page/page_size are sent;
      // accept the legacy bare array too (older backends, tests).
      if (Array.isArray(data)) {
        setRows(data);
        setTotal(data.length);
        setTotalPages(1);
      } else {
        setRows(Array.isArray(data.rows) ? data.rows : []);
        setTotal(data.total ?? 0);
        setTotalPages(data.total_pages ?? 1);
      }
    } catch (err) {
      setError(err.message || 'Could not load grievances');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [status, category, level, packageId, q, breachedOnly, page]);

  useEffect(() => {
    cachedApi('/api/packages', 300000).then(setPackages).catch(() => setPackages([]));
  }, []);

  useEffect(() => {
    const t = setTimeout(load, q ? 350 : 0); // debounce search typing
    return () => clearTimeout(t);
  }, [load, q]);

  // Apply a dashboard preset (level / bucket / breach / search) when navigating in.
  useEffect(() => {
    if (preset?.level) setLevel(String(preset.level));
    if (preset?.ageBucket) setAgeBucket(preset.ageBucket);
    if (preset?.breached) setBreachedOnly(true);
    if (preset?.q) setQ(preset.q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visible = rows
    .filter((g) => {
      if (!ageBucket) return true;
      const [lo, hi] = AGE_BUCKETS[ageBucket];
      const age = g.age_working_days;
      return age != null && age >= lo && age <= hi;
    })
    .sort(SORTS[sort]?.fn || SORTS.newest.fn);

  const clearFilters = () => {
    setQ(''); setStatus(''); setCategory(''); setLevel(''); setAgeBucket(''); setPackageId('');
    setBreachedOnly(false); setPage(1);
  };
  const anyFilter = q || status || category || level || ageBucket || packageId || breachedOnly;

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
          <button className="btn" onClick={onNew}><PlusCircle size={15} aria-hidden="true" /> Raise grievance</button>
        )}
        {user.role !== 'contractor' && (
          <button className="btn ghost" onClick={exportRegister}><Download size={15} aria-hidden="true" /> Export register (.xlsx)</button>
        )}
      </div>

      <div className="card">
        <div className="filters">
          <div className="field" style={{ flex: 2, minWidth: 260 }}>
            <label htmlFor="f-q">Search</label>
            <input id="f-q" value={q} onChange={(e) => setFilter(setQ, e.target.value)}
              placeholder="Search number or subject" />
          </div>
          <div className="field">
            <label htmlFor="f-status">Status</label>
            <select id="f-status" value={status} onChange={(e) => setFilter(setStatus, e.target.value)}>
              <option value="">All statuses</option>
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-cat">Category</label>
            <select id="f-cat" value={category} onChange={(e) => setFilter(setCategory, e.target.value)}>
              <option value="">All categories</option>
              {Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-level">Level</label>
            <select id="f-level" value={level} onChange={(e) => setFilter(setLevel, e.target.value)}>
              <option value="">All levels</option>
              <option value="1">Level 1</option>
              <option value="2">Level 2</option>
              <option value="3">Level 3</option>
            </select>
          </div>
          {/* Fix pass 7: breach is a first-class filter — the API's
              ?breached=true. The Level column already shows "Breached"
              instead of the level; this filter finds them directly. */}
          <div className="field" style={{ justifyContent: 'flex-end' }}>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 500, color: 'var(--text)', paddingTop: 22 }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={breachedOnly}
                onChange={(e) => setFilter(setBreachedOnly, e.target.checked)} />
              Breached only
            </label>
          </div>
          <div className="field">
            <label htmlFor="f-age">Ageing bucket</label>
            <select id="f-age" value={ageBucket} onChange={(e) => setFilter(setAgeBucket, e.target.value)}>
              <option value="">Any age</option>
              {Object.keys(AGE_BUCKETS).map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          </div>
          {packages.length > 0 && (
            <div className="field">
              <label htmlFor="f-pkg">Package</label>
              <select id="f-pkg" value={packageId} onChange={(e) => setFilter(setPackageId, e.target.value)}>
                <option value="">All packages</option>
                {packages.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}
              </select>
            </div>
          )}
          <div className="field">
            <label htmlFor="f-sort">Sort by</label>
            <select id="f-sort" value={sort} onChange={(e) => setSort(e.target.value)}>
              {Object.entries(SORTS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
            </select>
          </div>
          {anyFilter && <button className="btn ghost" onClick={clearFilters}>Clear filters</button>}
        </div>
      </div>

      {loading && <SkeletonCard lines={6} />}
      {refreshing && !loading && <p className="muted" role="status" style={{ padding: '4px 4px 0' }}>Updating…</p>}
      {error && <div className="err" role="alert">{error} <button className="btn ghost small" onClick={load}>Retry</button></div>}
      {!loading && !error && visible.length === 0 && (
        <div className="card">
          <EmptyState icon={<SearchX size={34} />} title="No grievances match" text="Try clearing a filter or searching a different number or subject." action={anyFilter ? <div className="btn-row" style={{ justifyContent: 'center' }}><button className="btn ghost" onClick={clearFilters}>Clear all filters</button></div> : null} />
        </div>
      )}
      {!loading && !error && visible.length > 0 && (
        <div className="card" style={{ padding: '6px 12px' }}>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Grievance ID</th><th>Subject</th><th>Category</th><th>Package</th>
                  <th>Level</th><th>Status</th><th className="num">Age</th><th>Resolve by</th><th>SLA countdown</th><th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((g) => (
                  <tr key={g.id} className="clickable" onClick={() => onOpen(g.id, g.number)}>
                    <td className="id-cell">{g.number}</td>
                    <td className="subject-cell">
                      <span className="subj">{g.subject}</span>
                      <span className="subj-sub">{g.company_name}</span>
                    </td>
                    <td><CategoryLabel category={g.category} /></td>
                    <td>{g.package_code}</td>
                    <td><LevelBadge level={g.level} breached={g.breached} /></td>
                    {/* Fix pass 7: breach is shown as its own badge next to
                        the status, not only by replacing the level — a
                        breached case reads "Breached" in both columns. */}
                    <td><span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <StatusBadge status={g.status} />
                      {g.breached && <span className="badge b-breached">Breached</span>}
                    </span></td>
                    <td className="num">{g.age_working_days != null ? `${g.age_working_days} wd` : '—'}</td>
                    <td>
                      <span className="deadline-cell">
                        <span className="d-date">{fmtDay(g.resolve_deadline)}</span>
                        <DeadlineProgress g={g} />
                      </span>
                    </td>
                    <td><SlaCountdown g={g} /></td>
                    <td><button className="btn ghost small" onClick={(e) => { e.stopPropagation(); onOpen(g.id, g.number); }}>Open →</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Fix pass 7: pagination. The ageing bucket is applied
              client-side to the loaded page only — with 20 rows per page
              and a demo dataset of 8 grievances the whole list is one
              page, so the bucket sees everything; a server-side age
              filter is the follow-up if the dataset grows. */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '8px 4px 4px' }}>
            <p className="muted" style={{ margin: 0 }}>
              {ageBucket
                ? <>Showing{' '}{visible.length}{' '}of{' '}{rows.length}{' '}on this page (age filter applies to the loaded page)</>
                : total > 0
                  ? <>Showing{' '}{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)}{' '}of{' '}{total}{' '}grievance{total === 1 ? '' : 's'}</>
                  : <>Showing{' '}{visible.length}{' '}grievance{visible.length === 1 ? '' : 's'}</>}
              {' '}· ages and deadlines in working days (IST).
            </p>
            {totalPages > 1 && (
              <div className="btn-row" style={{ margin: 0 }}>
                <button className="btn ghost small" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>← Prev</button>
                <span className="muted" style={{ alignSelf: 'center' }}>Page {page} of {totalPages}</span>
                <button className="btn ghost small" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next →</button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
