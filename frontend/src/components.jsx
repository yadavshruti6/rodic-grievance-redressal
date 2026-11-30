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

export function CategoryLabel({ category }) {
  return CATEGORIES[category] || category;
}
