import { useEffect, useState, useCallback, useRef } from 'react';
import {
  LayoutDashboard, FolderOpen, CheckCircle2, AlertTriangle, Clock3,
  ShieldCheck, Users, TrendingUp, RefreshCw, FilePlus2, BellRing,
  ArrowUpRight, BarChart3, PartyPopper,
} from 'lucide-react';
import { cachedApi, api, invalidateCache, fmtDate, monthlyTrend, slaCompliance, CATEGORIES } from '../api.js';
import {
  Spinner, EmptyState, BarList, BucketChart, LevelBadge, StatusBadge, DonutChart,
  KpiCard, AlertBanner, Hero, TrendChart, StackedBars, Podium, ActivityTimeline,
  SkeletonGrid, SkeletonCard, GroupedBars, ComplianceGauge, OfficerComparison,
} from '../components.jsx';

const CATEGORY_TONES = {
  payment_delay: 'accent',
  rfi_inspection_delay: 'soft',
  drawing_approval_delay: 'charcoal',
  land_site_hindrance: 'amber',
  utility_shifting: 'green',
  extension_of_time: 'grey',
  other: 'red',
};

const NOTIF_ICONS = {
  breached: { icon: <AlertTriangle size={15} />, tone: 'red' },
  escalated: { icon: <TrendingUp size={15} />, tone: 'amber' },
  escalate: { icon: <TrendingUp size={15} />, tone: 'amber' },
  resolved: { icon: <CheckCircle2 size={15} />, tone: 'green' },
  closed: { icon: <CheckCircle2 size={15} />, tone: 'green' },
  created: { icon: <FilePlus2 size={15} />, tone: 'orange' },
  acknowledged: { icon: <BellRing size={15} />, tone: 'orange' },
};

export default function Dashboard({ user, onOpen, onFilter, onEscalations }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const hasData = useRef(false);
  const [trend, setTrend] = useState(null);
  const [trendNote, setTrendNote] = useState('');
  const [activity, setActivity] = useState([]);

  // Gap (b): officer + submitted-date-range filters. `applied` is what
  // the figures on screen reflect; the inputs are drafts until Apply.
  // The officers list comes from the response (scoped to the viewer),
  // so no second request is needed for the dropdown.
  const [officerId, setOfficerId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [applied, setApplied] = useState({ officerId: '', from: '', to: '' });
  const anyFilter = applied.officerId || applied.from || applied.to;

  const isContractor = user.role === 'contractor';
  const isAdmin = user.role === 'admin';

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

  // Trend + stacked charts: raised vs resolved per month, from the real
  // grievance list (submitted_at / resolved_at, IST months — api.js
  // monthlyTrend). The list is role-scoped by the backend, so a
  // contractor's trend covers only their own company. No backend
  // time-series endpoint exists; this is the honest client-side
  // aggregate, and the caption says when the list was capped.
  useEffect(() => {
    let cancelled = false;
    cachedApi('/api/grievances?page=1&page_size=100', 60000)
      .then((res) => {
        if (cancelled) return;
        const rows = Array.isArray(res) ? res : (res.rows || []);
        const total = Array.isArray(res) ? rows.length : (res.total ?? rows.length);
        setTrend(monthlyTrend(rows, 6));
        setTrendNote(total > rows.length
          ? `Based on the ${rows.length} most recent of ${total} cases.`
          : '');
      })
      .catch(() => { if (!cancelled) setTrend(null); });
    return () => { cancelled = true; };
  }, []);

  // Recent activity: the latest in-app notifications (status changes,
  // escalations, breaches) — real rows, newest first.
  useEffect(() => {
    let cancelled = false;
    api('/api/notifications')
      .then((rows) => {
        if (cancelled) return;
        setActivity((Array.isArray(rows) ? rows : []).slice(0, 6).map((n) => {
          const m = NOTIF_ICONS[n.kind] || { icon: <BellRing size={15} />, tone: 'orange' };
          // The title usually already names the grievance — only append
          // the number when it is not already in the title.
          const suffix = n.grievance_number && !String(n.title).includes(n.grievance_number)
            ? ` — ${n.grievance_number}` : '';
          return {
            id: n.id, icon: m.icon, tone: m.tone,
            title: <><strong>{n.title}</strong>{suffix}</>,
            time: fmtDate(n.created_at),
          };
        }));
      })
      .catch(() => { if (!cancelled) setActivity([]); });
    return () => { cancelled = true; };
  }, []);

  const applyFilters = () => setApplied({ officerId, from, to });
  const clearFilters = () => {
    setOfficerId(''); setFrom(''); setTo('');
    setApplied({ officerId: '', from: '', to: '' });
  };

  if (loading && !data) {
    return (
      <>
        <div className="page-head"><div><h1>Dashboard</h1><p>Welcome back, {user.name}.</p></div></div>
        <SkeletonGrid count={4} />
        <div className="grid-2"><SkeletonCard lines={4} /><SkeletonCard lines={4} /></div>
        <SkeletonCard lines={5} />
      </>
    );
  }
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
  // Mockup "By Category" donut: the centre shows the largest slice's
  // share of the open caseload (e.g. "33%"). The category name itself
  // lives in the legend — it is too long to fit inside the ring.
  const topCategory = categoryItems[0];
  const categoryCentre = topCategory && t.open > 0
    ? { value: `${Math.round((100 * topCategory.value) / t.open)}%`, label: 'of open' }
    : null;
  const levelItems = [1, 2, 3].map((lvl) => ({
    label: `Level ${lvl}`,
    value: data.open_by_level[lvl] || 0,
    tone: lvl === 1 ? 'accent' : lvl === 2 ? 'amber' : 'red',
  }));
  const levelPending = (lvl) => data.open_by_level[lvl] || 0;
  const compliance = slaCompliance(data.breach_rate_per_officer);
  const handledTotal = (data.breach_rate_per_officer || []).reduce((s, o) => s + (o.handled || 0), 0);
  // Podium: top officers by cases resolved/closed, ties broken by the
  // lowest breach rate. Only shown when at least one officer has
  // actually resolved something (seed data: two officers have).
  const rankedOfficers = [...(data.breach_rate_per_officer || [])]
    .map((o) => ({ ...o, resolved: o.handled_resolved_closed || 0 }))
    .sort((a, b) => (b.resolved - a.resolved) || (a.rate - b.rate));
  const showPodium = rankedOfficers.some((o) => o.resolved > 0);
  const stackedItems = (trend || []).map((m) => ({
    label: m.label,
    segments: [
      { label: 'Level 1', level: 1, value: m.l1 },
      { label: 'Level 2', level: 2, value: m.l2 },
      { label: 'Level 3', level: 3, value: m.l3 },
    ],
  }));

  // KPI cards that filter the list are real links — keyboard-focusable,
  // and the click also drives the in-app navigation (no page reload).
  const kpiLink = (preset) => (e) => { e.preventDefault(); onFilter(preset); };
  const scope = isContractor ? 'your company’s' : 'all';

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{isContractor ? 'My dashboard' : isAdmin ? 'Admin dashboard' : 'Officer dashboard'}</h1>
          <p>Welcome back,{' '}{user.name}. Figures as of{' '}{fmtDate(data.as_of)}{' '}(IST).{refreshing ? ' Updating…' : ''}</p>
        </div>
        <button className="btn ghost" onClick={() => load(true)} disabled={refreshing}><RefreshCw size={15} aria-hidden="true" /> Refresh</button>
      </div>

      {/* Extrive pattern: a red alert banner when cases have breached,
          with a direct action into the escalations view. */}
      {t.breached > 0 && (
        <AlertBanner tone="red" icon={<AlertTriangle />}
          actionLabel="View escalations"
          onAction={() => (onEscalations ? onEscalations() : onFilter({ breached: true }))}>
          <strong>{t.breached} grievance{t.breached === 1 ? '' : 's'} breached {t.breached === 1 ? 'its' : 'their'} SLA</strong>
          {' '}— past the resolve deadline and escalated automatically. These need an officer today.
        </AlertBanner>
      )}

      {/* Finanzo pattern: ONE gradient hero — SLA health for the scope. */}
      <Hero
        icon={<ShieldCheck />}
        label="SLA compliance"
        value={compliance == null ? '—' : `${compliance}%`}
        sub={compliance == null
          ? 'No grievance has been handled yet, so there is no compliance figure to show.'
          : `${handledTotal} handled case${handledTotal === 1 ? '' : 's'} · ${t.breached} breached · ${t.awaiting_contractor} awaiting a contractor reply. Working days on the SLA calendar.`}
        stats={[
          { label: 'Avg resolution', value: data.avg_resolution_time_working_days != null ? `${data.avg_resolution_time_working_days} wd` : '—' },
          { label: 'Open now', value: t.open },
          { label: 'Resolved', value: t.resolved },
        ]}
      />

      {/* Mockup pattern: the first KPI row is dark charcoal cards
          (Open / Pending L1 / Pending L2 / Overdue); the second row is
          light cards. Deltas are omitted — no prior-period aggregate
          exists, and a delta must never be invented. */}
      <div className="kpi-grid" role="region" aria-label="Key figures">
        <KpiCard dark icon={<FolderOpen size={18} />} label="Total open" value={t.open}
          hint={`${t.awaiting_contractor} awaiting contractor reply`}
          onClick={kpiLink({})} ariaLabel={`Open grievances: ${t.open}`} />
        <KpiCard dark icon={<Users size={18} />} label="Pending · Level 1" value={levelPending(1)}
          hint="Level 1 Officer"
          onClick={kpiLink({ level: 1 })} ariaLabel={`Pending at Level 1: ${levelPending(1)}`} />
        <KpiCard dark icon={<Users size={18} />} label="Pending · Level 2" value={levelPending(2)}
          hint="Project Director"
          onClick={kpiLink({ level: 2 })} ariaLabel={`Pending at Level 2: ${levelPending(2)}`} />
        <KpiCard dark icon={<AlertTriangle size={18} />} label="Overdue" value={t.breached}
          hint={t.breached ? 'Needs immediate attention' : 'No breaches — on track'}
          onClick={kpiLink({ breached: true })} ariaLabel={`SLA breached: ${t.breached}`} />
        <KpiCard icon={<LayoutDashboard size={18} />} tone="blue" label="Total grievances" value={t.total}
          hint={`All cases in ${scope} scope`} />
        <KpiCard icon={<CheckCircle2 size={18} />} tone="green" label="Resolved" value={t.resolved}
          hint={`${t.closed} closed`} />
        <KpiCard icon={<Clock3 size={18} />} tone="amber" label="Awaiting contractor" value={t.awaiting_contractor}
          hint="SLA clock paused on these" />
        <KpiCard icon={<Users size={18} />} tone="red" label="Pending · Level 3" value={levelPending(3)}
          hint="Chief Engineer"
          onClick={kpiLink({ level: 3 })} ariaLabel={`Pending at Level 3: ${levelPending(3)}`} />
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

      <div className="grid-2">
        <div className="card">
          <div className="card-head">
            <div><h2>Resolution trend</h2><p className="sub">Grievances raised vs resolved per month (last 6 months, IST).{trendNote ? ` ${trendNote}` : ''}</p></div>
          </div>
          {trend && trend.some((m) => m.raised || m.resolved) ? (
            <TrendChart points={trend} />
          ) : (
            <EmptyState icon={<TrendingUp size={34} />} title="No trend yet" text="Not enough dated cases to draw a 6-month trend." />
          )}
        </div>

        <div className="card">
          <div className="card-head">
            <div><h2>Open by level</h2><p className="sub">Where the open caseload is sitting right now.</p></div>
            <a className="link-more" href="/grievances" onClick={kpiLink({})}>View all <ArrowUpRight size={13} style={{ verticalAlign: '-2px' }} aria-hidden="true" /></a>
          </div>
          {t.open === 0 ? (
            <EmptyState icon={<PartyPopper size={34} />} title="Nothing open" text="No open grievances at the moment." />
          ) : (
            <DonutChart centreLabel="open" items={levelItems} />
          )}
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Created vs resolved</h2>
          <p className="sub">Grievances created vs resolved per month (last 6 months, IST).{trendNote ? ` ${trendNote}` : ''}</p>
          {trend && trend.some((m) => m.raised || m.resolved) ? (
            <GroupedBars items={(trend || []).map((m) => ({ label: m.label, created: m.raised, resolved: m.resolved }))} />
          ) : (
            <EmptyState icon={<BarChart3 size={34} />} title="No cases yet" text="Nothing raised or resolved in the last 6 months." />
          )}
        </div>

        <div className="card">
          <h2>SLA compliance</h2>
          <p className="sub">Handled cases resolved inside their SLA window (from the officer breach table).</p>
          <ComplianceGauge compliance={compliance} handled={handledTotal} breached={t.breached} />
          <p className="muted" style={{ marginBottom: 0 }}>
            {compliance == null
              ? 'No grievance has been handled yet, so there is no compliance figure to show.'
              : `${handledTotal} handled case${handledTotal === 1 ? '' : 's'} · avg resolution ${data.avg_resolution_time_working_days ?? '—'} working days (pause-adjusted).`}
          </p>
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
          <h2>Raised by month, by level</h2>
          <p className="sub">Each month’s raised cases, stacked by the level they sit at now.{trendNote ? ` ${trendNote}` : ''}</p>
          {trend && trend.some((m) => m.raised) ? (
            <StackedBars items={stackedItems} />
          ) : (
            <EmptyState icon={<BarChart3 size={34} />} title="No cases yet" text="Nothing raised in the last 6 months." />
          )}
        </div>

        <div className="card">
          <h2>Average resolution time</h2>
          <p className="sub">Mean working days from SLA start to resolution (pause-adjusted, on the SLA calendar).</p>
          <div style={{ fontSize: 34, fontWeight: 800, letterSpacing: '-.5px' }}>
            {data.avg_resolution_time_working_days ?? '—'}
            {data.avg_resolution_time_working_days != null && <span style={{ fontSize: 16, fontWeight: 600, color: 'var(--muted)' }}> working days</span>}
          </div>
          <p className="muted">Sundays, 2nd &amp; 4th Saturdays and holidays are skipped, and time spent awaiting a contractor reply does not count.</p>
          <div style={{ marginTop: 14 }}>
            <div className="progress-row" style={{ marginBottom: 6 }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, width: 150 }}>SLA compliance</span>
              <div className="progress" style={{ flex: 1 }}><i className={compliance != null && compliance >= 90 ? 'green' : compliance != null && compliance >= 70 ? 'amber' : 'red'} style={{ width: `${compliance ?? 0}%` }} /></div>
              <span className="pct">{compliance == null ? '—' : `${compliance}%`}</span>
            </div>
            <p className="muted" style={{ margin: 0 }}>Handled cases resolved inside their SLA window (from the officer breach table).</p>
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Breach rate per officer</h2>
          <p className="sub">{data.breach_rate_definition || 'Breached ÷ handled, in percent. Green means a clean record — officers at 0% show a short green segment, not an empty track.'}</p>
          <BarList items={breachItems} />
          <div className="legend" aria-label="Breach rate legend">
            <span><i className="swatch red" aria-hidden="true" />Red — breached % (officers with at least one breach)</span>
            <span><i className="swatch green" aria-hidden="true" />Green — 0%, clean record, no breaches</span>
          </div>
        </div>

        {showPodium ? (
          <div className="card">
            <h2>Top officers by resolution</h2>
            <p className="sub">Most cases resolved / closed, ties broken by the lowest breach rate.</p>
            <Podium officers={rankedOfficers} />
          </div>
        ) : (
          <div className="card">
            <h2>Officer performance</h2>
            <p className="sub">Cases resolved vs handled per officer, with breach rate.</p>
            <OfficerComparison officers={data.breach_rate_per_officer} />
          </div>
        )}
      </div>

      <div className="grid-2">
        {showPodium && (
          <div className="card">
            <h2>Officer performance</h2>
            <p className="sub">Cases resolved vs handled per officer, with breach rate.</p>
            <OfficerComparison officers={data.breach_rate_per_officer} />
          </div>
        )}
        <div className="card">
          <h2>Recent activity</h2>
          <p className="sub">Latest status changes, escalations and breaches on your cases.</p>
          <ActivityTimeline items={activity} />
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <div><h2>Oldest open grievances</h2><p className="sub">The five cases waiting longest — oldest first.</p></div>
          <a className="link-more" href="/grievances" onClick={kpiLink({})}>View all <ArrowUpRight size={13} style={{ verticalAlign: '-2px' }} aria-hidden="true" /></a>
        </div>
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
