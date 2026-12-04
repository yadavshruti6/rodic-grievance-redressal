import { useState, useEffect, useRef } from 'react';
import {
  Paperclip, FileText, Image as ImageIcon, Download, Eye, Pause,
  CalendarDays, AlertTriangle, CheckCircle2, Clock3, Info,
} from 'lucide-react';
import { CATEGORIES, fmtDay, fmtDate } from './api.js';

export function StatusBadge({ status }) {
  const cls = 'b-' + String(status || '').toLowerCase().replace(/ /g, '-');
  return <span className={`badge ${cls}`}>{status}</span>;
}

export function LevelBadge({ level, breached }) {
  if (breached) return <span className="badge b-breached">Breached</span>;
  return <span className={`badge b-l${level}`}>Level {level}</span>;
}

export function Spinner({ label }) {
  return (
    <div className="loading">
      <span className="spinner" aria-hidden="true" />
      <span>{label || 'Loading…'}</span>
    </div>
  );
}

export function EmptyState({ icon, title, text, action }) {
  return (
    <div className="empty">
      <div className="big" aria-hidden="true">{icon || '📭'}</div>
      <h3>{title}</h3>
      <p className="muted" style={{ margin: '4px 0 0' }}>{text}</p>
      {action}
    </div>
  );
}

/**
 * Focus management for the app's in-app dialogs (100/100 polish).
 *
 * The delete-confirm (Admin) and image-preview (GrievanceDetail)
 * dialogs used to open with focus still on the page behind them: a
 * keyboard user had to Tab through the whole page to reach the dialog,
 * Escape did nothing, and closing dropped focus nowhere in particular.
 *
 * useModalFocus(open, onClose) returns a ref for the dialog element.
 * While open it: focuses the dialog itself (the element needs
 * tabIndex={-1}), traps Tab inside it, closes on Escape, and returns
 * focus to whatever had it before the dialog opened. The onClose
 * callback is read through a ref so the effect does not re-run (and
 * yank focus back) on every parent render.
 */
export function useModalFocus(open, onClose) {
  const ref = useRef(null);
  const previouslyFocused = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    previouslyFocused.current = document.activeElement;
    const node = ref.current;
    node?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current?.();
        return;
      }
      if (e.key !== 'Tab' || !node) return;
      const list = Array.from(
        node.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
      ).filter((el) => !el.disabled);
      if (list.length === 0) { e.preventDefault(); return; }
      const first = list[0];
      const last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      const prev = previouslyFocused.current;
      if (prev && typeof prev.focus === 'function') prev.focus();
    };
  }, [open]);
  return ref;
}

/** Horizontal bar list: [{label, value, max, tone}] */
export function BarList({ items }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="chart">
      {items.map((i) => (
        <div className="bar-row" key={i.label}>
          <span className="bar-label" title={i.label}>{i.label}</span>
          <div className="bar-track">
            <div
              className={`bar-fill ${i.tone || ''}`}
              // Defect 12: a 0% green bar used to render as width 0 — an empty
              // grey track — while the legend said "green means a clean
              // record". A clean record now always shows a short green
              // segment, so the legend and the rendering agree.
              style={{
                width: `${Math.round((100 * i.value) / max)}%`,
                minWidth: i.value === 0 && i.tone === 'green' ? 10 : 0,
              }}
              title={i.value === 0 && i.tone === 'green' ? '0% — clean record, no breaches' : undefined}
            />
          </div>
          <span className="bar-val">{i.value}</span>
        </div>
      ))}
      {items.length === 0 && <p className="muted">No data yet.</p>}
    </div>
  );
}

/** Vertical ageing buckets: [{label, value, hot}] */
export function BucketChart({ buckets }) {
  const max = Math.max(1, ...buckets.map((b) => b.value));
  return (
    <div className="buckets">
      {buckets.map((b) => (
        <div className="bucket" key={b.label}>
          <span className="count">{b.value}</span>
          <div
            className={`bar${b.hot ? ' hot' : ''}`}
            // Defect 11: the old 130px scale overflowed the fixed 150px
            // `.buckets` container (130px bar + count + label ≈ 172px), so
            // the default flex-shrink compressed the tallest bar(s) toward
            // the others and 3 / 2 / 1 looked near-identical. Scale to
            // 96px so count + bar + label fit, and never shrink the bar:
            // max count = full height, the rest exactly proportional.
            style={{ height: `${b.value === 0 ? 2 : Math.max(8, Math.round((96 * b.value) / max))}px` }}
            title={`${b.label}: ${b.value} grievance${b.value === 1 ? '' : 's'}`}
          />
          <span className="lbl">{b.label}</span>
        </div>
      ))}
    </div>
  );
}

/** SLA countdown cell: working days left to the resolve deadline.
 * Uses the server-computed `sla_working_days_remaining` (working days,
 * holidays + weekends skipped — same calendar as the deadline itself).
 * Before that field exists on the backend it falls back to a calendar-day
 * countdown from the deadline, labelled as such in the title. */
export function SlaCountdown({ g }) {
  if (!g) return '—';
  if (g.status === 'Resolved' || g.status === 'Closed') return <span className="sla-cell">—</span>;
  if (g.breached) {
    return <span className="sla-cell bad"><span className="dot" aria-hidden="true" />Overdue</span>;
  }
  const wd = g.sla_working_days_remaining;
  if (typeof wd === 'number') {
    if (wd === 0) {
      return <span className="sla-cell warn"><span className="dot" aria-hidden="true" />Due today</span>;
    }
    const cls = wd <= 3 ? 'warn' : 'ok';
    return <span className={`sla-cell ${cls}`}><span className="dot" aria-hidden="true" />{wd} wd left</span>;
  }
  const days = g.resolve_deadline
    ? Math.ceil((new Date(g.resolve_deadline).getTime() - Date.now()) / 86400000)
    : null;
  if (days == null) return <span className="sla-cell">—</span>;
  if (days <= 0) {
    return <span className="sla-cell warn"><span className="dot" aria-hidden="true" />Due today</span>;
  }
  return (
    <span className="sla-cell ok" title="Calendar days to the resolve deadline">
      <span className="dot" aria-hidden="true" />{days}d left
    </span>
  );
}

const DONUT_TONES = {
  accent: '#f47721',
  highlight: '#ff923d',
  // 100/100 polish: the charcoal slice was a literal #17191f in both
  // themes — 1.29:1 on a dark card, nearly invisible. It now follows
  // the --chart-dark token (light grey in dark mode, 7.3:1).
  charcoal: 'var(--chart-dark)',
  soft: '#ff923d',
  grey: '#b5bbc6',
  amber: '#f5a623',
  green: '#20b981',
  red: '#ef5350',
  blue: '#438bff',
};

/** Donut chart (pure SVG, no dependency): [{label, value, tone}].
 * Centre shows the total; the legend lists every slice with its
 * count and share. Zero-value slices are omitted from the ring but
 * still listed in the legend.
 * `centre` overrides the centre text — the mockup's "By Category"
 * donut shows the largest slice's share (e.g. "42%") there. */
export function DonutChart({ items, centreLabel, centre }) {
  const total = items.reduce((s, i) => s + (i.value || 0), 0);
  const R = 70;
  const C = 2 * Math.PI * R;
  let acc = 0;
  const segments = items
    .filter((i) => (i.value || 0) > 0)
    .map((i) => {
      const frac = total ? i.value / total : 0;
      const seg = { ...i, dash: frac * C, off: acc, pct: Math.round(frac * 100) };
      acc += frac * C;
      return seg;
    });
  return (
    <div className="donut-wrap">
      <svg viewBox="0 0 180 180" width="180" height="180" role="img" aria-label={`${centreLabel || 'Total'}: ${total}`}>
        <circle cx="90" cy="90" r={R} fill="none" stroke="var(--surface-3)" strokeWidth="22" />
        {segments.map((s) => (
          <circle
            key={s.label}
            cx="90" cy="90" r={R} fill="none"
            stroke={DONUT_TONES[s.tone] || 'var(--accent)'}
            strokeWidth="22"
            strokeDasharray={`${s.dash} ${C - s.dash}`}
            strokeDashoffset={-s.off}
            transform="rotate(-90 90 90)"
          />
        ))}
        <text x="90" y="88" textAnchor="middle" style={{ fill: 'var(--text)', fontSize: centre ? 26 : 30, fontWeight: 800 }}>
          {centre ? centre.value : total}
        </text>
        <text x="90" y="108" textAnchor="middle" style={{ fill: 'var(--muted)', fontSize: 12 }}>
          {centre ? centre.label : (centreLabel || 'open')}
        </text>
      </svg>
      <ul className="donut-legend">
        {items.map((i) => (
          <li key={i.label}>
            <span className="swatch" style={{ background: DONUT_TONES[i.tone] || 'var(--accent)' }} aria-hidden="true" />
            <span>{i.label}</span>
            <span className="pct">{total ? `${Math.round((100 * (i.value || 0)) / total)}%` : '—'}</span>
            <span className="val">{i.value || 0}</span>
          </li>
        ))}
        {items.length === 0 && <li className="muted">No data yet.</li>}
      </ul>
    </div>
  );
}

export function CategoryLabel({ category }) {
  return CATEGORIES[category] || category;
}

/* ============================================================
   UI-polish components (3 Dec 2026) — the reference patterns
   (Extrive / Ganapatih / Finanzo) adapted to grievance data.
   Every figure comes from props (real API data); nothing here
   invents numbers.
   ============================================================ */

/** Finanzo-style KPI card: icon chip + label + big number + hint.
 * `tone` colours the icon chip; `dark` renders the charcoal hero card.
 * When `onClick` is given the whole card is a keyboard-focusable button. */
export function KpiCard({ icon, label, value, hint, tone, dark, delta, deltaTone, onClick, ariaLabel }) {
  const inner = (
    <>
      <div className="kpi-top">
        <span className={`kpi-ico${tone ? ` tone-${tone}` : ''}`} aria-hidden="true">{icon}</span>
        {delta && <span className={`delta ${deltaTone || 'flat'}`}>{delta}</span>}
      </div>
      <div className="num">{value}</div>
      <div className="lbl">{label}</div>
      {hint && <div className="hint">{hint}</div>}
    </>
  );
  if (onClick) {
    return (
      <button type="button" className={`kpi-card${dark ? ' dark' : ''}`} onClick={onClick}
        aria-label={ariaLabel || label} style={{ textAlign: 'left', width: '100%' }}>
        {inner}
      </button>
    );
  }
  return <div className={`kpi-card${dark ? ' dark' : ''}`}>{inner}</div>;
}

/** Extrive-style alert banner: tinted, icon + text + one action. */
export function AlertBanner({ tone, icon, children, actionLabel, onAction }) {
  return (
    <div className={`alert-banner${tone === 'amber' ? ' amber' : ''}`} role="alert">
      <span className="ab-ico" aria-hidden="true">{icon}</span>
      <span>{children}</span>
      {actionLabel && (
        <button className="btn ghost small" type="button" onClick={onAction}>{actionLabel}</button>
      )}
    </div>
  );
}

/** The app's ONE gradient hero (Finanzo Main-Wallet pattern): SLA health. */
export function Hero({ icon, label, value, sub, stats }) {
  return (
    <div className="hero">
      {icon && <span className="hero-ico" aria-hidden="true">{icon}</span>}
      <div>
        <div className="hero-lbl">{label}</div>
        <div className="hero-num">{value}</div>
        {sub && <div className="hero-sub">{sub}</div>}
      </div>
      {stats?.length > 0 && (
        <div className="hero-stats">
          {stats.map((s) => (
            <div className="d" key={s.label}><b>{s.value}</b><span>{s.label}</span></div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Thin progress bar with an optional % label (Ganapatih pattern). */
export function ProgressBar({ value, tone, showPct }) {
  const pct = Math.max(0, Math.min(100, Math.round(value ?? 0)));
  return (
    <span className="progress-row">
      <span className="progress"><i className={tone || ''} style={{ width: `${pct}%` }} /></span>
      {showPct && <span className="pct">{pct}%</span>}
    </span>
  );
}

/** Deadline progress for one grievance: age ÷ (age + working days left).
 * Uses only server-computed fields; resolved/closed cases render '—'. */
export function DeadlineProgress({ g }) {
  if (!g || g.status === 'Resolved' || g.status === 'Closed') return '—';
  if (g.breached) {
    return (
      <span className="deadline-cell">
        <span className="d-date" style={{ color: 'var(--red-text)' }}>Overdue</span>
        <span className="progress"><i className="red" style={{ width: '100%' }} /></span>
      </span>
    );
  }
  const age = g.age_working_days;
  const left = g.sla_working_days_remaining;
  if (typeof age !== 'number' || typeof left !== 'number') return '—';
  const total = age + left;
  const pct = total > 0 ? Math.round((100 * age) / total) : 0;
  const tone = pct >= 80 ? 'red' : pct >= 55 ? 'amber' : '';
  return (
    <span className="deadline-cell">
      <span className="d-date">{pct}% of SLA used</span>
      <span className="progress"><i className={tone} style={{ width: `${pct}%` }} /></span>
    </span>
  );
}

/** Skeleton placeholders shown while the first load is in flight
 * (replaces the bare spinner on the dashboard / list pages). */
export function SkeletonCard({ lines = 3 }) {
  return (
    <div className="skeleton-card" aria-hidden="true">
      <div className="skeleton" style={{ height: 16, width: '42%', marginBottom: 12 }} />
      {Array.from({ length: lines }).map((_, i) => (
        <div key={i} className="skeleton" style={{ height: 12, width: `${88 - i * 9}%`, marginBottom: 8 }} />
      ))}
    </div>
  );
}

export function SkeletonGrid({ count = 4 }) {
  return (
    <div className="kpi-grid" aria-hidden="true">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="skeleton-card" style={{ marginBottom: 0, padding: '15px 16px' }}>
          <div className="skeleton" style={{ height: 36, width: 36, borderRadius: 10, marginBottom: 10 }} />
          <div className="skeleton" style={{ height: 24, width: '55%', marginBottom: 8 }} />
          <div className="skeleton" style={{ height: 11, width: '80%' }} />
        </div>
      ))}
    </div>
  );
}

/** Hand-rolled SVG area/line chart (Finanzo pattern): two series —
 * raised (orange) and resolved (green) per month — with a hover
 * tooltip. Pure SVG, no chart library. `points`: [{label, raised, resolved}]. */
export function TrendChart({ points }) {
  const [hover, setHover] = useState(null);
  const W = 640; const H = 200; const PAD = { l: 34, r: 12, t: 14, b: 26 };
  const max = Math.max(1, ...points.flatMap((p) => [p.raised, p.resolved]));
  const x = (i) => PAD.l + (i * (W - PAD.l - PAD.r)) / Math.max(1, points.length - 1);
  const y = (v) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / max);
  const line = (key) => points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ');
  const area = `${line('raised')} L${x(points.length - 1).toFixed(1)},${H - PAD.b} L${x(0).toFixed(1)},${H - PAD.b} Z`;
  const gridVals = [0, 0.5, 1].map((f) => Math.round(max * f));
  return (
    <div className="chart-wrap">
      <svg className="area-chart" viewBox={`0 0 ${W} ${H}`} role="img"
        aria-label={`Grievances raised vs resolved per month: ${points.map((p) => `${p.label} ${p.raised} raised, ${p.resolved} resolved`).join('; ')}`}>
        <defs>
          <linearGradient id="trend-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f47721" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#f47721" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {gridVals.map((v) => (
          <g key={v}>
            <line className="grid-line" x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} />
            <text className="axis-lbl" x={PAD.l - 8} y={y(v) + 4} textAnchor="end">{v}</text>
          </g>
        ))}
        <path d={area} fill="url(#trend-fill)" />
        <path d={line('raised')} fill="none" stroke="#f47721" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        <path d={line('resolved')} fill="none" stroke="#20b981" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        {points.map((p, i) => (
          <g key={p.label}>
            <circle cx={x(i)} cy={y(p.raised)} r={hover === i ? 5 : 3.5} fill="#fff" stroke="var(--accent)" strokeWidth="2" />
            <circle cx={x(i)} cy={y(p.resolved)} r={hover === i ? 5 : 3.5} fill="#fff" stroke="var(--muted)" strokeWidth="2" />
            <rect x={x(i) - (W / points.length / 2)} y={PAD.t} width={W / points.length} height={H - PAD.t - PAD.b}
              fill="transparent" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />
            <text className="axis-lbl" x={x(i)} y={H - 8} textAnchor="middle">{p.label}</text>
          </g>
        ))}
      </svg>
      {hover != null && (
        <div className="chart-tip" style={{ left: `${(x(hover) / W) * 100}%`, top: `${(y(Math.max(points[hover].raised, points[hover].resolved)) / H) * 100}%` }}>
          <b>{points[hover].label}</b><br />
          <span style={{ color: '#ff923d' }}>● Raised: {points[hover].raised}</span><br />
          <span style={{ color: '#4cd6a0' }}>● Resolved: {points[hover].resolved}</span>
        </div>
      )}
      <div className="legend" aria-label="Trend legend">
        <span><i className="swatch" style={{ background: '#f47721' }} aria-hidden="true" />Raised</span>
        <span><i className="swatch" style={{ background: '#20b981' }} aria-hidden="true" />Resolved</span>
      </div>
    </div>
  );
}

/** Stacked bars (Extrive pattern): one column per month, segments
 * stacked by level. `items`: [{label, segments: [{value, color, label}]}].
 * Hovering a column shows the segment breakdown in a tooltip. */
// 100/100 polish: Level 3 was a literal #17191f in both themes — on a
// dark card that is 1.29:1, nearly invisible. It now follows the
// --chart-dark token (light grey in dark mode, 7.3:1 on the card).
const STACK_COLORS = { 1: '#f47721', 2: '#ff923d', 3: 'var(--chart-dark)' };
export function StackedBars({ items }) {
  const [hover, setHover] = useState(null);
  const max = Math.max(1, ...items.map((c) => c.segments.reduce((s, g) => s + g.value, 0)));
  return (
    <div className="chart-wrap">
      <div className="stacked">
        {items.map((c, i) => {
          const total = c.segments.reduce((s, g) => s + g.value, 0);
          return (
            <div className="col" key={c.label}
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <span className="count">{total}</span>
              <div className="stack" style={{ height: `${total === 0 ? 2 : Math.max(10, Math.round((110 * total) / max))}px` }}
                title={c.segments.map((s) => `${s.label}: ${s.value}`).join(', ')}>
                {c.segments.map((s) => (
                  <i key={s.label} style={{ height: `${total ? (100 * s.value) / total : 0}%`, background: STACK_COLORS[s.level] || s.color || 'var(--accent)' }} />
                ))}
              </div>
              <span className="lbl">{c.label}</span>
            </div>
          );
        })}
      </div>
      {hover != null && (
        <div className="chart-tip" style={{ left: `${((hover + 0.5) / items.length) * 100}%`, top: '6px' }}>
          <b>{items[hover].label}</b><br />
          {items[hover].segments.map((s) => (
            <span key={s.label} style={{ display: 'block' }}>{s.label}: {s.value}</span>
          ))}
        </div>
      )}
      <div className="legend" aria-label="Stacked bar legend">
        <span><i className="swatch" style={{ background: 'var(--accent)' }} aria-hidden="true" />Level 1</span>
        <span><i className="swatch" style={{ background: 'var(--accent-light)' }} aria-hidden="true" />Level 2</span>
        <span><i className="swatch" style={{ background: 'var(--chart-dark)' }} aria-hidden="true" />Level 3</span>
      </div>
    </div>
  );
}

/** Podium (Extrive top-performers pattern): top 3 officers by resolved
 * cases (ties broken by lowest breach rate). `officers` are already
 * ranked; empty ranks render as '—'. */
export function Podium({ officers }) {
  const [first, second, third] = [officers[0], officers[1], officers[2]];
  const initials = (name) => String(name || '?').split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const place = (o, rank, cls) => (
    <div className={`place ${cls}`} key={rank}>
      <span className="avatar" aria-hidden="true">{o ? initials(o.officer) : '—'}</span>
      <div className="who">{o ? o.officer : '—'}</div>
      <div className="bar">
        <span>{rank === 1 ? '1st' : rank === 2 ? '2nd' : '3rd'}</span>
        <small>{o ? `${o.resolved} resolved` : 'no data'}</small>
      </div>
      <div className="stat-line">{o ? `${o.handled} handled · ${o.rate}% breached` : ''}</div>
    </div>
  );
  return (
    <div className="podium">
      {place(second, 2, 'second')}
      {place(first, 1, 'first')}
      {place(third, 3, 'third')}
    </div>
  );
}

/** Grouped bars (mockup "Monthly Performance" pattern): per month, one
 * orange "Created" bar and one charcoal "Resolved" bar side by side.
 * `items`: [{label, created, resolved}]. Hovering a month shows both
 * counts in a tooltip. */
export function GroupedBars({ items }) {
  const [hover, setHover] = useState(null);
  const max = Math.max(1, ...items.flatMap((m) => [m.created, m.resolved]));
  return (
    <div className="chart-wrap">
      <div className="stacked">
        {items.map((m, i) => {
          const total = m.created + m.resolved;
          return (
            <div className="col" key={m.label}
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <span className="count">{total}</span>
              <div style={{ display: 'flex', gap: 3, alignItems: 'flex-end', height: 110, flexShrink: 0 }}>
                <i title={`Created: ${m.created}`} style={{ display: 'block', width: 22, height: `${m.created === 0 ? 2 : Math.max(4, Math.round((110 * m.created) / max))}px`, background: 'var(--accent)', borderRadius: '4px 4px 0 0' }} />
                <i title={`Resolved: ${m.resolved}`} style={{ display: 'block', width: 22, height: `${m.resolved === 0 ? 2 : Math.max(4, Math.round((110 * m.resolved) / max))}px`, background: '#20b981', borderRadius: '4px 4px 0 0' }} />
              </div>
              <span className="lbl">{m.label}</span>
            </div>
          );
        })}
      </div>
      {hover != null && (
        <div className="chart-tip" style={{ left: `${((hover + 0.5) / items.length) * 100}%`, top: '6px' }}>
          <b>{items[hover].label}</b><br />
          <span style={{ color: '#ff923d' }}>● Created: {items[hover].created}</span><br />
          <span>● Resolved: {items[hover].resolved}</span>
        </div>
      )}
      <div className="legend" aria-label="Monthly performance legend">
        <span><i className="swatch" style={{ background: 'var(--accent)' }} aria-hidden="true" />Created</span>
        <span><i className="swatch" style={{ background: '#20b981' }} aria-hidden="true" />Resolved</span>
      </div>
    </div>
  );
}

/** Activity feed (Finanzo recent-activities pattern): icon + text + time. */
export function ActivityFeed({ items }) {
  if (!items?.length) return <p className="muted">No recent activity.</p>;
  return (
    <ul className="feed">
      {items.map((it, i) => (
        <li key={it.id || i}>
          <span className={`feed-ico${it.tone ? ` tone-${it.tone}` : ''}`} aria-hidden="true">{it.icon}</span>
          <div className="feed-body">
            <div>{it.title}</div>
            {it.time && <div className="feed-time">{it.time}</div>}
          </div>
        </li>
      ))}
    </ul>
  );
}

/* ============================================================
   UI-polish pass 2 components — every figure comes from props
   (real API data); nothing here invents numbers. Charts are
   hand-rolled SVG/CSS; no chart library.
   ============================================================ */

/** SLA calendar rule (mirrors the backend working-day calendar for
 * DISPLAY only — the authoritative counts always come from the
 * server fields on the grievance): Sundays and 2nd / 4th Saturdays
 * are skipped, plus any holiday dates passed in. */
export function isSlaWorkingDay(d, holidaySet) {
  const day = d.getDay();
  if (day === 0) return false; // Sunday
  if (day === 6) {
    // 2nd / 4th Saturday: which Saturday of the month is this?
    const saturdayNo = Math.floor((d.getDate() - 1) / 7) + 1;
    if (saturdayNo === 2 || saturdayNo === 4) return false;
  }
  if (holidaySet) {
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (holidaySet.has(key)) return false;
  }
  return true;
}

/** IST calendar date (YYYY-MM-DD) of an ISO timestamp or Date.
 * Slicing an ISO string takes the UTC date, which is the previous day
 * for IST-midnight timestamps (e.g. SLA start 2026-12-03T00:00 IST =
 * 2026-12-02T18:30Z) — the strip used to start a day early. */
export function istDateKey(iso) {
  if (!iso) return '';
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}

/** Working days from `startIso` to `endIso` inclusive (IST calendar
 * dates), as [{ date, day }] — display strip only. All arithmetic is
 * on UTC-midnight calendar dates so the result does not depend on the
 * viewer's local timezone. */
export function workingDayStrip(startIso, endIso, holidaySet) {
  if (!startIso || !endIso) return [];
  const [sy, sm, sd] = istDateKey(startIso).split('-').map(Number);
  const [ey, em, ed] = istDateKey(endIso).split('-').map(Number);
  if ([sy, sm, sd, ey, em, ed].some((n) => !n)) return [];
  const out = [];
  let cur = Date.UTC(sy, sm - 1, sd);
  const end = Date.UTC(ey, em - 1, ed);
  if (end < cur) return [];
  while (cur <= end) {
    const d = new Date(cur);
    // Same SLA rule as isSlaWorkingDay, on UTC calendar fields.
    const day = d.getUTCDay();
    let working = day !== 0;
    if (working && day === 6) {
      const saturdayNo = Math.floor((d.getUTCDate() - 1) / 7) + 1;
      working = saturdayNo !== 2 && saturdayNo !== 4;
    }
    if (working && holidaySet) {
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      working = !holidaySet.has(key);
    }
    if (working) out.push({ date: d, day: d.getUTCDate() });
    cur += 86400000;
    if (out.length > 400) break; // sanity cap — a strip never needs more
  }
  return out;
}

const sameDayIST = (a, b) => a && b && istDateKey(a) === istDateKey(b);

/**
 * SLA visualisation: original vs current deadline, remaining working
 * days, SLA progress bar, overdue / paused indicators, total paused
 * duration, and a working-day calendar strip. All counts come from the
 * server-computed fields on `g`; the strip is a display aid only.
 */
export function SlaVisual({ g }) {
  if (!g) return null;
  const resolved = g.status === 'Resolved' || g.status === 'Closed';
  const pausedDays = g.total_paused_working_days || 0;
  const currentlyPaused = !!g.pause_start_date || !!g.paused_at;
  const age = g.age_working_days;
  const left = g.sla_working_days_remaining;
  const slaUsed = (typeof age === 'number' && typeof left === 'number' && (age + left) > 0)
    ? Math.round((100 * age) / (age + left)) : null;
  const moved = g.original_resolve_deadline && g.resolve_deadline !== g.original_resolve_deadline;
  const days = workingDayStrip(g.sla_start_date || g.submitted_at, g.resolve_deadline);
  const todayKey = istDateKey(new Date());
  const pauseStartKey = g.pause_start_date ? istDateKey(g.pause_start_date) : null;
  const MAX_CELLS = 28;
  const shown = days.slice(0, MAX_CELLS);
  const tone = g.breached ? 'red' : slaUsed != null && slaUsed >= 80 ? 'red' : slaUsed != null && slaUsed >= 55 ? 'amber' : 'green';
  return (
    <div className="sla-visual chart-anim">
      <div className="sla-deadline-compare">
        <div className="dl-box">
          <div className="dl-lbl">Original deadline</div>
          <div className="dl-date">{fmtDay(g.original_resolve_deadline)}</div>
          <div className="dl-note">Set when the grievance was raised.</div>
        </div>
        <div className="dl-box current">
          <div className="dl-lbl">Current deadline</div>
          <div className="dl-date">{fmtDay(g.resolve_deadline)}</div>
          <div className="dl-note">
            {moved
              ? (pausedDays > 0 ? `Moved by ${pausedDays} paused working day${pausedDays === 1 ? '' : 's'}.` : 'Moved — deadline was reset (e.g. reopened), not by a pause.')
              : 'Unchanged from the original.'}
          </div>
        </div>
      </div>
      {!resolved && slaUsed != null && (
        <div>
          <ProgressBar value={slaUsed} tone={tone} showPct />
          <div className="muted" style={{ marginTop: 4 }}>{slaUsed}% of the resolve window used</div>
        </div>
      )}
      <div className="sla-meta">
        {g.breached
          ? <span className="chip overdue"><AlertTriangle size={12} aria-hidden="true" /> Overdue — past the resolve deadline</span>
          : resolved
            ? <span className="chip ontrack"><CheckCircle2 size={12} aria-hidden="true" /> Resolved — no live deadline</span>
            : <span className="chip ontrack"><Clock3 size={12} aria-hidden="true" /> {typeof left === 'number' ? `${left} working day${left === 1 ? '' : 's'} left` : 'Deadline open'}</span>}
        {currentlyPaused && <span className="chip paused"><Pause size={12} aria-hidden="true" /> Clock paused now{pauseStartKey ? ` — since ${fmtDay(g.pause_start_date)}` : ''}</span>}
        {pausedDays > 0 && <span className="chip">Total paused: {pausedDays} working day{pausedDays === 1 ? '' : 's'}</span>}
        {typeof age === 'number' && <span className="chip">Age: {age} working days</span>}
      </div>
      {shown.length > 0 && (
        <div>
          <div className="wd-cal" role="img" aria-label={`Working-day calendar from SLA start to the current deadline: ${shown.length} working days shown`}>
            {shown.map(({ date, day }) => {
              const key = date.toISOString().slice(0, 10); // strip dates are UTC-midnight calendar dates
              const isToday = key === todayKey;
              const isPaused = currentlyPaused && pauseStartKey && key >= pauseStartKey && key <= todayKey;
              const cls = g.breached && key < todayKey ? 'overdue'
                : isPaused ? 'paused'
                : isToday ? 'today'
                : key < todayKey ? 'used' : 'future';
              return <span key={date.toISOString()} className={`wd-day ${cls}`} title={fmtDay(date)}>{day}</span>;
            })}
            {days.length > MAX_CELLS && <span className="wd-more">+{days.length - MAX_CELLS} more working days</span>}
          </div>
          <div className="wd-legend" style={{ marginTop: 8 }}>
            <span><i className="swatch" style={{ background: 'var(--green-bg)', border: '1px solid var(--green)' }} aria-hidden="true" />Used</span>
            <span><i className="swatch" style={{ background: 'var(--accent-soft)', border: '1px solid var(--accent)' }} aria-hidden="true" />Today</span>
            <span><i className="swatch" style={{ background: 'var(--amber-bg)', border: '1px solid var(--amber)' }} aria-hidden="true" />Paused</span>
            <span><i className="swatch" style={{ background: 'var(--surface-2)', border: '1px solid var(--line)' }} aria-hidden="true" />Upcoming</span>
          </div>
          <p className="muted" style={{ margin: '6px 0 0' }}>Working days on the SLA calendar — Sundays, 2nd &amp; 4th Saturdays and holidays are skipped.</p>
        </div>
      )}
    </div>
  );
}

/**
 * Escalation journey graphic: L1 → L2 → L3 → Breached. Each stage
 * shows its state (completed / current / pending), the assigned
 * officer where known, the escalation timestamp from the audit trail,
 * and the deadline that applies at that stage. Only the CURRENT
 * level's deadline is a stored date (the grievance's resolve
 * deadline); completed stages show when they were escalated, and
 * pending stages note the window the rules give them (7 working days
 * at L1, 5 at L2/L3).
 */
export function EscalationJourney({ g, audit }) {
  if (!g) return null;
  const escalations = (audit || []).filter((a) => a.action === 'escalate' && a.field === 'level');
  const escRow = (lvl) => escalations.find((a) => Number(a.new_value) === lvl);
  const stages = [
    { lvl: 1, name: 'Level 1 — Package Engineer', window: '7 working days from SLA start' },
    { lvl: 2, name: 'Level 2 — Project Director', window: '5 working days from escalation' },
    { lvl: 3, name: 'Level 3 — Chief Engineer', window: '5 working days from escalation' },
  ];
  const stageState = (lvl) => {
    if (escRow(lvl)) return 'done';
    if (g.level === lvl) return 'current';
    if (g.level > lvl) return 'done';
    return 'todo';
  };
  return (
    <div className="esc-journey">
      {stages.map(({ lvl, name, window }) => {
        const state = stageState(lvl);
        const row = escRow(lvl);
        const isCurrent = state === 'current';
        return (
          <div key={lvl} className={`esc-stage ${state} ${isCurrent && g.breached ? 'breached' : ''}`}>
            <span className="esc-dot" aria-hidden="true">{state === 'done' ? '✓' : `L${lvl}`}</span>
            <div className="esc-body">
              <b>{name}</b>
              <div className="esc-meta">
                {state === 'done' && row
                  ? <>Escalated {fmtDate(row.created_at)}{row.actor_name ? ` · ${row.actor_name}` : ''}</>
                  : state === 'done'
                    ? 'Reached at submission or by an earlier escalation.'
                    : isCurrent
                      ? <>{g.current_officer_name ? `Assigned: ${g.current_officer_name} · ` : ''}Deadline {fmtDay(g.resolve_deadline)} · {window}</>
                      : `Not reached yet · ${window}`}
              </div>
            </div>
            <span className="esc-state">{state === 'done' ? 'Completed' : isCurrent ? (g.breached ? 'Breached' : 'Current') : 'Pending'}</span>
          </div>
        );
      })}
      <div className={`esc-stage ${g.breached ? 'breached' : 'todo'}`}>
        <span className="esc-dot" aria-hidden="true">{g.breached ? '!' : '×'}</span>
        <div className="esc-body">
          <b>Breached</b>
          <div className="esc-meta">
            {g.breached
              ? 'Past the resolve deadline at the current level — escalated automatically and flagged for an officer today.'
              : 'No breach — the grievance is still inside its resolve deadline.'}
          </div>
        </div>
        <span className="esc-state">{g.breached ? 'Breached' : 'Not breached'}</span>
      </div>
    </div>
  );
}

/** Officer performance comparison: resolved cases (bar) + handled /
 * breached counts, ranked by resolved. `officers`: [{officer,
 * handled, handled_resolved_closed, breached, rate}]. */
export function OfficerComparison({ officers }) {
  const rows = [...(officers || [])]
    .map((o) => ({ ...o, resolved: o.handled_resolved_closed || 0 }))
    .sort((a, b) => (b.resolved - a.resolved) || (a.rate - b.rate));
  if (rows.length === 0) return <p className="muted">No officer data yet.</p>;
  const max = Math.max(1, ...rows.map((o) => o.resolved));
  const initials = (name) => String(name || '?').split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  return (
    <div className="officer-compare chart-anim">
      {rows.map((o) => (
        <div className="officer-row" key={o.officer}>
          <span className="officer-name" title={o.officer}>
            <span className="avatar-sm" aria-hidden="true">{initials(o.officer)}</span>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.officer}</span>
          </span>
          <span className="progress"><i className={o.rate > 0 ? 'red' : 'green'} style={{ width: `${Math.round((100 * o.resolved) / max)}%`, minWidth: o.resolved === 0 ? 0 : 8 }} /></span>
          <span className="officer-stats">{o.resolved} resolved · {o.handled || 0} handled · {o.rate}% breached</span>
        </div>
      ))}
      <p className="muted" style={{ margin: 0 }}>Bar length = cases resolved / closed. Green = clean record (0% breached); red = at least one breach.</p>
    </div>
  );
}

/** Contractor satisfaction summary from REAL ratings only.
 * `ratings`: array of numbers 1–5. Shows "—" when none exist. */
export function RatingSummary({ ratings }) {
  const list = (ratings || []).filter((v) => typeof v === 'number');
  if (list.length === 0) {
    return <p className="muted" style={{ margin: 0 }}>No contractor ratings yet — satisfaction shows “—” until a contractor rates a closed grievance.</p>;
  }
  const avg = (list.reduce((s, v) => s + v, 0) / list.length);
  const dist = [5, 4, 3, 2, 1].map((star) => ({ star, count: list.filter((v) => v === star).length }));
  const max = Math.max(1, ...dist.map((d) => d.count));
  return (
    <div>
      <div className="rating-summary">
        <span className="big-num">{avg.toFixed(1)}</span>
        <span>
          <span className="stars" aria-label={`Average rating ${avg.toFixed(1)} out of 5`}>
            {[1, 2, 3, 4, 5].map((n) => (
              <span key={n} className={n <= Math.round(avg) ? '' : 'off'} aria-hidden="true">★</span>
            ))}
          </span>
          <div className="muted">out of 5 · from {list.length} contractor rating{list.length === 1 ? '' : 's'}</div>
        </span>
      </div>
      <div className="chart" style={{ marginTop: 12 }}>
        {dist.map((d) => (
          <div className="bar-row" key={d.star}>
            <span className="bar-label">{d.star} ★</span>
            <div className="bar-track"><div className="bar-fill" style={{ width: `${Math.round((100 * d.count) / max)}%`, minWidth: d.count === 0 ? 0 : 6 }} /></div>
            <span className="bar-val">{d.count}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** SLA compliance gauge (SVG ring): handled cases resolved inside
 * their SLA window. null compliance renders "—", never a fake 100%. */
export function ComplianceGauge({ compliance, handled, breached }) {
  const R = 52;
  const C = 2 * Math.PI * R;
  const pct = compliance == null ? 0 : Math.max(0, Math.min(100, compliance));
  const tone = compliance == null ? 'var(--faint)' : compliance >= 90 ? '#20b981' : compliance >= 70 ? '#f5a623' : '#ef5350';
  return (
    <div className="donut-wrap chart-anim">
      <svg viewBox="0 0 140 140" width="140" height="140" role="img"
        aria-label={compliance == null ? 'SLA compliance: no handled cases yet' : `SLA compliance ${compliance}%`}>
        <circle cx="70" cy="70" r={R} fill="none" stroke="var(--surface-3)" strokeWidth="13" />
        <circle cx="70" cy="70" r={R} fill="none" stroke={tone} strokeWidth="13" strokeLinecap="round"
          strokeDasharray={`${(pct / 100) * C} ${C}`} transform="rotate(-90 70 70)" />
        <text x="70" y="68" textAnchor="middle" style={{ fill: 'var(--text)', fontSize: 24, fontWeight: 700 }}>
          {compliance == null ? '—' : `${compliance}%`}
        </text>
        <text x="70" y="86" textAnchor="middle" style={{ fill: 'var(--muted)', fontSize: 11 }}>compliance</text>
      </svg>
      <ul className="donut-legend">
        <li><span className="swatch" style={{ background: '#20b981' }} aria-hidden="true" /><span>Within SLA</span><span className="val">{handled != null && breached != null ? handled - breached : '—'}</span></li>
        <li><span className="swatch" style={{ background: '#ef5350' }} aria-hidden="true" /><span>Breached</span><span className="val">{breached ?? '—'}</span></li>
        <li><span className="swatch" style={{ background: 'var(--surface-3)' }} aria-hidden="true" /><span>Handled</span><span className="val">{handled ?? '—'}</span></li>
      </ul>
    </div>
  );
}

/**
 * Interactive month calendar on the SLA calendar: weekends (Sundays +
 * 2nd / 4th Saturdays) are muted, holidays from the API are red, today
 * is outlined. `holidays`: [{day: 'YYYY-MM-DD', label}].
 */
export function WorkingDayCalendar({ holidays, initialDate }) {
  const start = initialDate ? new Date(initialDate) : new Date();
  const [view, setView] = useState({ y: start.getFullYear(), m: start.getMonth() });
  const holidayMap = new Map((holidays || []).map((h) => [String(h.day).slice(0, 10), h.label]));
  const today = new Date();
  const first = new Date(view.y, view.m, 1);
  const daysInMonth = new Date(view.y, view.m + 1, 0).getDate();
  const lead = first.getDay(); // 0 = Sunday
  const label = first.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const shift = (d) => {
    const n = new Date(view.y, view.m + d, 1);
    setView({ y: n.getFullYear(), m: n.getMonth() });
  };
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push(<span key={`e${i}`} className="hol-day empty" aria-hidden="true" />);
  for (let d = 1; d <= daysInMonth; d++) {
    const date = new Date(view.y, view.m, d);
    const key = `${view.y}-${String(view.m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const isHoliday = holidayMap.has(key);
    const isWeekend = !isSlaWorkingDay(date, null) && !isHoliday;
    const isToday = sameDayIST(date, today);
    cells.push(
      <span key={d} className={`hol-day${isHoliday ? ' holiday' : ''}${isWeekend ? ' weekend' : ''}${isToday ? ' today' : ''}`}
        title={isHoliday ? `${holidayMap.get(key)} — holiday, SLA clock skips it` : isWeekend ? 'Non-working day — SLA clock skips it' : 'Working day'}>
        {d}
      </span>,
    );
  }
  return (
    <div>
      <div className="hol-cal-head">
        <button className="btn ghost small" type="button" onClick={() => shift(-1)} aria-label="Previous month">← Prev</button>
        <b>{label}</b>
        <button className="btn ghost small" type="button" onClick={() => shift(1)} aria-label="Next month">Next →</button>
      </div>
      <div className="hol-cal" role="img" aria-label={`Working-day calendar for ${label}`}>
        {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => <span key={d} className="hol-dow">{d}</span>)}
        {cells}
      </div>
      <div className="wd-legend" style={{ marginTop: 10 }}>
        <span><i className="swatch" style={{ background: '#ef5350' }} aria-hidden="true" />Holiday (from the holiday list)</span>
        <span><i className="swatch" style={{ background: 'var(--surface-2)', border: '1px solid var(--line)' }} aria-hidden="true" />Weekend — Sundays, 2nd &amp; 4th Saturdays</span>
        <span><i className="swatch" style={{ background: 'var(--accent-soft)', border: '1px solid var(--accent)' }} aria-hidden="true" />Today</span>
      </div>
    </div>
  );
}

/** Attachment preview cards: icon by type, size + date, Preview
 * (images) + Download. `isImageFile` is passed in by the caller. */
export function AttachmentCards({ attachments, onPreview, onDownload, isImageFile, previewBusy }) {
  if (!attachments?.length) return null;
  const iconFor = (name) => (isImageFile?.(name) ? <ImageIcon aria-hidden="true" /> : /\.(pdf)$/i.test(name || '') ? <FileText aria-hidden="true" /> : <Paperclip aria-hidden="true" />);
  return (
    <div className="att-grid">
      {attachments.map((a) => (
        <div key={a.id} className="att-card">
          <span className="att-ico" aria-hidden="true">{iconFor(a.filename)}</span>
          <span className="att-name">{a.filename}</span>
          <span className="att-meta">{(a.size_bytes / 1024).toFixed(1)} KB · {fmtDate(a.created_at)}</span>
          {a.is_internal && <span className="badge b-internal">Internal</span>}
          <span className="att-actions">
            {isImageFile?.(a.filename) && (
              <button className="btn ghost small" type="button" onClick={() => onPreview?.(a)} disabled={previewBusy}><Eye size={13} aria-hidden="true" /> Preview</button>
            )}
            <button className="btn ghost small" type="button" onClick={() => onDownload?.(a)}><Download size={13} aria-hidden="true" /> Download</button>
          </span>
        </div>
      ))}
    </div>
  );
}

/** Vertical activity timeline: icon + text + time, newest first.
 * `items`: [{id, icon, tone, title, time}]. */
export function ActivityTimeline({ items }) {
  if (!items?.length) return <p className="muted">No recent activity.</p>;
  return (
    <ul className="vtimeline">
      {items.map((it, i) => (
        <li key={it.id || i}>
          <span className={`vt-ico${it.tone ? ` tone-${it.tone}` : ''}`} aria-hidden="true">{it.icon}</span>
          <div className="vt-body">
            <div>{it.title}</div>
            {it.time && <div className="vt-time">{it.time}</div>}
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Routing matrix: Package × Category × L1 × L2 × L3 officers, grouped
 * by package. This is the CURRENT routing configuration — the rules in
 * force for grievances raised from now on. Existing grievances keep
 * the officers they were raised with (their snapshot is untouched by
 * a rule change), which the note above the matrix states.
 */
export function RoutingMatrix({ rules, packages }) {
  if (!rules?.length) return <p className="muted">No routing rules yet.</p>;
  const byPackage = new Map();
  for (const r of rules) {
    const key = r.package_code || String(r.package_id);
    if (!byPackage.has(key)) byPackage.set(key, []);
    byPackage.get(key).push(r);
  }
  const pkgName = (code) => packages?.find((p) => p.code === code)?.name || '';
  const initials = (name) => String(name || '?').split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const officerCell = (name, lvl) => (
    <span className={`route-officer l${lvl}`}>
      <span className="avatar-sm" aria-hidden="true">{initials(name)}</span>
      {name || '—'}
    </span>
  );
  return (
    <div className="route-matrix">
      <div className="route-note">
        <Info size={15} aria-hidden="true" />
        <span><strong>Current routing configuration.</strong> These rules apply to grievances raised after a change — existing grievances keep the officers they were raised with.</span>
      </div>
      {[...byPackage.entries()].map(([code, rows]) => (
        <div key={code} className="route-pkg">
          <div className="route-pkg-head">
            <b>{code}</b><span>{pkgName(code)}</span>
            <span className="route-count">{rows.length} categor{rows.length === 1 ? 'y' : 'ies'} routed</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Category</th><th>Level 1</th><th>Level 2</th><th>Level 3</th><th>From</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>{CATEGORIES[r.category] || r.category}</td>
                    <td>{officerCell(r.l1_name, 1)}</td>
                    <td>{officerCell(r.l2_name, 2)}</td>
                    <td>{officerCell(r.l3_name, 3)}</td>
                    <td className="num">{fmtDay(r.effective_from)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  );
}
