import { useEffect, useState, useCallback, useRef } from 'react';
import { cachedApi, invalidateCache, fmtDate, CATEGORIES } from '../api.js';
import { Spinner, EmptyState, BarList, BucketChart, LevelBadge, StatusBadge } from '../components.jsx';

export default function Dashboard({ user, onOpen, onFilter }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const hasData = useRef(false);

  // Gap (b): officer + submitted-date-range filters. `applied` is what
  // the figures on screen reflect; the inputs are drafts until Apply.
  // The officers list comes from the response (scoped to the viewer),
  // so no second request is needed for the dropdown.
  const [officerId, setOfficerId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [applied, setApplied] = useState({ officerId: '', from: '', to: '' });
  const anyFilter = applied.officerId || applied.from || applied.to;

  // Defect 8: previously every navigation remounted this page and refetched
  // /api/dashboard from the slow free-tier backend, showing a full skeleton
  // for ~8–12 s. The response is now cached client-side (60 s) and a
  // refresh keeps the old figures on screen instead of blanking them.
  // The cache key includes the filter query, so each filter combination
  // has its own entry; Refresh invalidates the whole /api/dashboard
  // prefix (see api.js).
  const load = useCallback(async (force = false) => {
    if (force) invalidateCache('/api/dashboard');
    if (!hasData.current) setLoading(true);
    else setRefreshing(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (applied.officerId) params.set('officer_id', applied.officerId);
      if (applied.from) params.set('from', applied.from);
      if (applied.to) params.set('to', applied.to);
      const qs = params.toString();
      const d = await cachedApi(qs ? `/api/dashboard?${qs}` : '/api/dashboard', 60000);
      hasData.current = true;
      setData(d);
    } catch (err) {
      setError(err.message || 'Could not load the dashboard');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [applied]);

  useEffect(() => { load(); }, [load]);

  const applyFilters = () => setApplied({ officerId, from, to });
  const clearFilters = () => {
    setOfficerId(''); setFrom(''); setTo('');
    setApplied({ officerId: '', from: '', to: '' });
  };

  if (loading && !data) return <Spinner label="Loading dashboard…" />;
  if (error) return <div className="err" role="alert">{error} <button className="btn ghost small" onClick={() => load(true)}>Retry</button></div>;
  if (!data) return null;

  const t = data.totals;
  const buckets = [
    { label: '0–7 days', value: data.ageing_buckets_working_days['0-7'] },
    { label: '8–15 days', value: data.ageing_buckets_working_days['8-15'] },
    { label: '16–30 days', value: data.ageing_buckets_working_days['16-30'] },
    { label: '30+ days', value: data.ageing_buckets_working_days['30+'], hot: true },
  ];
  const breachItems = [...data.breach_rate_per_officer]
    .sort((a, b) => b.rate - a.rate)
    .map((o) => ({
      label: `${o.officer} (${o.breached}/${o.handled})`,
      value: o.rate,
      tone: o.rate > 0 ? 'red' : 'green',
    }));
  const categoryItems = Object.entries(data.open_by_category)
    .map(([c, v]) => ({ label: CATEGORIES[c] || c, value: v, tone: 'gold' }))
    .sort((a, b) => b.value - a.value);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dashboard</h1>
          {/* Defect 10: spaces around interpolations are explicit {' '} so no
              JSX-whitespace rule or reformat can ever render
              "Welcome back,Anita" / "as of1/12/2026" again. */}
          <p>Welcome back,{' '}{user.name}. Figures as of{' '}{fmtDate(data.as_of)}{' '}(IST).{refreshing ? ' Updating…' : ''}</p>
        </div>
        <button className="btn ghost" onClick={() => load(true)} disabled={refreshing}>↻ Refresh</button>
      </div>

      {/* Gap (b): officer + submitted-date-range filters. Every figure on
          this page is computed over the filtered set (see /api/dashboard).
          Same .filters/.field markup as the grievance list page. */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="filters">
          <div className="field">
            <label htmlFor="f-officer">Officer</label>
            <select id="f-officer" value={officerId} onChange={(e) => setOfficerId(e.target.value)}>
              <option value="">All officers</option>
              {(data.officers || []).map((o) => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-from">Submitted from</label>
            <input id="f-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="f-to">Submitted to</label>
            <input id="f-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <button className="btn" onClick={applyFilters}>Apply filters</button>
          {anyFilter && <button className="btn ghost" onClick={clearFilters}>Clear filters</button>}
        </div>
        {anyFilter && (
          <p className="sub" style={{ marginBottom: 0 }}>
            Showing figures for{' '}
            {applied.officerId
              ? `officer ${(data.officers || []).find((o) => String(o.id) === String(applied.officerId))?.name || applied.officerId}`
              : 'all officers'}
            {applied.from || applied.to ? `, submitted ${applied.from || '…'} → ${applied.to || '…'}` : ''}.
          </p>
        )}
      </div>

      <div className="grid" style={{ marginBottom: 16 }}>
        <div className="stat"><div className="num">{t.total}</div><div className="lbl">Total grievances</div></div>
        <div className="stat"><div className="num">{t.open}</div><div className="lbl">Open now</div><div className="hint">{t.awaiting_contractor}{' '}awaiting contractor reply</div></div>
        <div className={`stat ${t.breached ? 'alert' : 'ok'}`}><div className="num">{t.breached}</div><div className="lbl">Breached SLA</div><div className="hint">{t.breached ? 'Needs immediate attention' : 'No breaches — on track'}</div></div>
        <div className="stat ok"><div className="num">{t.resolved + t.closed}</div><div className="lbl">Resolved / closed</div></div>
        <div className="stat">
          <div className="num">{data.avg_resolution_time_working_days ?? '—'}</div>
          <div className="lbl">Avg resolution time</div>
          <div className="hint">working days (pause-adjusted)</div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Ageing of open grievances</h2>
          <p className="sub">Working days since the SLA clock started. Click a bucket to list those cases.</p>
          <BucketChart buckets={buckets} />
          <div className="btn-row">
            {buckets.map((b) => (
              <button key={b.label} className="btn ghost small" onClick={() => onFilter({ ageBucket: b.label })}>
                {b.label} ({b.value})
              </button>
            ))}
          </div>
        </div>

        <div className="card">
          <h2>Open by level</h2>
          <p className="sub">Escalation is automatic when a deadline passes.</p>
          <BarList items={[
            { label: 'Level 1 — Project officer', value: data.open_by_level[1] || 0 },
            { label: 'Level 2 — Senior officer', value: data.open_by_level[2] || 0 },
            { label: 'Level 3 — Head / Director', value: data.open_by_level[3] || 0, tone: 'red' },
          ]} />
          <div className="btn-row">
            <button className="btn ghost small" onClick={() => onFilter({ level: 1 })}>View Level 1</button>
            <button className="btn ghost small" onClick={() => onFilter({ level: 2 })}>View Level 2</button>
            <button className="btn ghost small" onClick={() => onFilter({ level: 3 })}>View Level 3</button>
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Open by category</h2>
          <p className="sub">Where the friction is right now.</p>
          <BarList items={categoryItems} />
        </div>

        <div className="card">
          <h2>Breach rate per officer</h2>
          <p className="sub">{data.breach_rate_definition || 'Breached ÷ handled, in percent. Green means a clean record — officers at 0% show a short green segment, not an empty track.'}</p>
          <BarList items={breachItems} />
          {/* Defect 2 (1 Dec 2026): the bars had no visible legend — the
              red/green meaning was only implied by the paragraph above.
              The legend below states it with the same colours as the bars. */}
          <div className="legend" aria-label="Breach rate legend">
            <span><i className="swatch red" aria-hidden="true" />Red — breached % (officers with at least one breach)</span>
            <span><i className="swatch green" aria-hidden="true" />Green — 0%, clean record, no breaches</span>
          </div>
        </div>
      </div>

      <div className="card">
        <h2>Oldest open grievances</h2>
        <p className="sub">The five cases waiting longest — oldest first.</p>
        {data.oldest_open.length === 0 ? (
          <EmptyState icon="🎉" title="Nothing open" text="No open grievances at the moment." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Number</th><th>Subject</th><th>Level</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                {data.oldest_open.map((g) => (
                  <tr key={g.number} className="clickable" onClick={() => onOpen(g.id, g.number)}>
                    <td><strong>{g.number}</strong></td>
                    <td>{g.subject}</td>
                    <td><LevelBadge level={g.level} /></td>
                    <td><StatusBadge status={g.status} /></td>
                    <td><button className="btn ghost small" onClick={(e) => { e.stopPropagation(); onOpen(g.id, g.number); }}>Open →</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
