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
              style={{ width: `${Math.round((100 * i.value) / max)}%` }}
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
            style={{ height: `${Math.max(4, Math.round((130 * b.value) / max))}px` }}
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
