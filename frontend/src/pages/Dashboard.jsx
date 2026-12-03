import { useEffect, useState, useCallback, useRef } from 'react';
import { cachedApi, invalidateCache, fmtDate, CATEGORIES } from '../api.js';
import { Spinner, EmptyState, BarList, BucketChart, LevelBadge, StatusBadge, DonutChart } from '../components.jsx';

const CATEGORY_TONES = {
  payment_delay: 'accent',
  work_scope: 'charcoal',
  material_quality: 'soft',
  safety: 'red',
  site_access: 'amber',
  documentation: 'grey',
  other: 'green',
};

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
    .map(([c, v]) => ({ label: CATEGORIES[c] || c, value: v, tone: CATEGORY_TONES[c] || 'accent' }))
    .sort((a, b) => b.value - a.value);
  const levelPending = (lvl) => data.open_by_level[lvl] || 0;

  // KPI cards that filter the list are real links — keyboard-focusable,
  // and the click also drives the in-app navigation (no page reload).
  const kpiLink = (preset) => (e) => { e.preventDefault(); onFilter(preset); };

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

      {/* Redesign, 3 Dec 2026: the seven KPIs the brief asks for. The Total
          card is charcoal (Reference 1's dark hero card); the rest are
          white/dark-surface cards. Cards that filter the list are links
          into /grievances with the matching preset. */}
      <div className="kpi-grid" role="region" aria-label="Key figures">
        <div className="stat dark">
          <div className="num">{t.total}</div>
          <div className="lbl">Total grievances</div>
          <div className="hint">All cases in the system</div>
        </div>
        <a href="/grievances" onClick={kpiLink({})} style={{ textDecoration: 'none' }} aria-label={`Open grievances: ${t.open}`}>
          <div className="stat">
            <div className="num">{t.open}</div>
            <div className="lbl">Open grievances</div>
            <div className="hint">{t.awaiting_contractor}{' '}awaiting contractor reply</div>
          </div>
        </a>
        <div className="stat ok">
          <div className="num">{t.resolved}</div>
          <div className="lbl">Resolved grievances</div>
          <div className="hint">{t.closed} closed</div>
        </div>
        <a href="/grievances?breached=true" onClick={kpiLink({ breached: true })} style={{ textDecoration: 'none' }} aria-label={`SLA breached: ${t.breached}`}>
          <div className={`stat ${t.breached ? 'alert' : 'ok'}`}>
            <div className="num">{t.breached}</div>
            <div className="lbl">SLA breached</div>
            <div className="hint">{t.breached ? 'Needs immediate attention' : 'No breaches — on track'}</div>
          </div>
        </a>
        {[1, 2, 3].map((lvl) => (
          <a key={lvl} href={`/grievances?level=${lvl}`} onClick={kpiLink({ level: lvl })} style={{ textDecoration: 'none' }} aria-label={`Pending at Level ${lvl}: ${levelPending(lvl)}`}>
            <div className="stat">
              <div className="num">{levelPending(lvl)}</div>
              <div className="lbl">Pending at Level {lvl}</div>
              <div className="hint">{lvl === 1 ? 'Level 1 Officer' : lvl === 2 ? 'Project Director' : 'Chief Engineer'}</div>
            </div>
          </a>
        ))}
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Grievances by category</h2>
          <p className="sub">Share of open cases by category.</p>
          {categoryItems.length === 0 ? (
            <EmptyState icon="📂" title="No open grievances" text="Nothing to chart yet." />
          ) : (
            <DonutChart centreLabel="open" items={categoryItems} />
          )}
        </div>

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
      </div>

      <div className="grid-2">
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

        <div className="card">
          <h2>Average resolution time</h2>
          <p className="sub">Mean working days from SLA start to resolution (pause-adjusted, on the SLA calendar).</p>
          <div style={{ fontSize: 34, fontWeight: 800, letterSpacing: '-.5px' }}>
            {data.avg_resolution_time_working_days ?? '—'}
            {data.avg_resolution_time_working_days != null && <span style={{ fontSize: 16, fontWeight: 600, color: 'var(--muted)' }}> working days</span>}
          </div>
          <p className="muted">Sundays, 2nd &amp; 4th Saturdays and holidays are skipped, and time spent awaiting a contractor reply does not count.</p>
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
