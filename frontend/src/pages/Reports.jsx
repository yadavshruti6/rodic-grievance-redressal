/**
 * Reports & Analytics — the same dashboard figures in a report layout,
 * plus the register export (redesign, 3 Dec 2026).
 *
 * Officers and admins only (routeView enforces the gate). Data is the
 * existing /api/dashboard summary — no new queries, no rule changes.
 * The export is the same public-fields register as the grievance list.
 */
import { useEffect, useState, useCallback, useRef } from 'react';
import { cachedApi, apiUrl, getToken, fmtDate, CATEGORIES } from '../api.js';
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

export default function Reports({ onOpen }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [exportError, setExportError] = useState('');
  const hasData = useRef(false);

  const load = useCallback(async () => {
    if (!hasData.current) setLoading(true);
    setError('');
    try {
      const d = await cachedApi('/api/dashboard', 60000);
      hasData.current = true;
      setData(d);
    } catch (err) {
      setError(err.message || 'Could not load reports');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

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
      setExportError(err.message);
    }
  };

  if (loading) return <Spinner label="Loading reports…" />;
  if (error) return <div className="err" role="alert">{error} <button className="btn ghost small" onClick={load}>Retry</button></div>;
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

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Reports &amp; Analytics</h1>
          <p>Figures as of {fmtDate(data.as_of)} (IST). Working days on the SLA calendar.</p>
        </div>
        <button className="btn ghost" onClick={exportRegister}>Export register (.xlsx)</button>
      </div>
      {exportError && <div className="err" role="alert">{exportError}</div>}

      <div className="kpi-grid" role="region" aria-label="Report figures">
        <div className="stat dark"><div className="num">{t.total}</div><div className="lbl">Total grievances</div></div>
        <div className="stat"><div className="num">{t.open}</div><div className="lbl">Open now</div><div className="hint">{t.awaiting_contractor} awaiting contractor</div></div>
        <div className="stat ok"><div className="num">{t.resolved}</div><div className="lbl">Resolved</div><div className="hint">{t.closed} closed</div></div>
        <div className={`stat ${t.breached ? 'alert' : 'ok'}`}><div className="num">{t.breached}</div><div className="lbl">SLA breached</div></div>
        <div className="stat">
          <div className="num">{data.avg_resolution_time_working_days ?? '—'}</div>
          <div className="lbl">Avg resolution time</div>
          <div className="hint">working days (pause-adjusted)</div>
        </div>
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
          <p className="sub">Working days since the SLA clock started.</p>
          <BucketChart buckets={buckets} />
        </div>
      </div>

      <div className="card">
        <h2>Breach rate per officer</h2>
        <p className="sub">{data.breach_rate_definition || 'Breached ÷ handled, in percent.'}</p>
        <BarList items={breachItems} />
        <div className="legend" aria-label="Breach rate legend">
          <span><i className="swatch red" aria-hidden="true" />Red — breached % (officers with at least one breach)</span>
          <span><i className="swatch green" aria-hidden="true" />Green — 0%, clean record, no breaches</span>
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
