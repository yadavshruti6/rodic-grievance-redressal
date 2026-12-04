/**
 * Reports & Analytics — the same dashboard figures in a report layout,
 * plus the register export (redesign, 3 Dec 2026).
 *
 * Officers and admins only (routeView enforces the gate). Data is the
 * existing /api/dashboard summary — no new queries, no rule changes.
 * The export is the same public-fields register as the grievance list.
 */
import { useEffect, useState, useCallback, useRef } from 'react';
import {
  LayoutDashboard, FolderOpen, CheckCircle2, AlertTriangle, Clock3,
  Download, FolderKanban, PartyPopper, TrendingUp, BarChart3,
} from 'lucide-react';
import { cachedApi, apiUrl, fmtDate, monthlyTrend, slaCompliance, CATEGORIES } from '../api.js';
import {
  Spinner, EmptyState, BarList, BucketChart, LevelBadge, StatusBadge, DonutChart,
  KpiCard, TrendChart, StackedBars, GroupedBars, ComplianceGauge, OfficerComparison, RatingSummary,
} from '../components.jsx';

const CATEGORY_TONES = {
  payment_delay: 'accent',
  rfi_inspection_delay: 'blue',
  drawing_approval_delay: 'charcoal',
  land_site_hindrance: 'amber',
  utility_shifting: 'green',
  extension_of_time: 'grey',
  other: 'red',
};

export default function Reports({ onOpen }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [exportError, setExportError] = useState('');
  const hasData = useRef(false);
  const [trend, setTrend] = useState(null);
  const [trendNote, setTrendNote] = useState('');
  const [trendRows, setTrendRows] = useState([]);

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

  // Same client-side monthly aggregate as the dashboard (real list rows,
  // api.js monthlyTrend) — no backend time-series endpoint exists.
  useEffect(() => {
    let cancelled = false;
    cachedApi('/api/grievances?page=1&page_size=100', 60000)
      .then((res) => {
        if (cancelled) return;
        const rows = Array.isArray(res) ? res : (res.rows || []);
        const total = Array.isArray(res) ? rows.length : (res.total ?? rows.length);
        setTrend(monthlyTrend(rows, 6));
        setTrendRows(rows);
        setTrendNote(total > rows.length
          ? `Based on the ${rows.length} most recent of ${total} cases.`
          : '');
      })
      .catch(() => { if (!cancelled) setTrend(null); });
    return () => { cancelled = true; };
  }, []);

  // Stretch (1 Dec 2026): Excel register export — public fields only.
  const exportRegister = async () => {
    try {
      const res = await fetch(apiUrl('/api/grievances/export.xlsx'), {
        credentials: 'include',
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
  // Officer workload: cases handled per officer (same table, real counts).
  const workloadItems = [...data.breach_rate_per_officer]
    .sort((a, b) => (b.handled || 0) - (a.handled || 0))
    .map((o) => ({ label: o.officer, value: o.handled || 0, tone: '' }));
  const categoryItems = Object.entries(data.open_by_category)
    .map(([c, v]) => ({ label: CATEGORIES[c] || c, value: v, tone: CATEGORY_TONES[c] || 'accent' }))
    .sort((a, b) => b.value - a.value);
  const levelItems = [1, 2, 3].map((lvl) => ({
    label: `Level ${lvl}`,
    value: data.open_by_level[lvl] || 0,
    tone: lvl === 1 ? 'accent' : lvl === 2 ? 'amber' : 'red',
  }));
  const stackedItems = (trend || []).map((m) => ({
    label: m.label,
    segments: [
      { label: 'Level 1', level: 1, value: m.l1 },
      { label: 'Level 2', level: 2, value: m.l2 },
      { label: 'Level 3', level: 3, value: m.l3 },
    ],
  }));
  const groupedItems = (trend || []).map((m) => ({ label: m.label, created: m.raised, resolved: m.resolved }));
  // Mockup metric cards: breach rate + contractor satisfaction, both
  // computed from real data. Breach rate = breached ÷ handled (officer
  // table); satisfaction = mean of the ratings contractors actually left.
  const handledTotal = (data.breach_rate_per_officer || []).reduce((s, o) => s + (o.handled || 0), 0);
  const breachRate = handledTotal > 0 ? Math.round((100 * t.breached) / handledTotal) : null;
  const ratings = trendRows.map((r) => r.satisfaction_rating).filter((v) => typeof v === 'number');
  const avgSatisfaction = ratings.length > 0
    ? (ratings.reduce((s, v) => s + v, 0) / ratings.length).toFixed(1)
    : null;
  // Mockup "By Package" donut: open cases per package, counted from the
  // real list rows (no backend per-package aggregate exists).
  const PKG_TONES = ['accent', 'amber', 'charcoal', 'green', 'soft', 'red'];
  const packageItems = Object.entries(
    trendRows
      .filter((r) => r.status !== 'Resolved' && r.status !== 'Closed')
      .reduce((acc, r) => {
        const k = r.package_code || '—';
        acc[k] = (acc[k] || 0) + 1;
        return acc;
      }, {}),
  ).map(([label, value], i) => ({ label, value, tone: PKG_TONES[i % PKG_TONES.length] }))
    .sort((a, b) => b.value - a.value);
  const topCategory = categoryItems[0];
  const categoryCentre = topCategory && t.open > 0
    ? { value: `${Math.round((100 * topCategory.value) / t.open)}%`, label: 'of open' }
    : null;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Reports &amp; Analytics</h1>
          <p>Figures as of {fmtDate(data.as_of)} (IST). Working days on the SLA calendar.</p>
        </div>
        <button className="btn ghost" onClick={exportRegister}><Download size={15} aria-hidden="true" /> Export register (.xlsx)</button>
      </div>
      {exportError && <div className="err" role="alert">{exportError}</div>}

      <div className="kpi-grid" role="region" aria-label="Report figures">
        <KpiCard dark icon={<LayoutDashboard size={18} />} label="Total grievances" value={t.total} />
        <KpiCard icon={<FolderOpen size={18} />} label="Open now" value={t.open} hint={`${t.awaiting_contractor} awaiting contractor`} />
        <KpiCard icon={<CheckCircle2 size={18} />} tone="green" label="Resolved" value={t.resolved} hint={`${t.closed} closed`} />
        <KpiCard icon={<AlertTriangle size={18} />} tone="red" label="SLA breached" value={t.breached} />
        <KpiCard icon={<Clock3 size={18} />} tone="amber" label="Avg resolution time" value={data.avg_resolution_time_working_days ?? '—'} hint="working days (pause-adjusted)" />
        <KpiCard icon={<AlertTriangle size={18} />} tone="red" label="Breach rate" value={breachRate == null ? '—' : `${breachRate}%`} hint={handledTotal > 0 ? `${t.breached} of ${handledTotal} handled breached` : 'No handled cases yet'} />
        <KpiCard icon={<CheckCircle2 size={18} />} tone="green" label="Avg satisfaction" value={avgSatisfaction == null ? '—' : `${avgSatisfaction}/5`} hint={ratings.length > 0 ? `From ${ratings.length} contractor rating${ratings.length === 1 ? '' : 's'}${trendNote ? ` — ${trendNote}` : ''}` : 'No ratings left yet'} />
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>SLA compliance</h2>
          <p className="sub">Handled cases resolved inside their SLA window (from the officer breach table).</p>
          <ComplianceGauge compliance={slaCompliance(data.breach_rate_per_officer)} handled={handledTotal} breached={t.breached} />
          <p className="muted" style={{ marginBottom: 0 }}>Breach rate {breachRate == null ? '—' : `${breachRate}%`} · avg resolution {data.avg_resolution_time_working_days ?? '—'} working days (pause-adjusted).</p>
        </div>
        <div className="card">
          <h2>Contractor satisfaction</h2>
          {/* 100/100 polish: the ratings come from the same capped
              100-row sample as the trend charts, so the sample caption
              belongs here too — the old sub never said so. */}
          <p className="sub">Ratings contractors left on closed grievances — real ratings only.{trendNote ? ` ${trendNote}` : ''}</p>
          <RatingSummary ratings={ratings} />
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Resolution trend</h2>
          <p className="sub">Grievances raised vs resolved per month (last 6 months, IST).{trendNote ? ` ${trendNote}` : ''}</p>
          {trend && trend.some((m) => m.raised || m.resolved) ? (
            <TrendChart points={trend} />
          ) : (
            <EmptyState icon={<TrendingUp size={34} />} title="No trend yet" text="Not enough dated cases to draw a 6-month trend." />
          )}
        </div>
        <div className="card">
          <h2>Raised by month, by level</h2>
          <p className="sub">Each month’s raised cases, stacked by the level they sit at now.{trendNote ? ` ${trendNote}` : ''}</p>
          {trend && trend.some((m) => m.raised) ? (
            <StackedBars items={stackedItems} />
          ) : (
            <EmptyState icon={<BarChart3 size={34} />} title="No cases yet" text="Nothing raised in the last 6 months." />
          )}
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Monthly performance</h2>
          <p className="sub">Grievances created vs resolved per month (last 6 months, IST).{trendNote ? ` ${trendNote}` : ''}</p>
          {trend && trend.some((m) => m.raised || m.resolved) ? (
            <GroupedBars items={groupedItems} />
          ) : (
            <EmptyState icon={<BarChart3 size={34} />} title="No cases yet" text="Nothing raised in the last 6 months." />
          )}
        </div>
        <div className="card">
          <h2>Open by package</h2>
          {/* 100/100 polish: the donut counts open cases from the same
              capped 100-row sample as the trend charts — the old sub
              said "from the live list", which is only true when the
              caseload fits in the sample. The caption now says so. */}
          <p className="sub">Share of open cases per package.{trendNote ? ` ${trendNote}` : ''}</p>
          {packageItems.length === 0 ? (
            <EmptyState icon={<FolderKanban size={34} />} title="Nothing open" text="No open grievances to split by package." />
          ) : (
            <DonutChart centreLabel="open" items={packageItems} />
          )}
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Grievances by category</h2>
          <p className="sub">Share of open cases by category.</p>
          {categoryItems.length === 0 ? (
            <EmptyState icon={<FolderOpen size={34} />} title="No open grievances" text="Nothing to chart yet." />
          ) : (
            <DonutChart centreLabel="open" centre={categoryCentre} items={categoryItems} />
          )}
        </div>
        <div className="card">
          <h2>Open by level</h2>
          <p className="sub">Where the open caseload is sitting right now.</p>
          {t.open === 0 ? (
            <EmptyState icon={<PartyPopper size={34} />} title="Nothing open" text="No open grievances at the moment." />
          ) : (
            <DonutChart centreLabel="open" items={levelItems} />
          )}
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Ageing of open grievances</h2>
          <p className="sub">Working days since the SLA clock started.</p>
          <BucketChart buckets={buckets} />
        </div>
        <div className="card">
          <h2>Breach rate per officer</h2>
          <p className="sub">{data.breach_rate_definition || 'Breached ÷ handled, in percent.'}</p>
          <BarList items={breachItems} />
          <div className="legend" aria-label="Breach rate legend">
            <span><i className="swatch red" aria-hidden="true" />Red — breached % (officers with at least one breach)</span>
            <span><i className="swatch green" aria-hidden="true" />Green — 0%, clean record, no breaches</span>
          </div>
          <h3 style={{ marginTop: 20 }}>Officer workload</h3>
          <p className="sub">Cases handled per officer (open, resolved and closed, all levels, all time).</p>
          <BarList items={workloadItems} />
        </div>
        <div className="card">
          <h2>Officer performance</h2>
          <p className="sub">Cases resolved vs handled per officer, with breach rate.</p>
          <OfficerComparison officers={data.breach_rate_per_officer} />
        </div>
      </div>

      <div className="card">
        <h2>Oldest open grievances</h2>
        <p className="sub">The five cases waiting longest — oldest first.</p>
        {data.oldest_open.length === 0 ? (
          <EmptyState icon={<PartyPopper size={34} />} title="Nothing open" text="No open grievances at the moment." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Number</th><th>Subject</th><th>Level</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                {data.oldest_open.map((g) => (
                  <tr key={g.number} className="clickable" onClick={() => onOpen(g.id, g.number)}>
                    <td className="id-cell">{g.number}</td>
                    <td className="subject-cell"><span className="subj">{g.subject}</span></td>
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
