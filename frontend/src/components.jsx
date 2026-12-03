import { CATEGORIES } from './api.js';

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
  accent: 'var(--accent)',
  charcoal: 'var(--text)',
  soft: 'var(--accent-light)',
  grey: 'var(--muted)',
  amber: 'var(--amber)',
  green: 'var(--green)',
  red: 'var(--red)',
};

/** Donut chart (pure SVG, no dependency): [{label, value, tone}].
 * Centre shows the total; the legend lists every slice with its
 * count and share. Zero-value slices are omitted from the ring but
 * still listed in the legend. */
export function DonutChart({ items, centreLabel }) {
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
        <text x="90" y="88" textAnchor="middle" style={{ fill: 'var(--text)', fontSize: 30, fontWeight: 800 }}>{total}</text>
        <text x="90" y="108" textAnchor="middle" style={{ fill: 'var(--muted)', fontSize: 12 }}>{centreLabel || 'open'}</text>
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
