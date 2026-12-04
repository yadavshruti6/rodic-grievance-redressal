import { useEffect, useState, useCallback } from 'react';
import { Bell, BellRing, CheckCheck, AlertTriangle, TrendingUp, CheckCircle2, FilePlus2 } from 'lucide-react';
import { api, fmtDate, fmtRelative, fmtTextDates } from '../api.js';
import { Spinner, EmptyState } from '../components.jsx';

const KIND_ICON = {
  breached: { icon: <AlertTriangle size={15} />, tone: 'red' },
  escalated: { icon: <TrendingUp size={15} />, tone: 'amber' },
  escalate: { icon: <TrendingUp size={15} />, tone: 'amber' },
  resolved: { icon: <CheckCircle2 size={15} />, tone: 'green' },
  closed: { icon: <CheckCircle2 size={15} />, tone: 'green' },
  created: { icon: <FilePlus2 size={15} />, tone: 'orange' },
};

export default function Notifications({ onOpen, onRead }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [onlyUnread, setOnlyUnread] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setRows(await api('/api/notifications'));
    } catch (err) {
      setError(err.message || 'Could not load notifications');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const markRead = async (n) => {
    if (n.is_read) return;
    try {
      await api(`/api/notifications/${n.id}/read`, { method: 'POST' });
      setRows((rs) => rs.map((r) => (r.id === n.id ? { ...r, is_read: true } : r)));
      onRead?.();
    } catch { /* best-effort */ }
  };

  const markAllRead = async () => {
    const unread = rows.filter((r) => !r.is_read);
    await Promise.all(unread.map((n) => api(`/api/notifications/${n.id}/read`, { method: 'POST' }).catch(() => null)));
    setRows((rs) => rs.map((r) => ({ ...r, is_read: true })));
    onRead?.();
  };

  const visible = onlyUnread ? rows.filter((r) => !r.is_read) : rows;

  if (loading) return <Spinner label="Loading notifications…" />;
  if (error) return <div className="err" role="alert">{error} <button className="btn ghost small" onClick={load}>Retry</button></div>;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Notifications</h1>
          <p>Every status change and escalation creates an in-app notification and an email outbox entry (recorded, not sent).</p>
        </div>
        {rows.some((r) => !r.is_read) && (
          <button className="btn ghost" onClick={markAllRead}><CheckCheck size={15} aria-hidden="true" /> Mark all as read</button>
        )}
      </div>

      <div className="tabs">
        <button className={!onlyUnread ? 'active' : ''} onClick={() => setOnlyUnread(false)}>All ({rows.length})</button>
        <button className={onlyUnread ? 'active' : ''} onClick={() => setOnlyUnread(true)}>Unread ({rows.filter((r) => !r.is_read).length})</button>
      </div>

      <div className="card">
        {visible.length === 0 ? (
          <EmptyState icon={<Bell size={34} />} title={onlyUnread ? 'No unread notifications' : 'No notifications yet'} text="Status changes and escalations on your grievances will appear here." />
        ) : (
          <ul className="vtimeline">
            {visible.map((n) => {
              const k = KIND_ICON[n.kind] || { icon: <BellRing size={15} />, tone: 'orange' };
              // Priority is derived from the notification kind — breaches
              // need an officer today, escalations soon, the rest are FYI.
              const prio = n.kind === 'breached' ? 'high' : (n.kind === 'escalated' || n.kind === 'escalate') ? 'medium' : 'low';
              return (
                <li key={n.id}>
                  <span className={`vt-ico tone-${k.tone}`} aria-hidden="true" style={{ marginTop: 2 }}>{k.icon}</span>
                  <div className="vt-body">
                    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                      <strong>{n.title}</strong>
                      <span className={`prio ${prio}`} style={{ fontSize: '10.5px', fontWeight: 700, letterSpacing: '.5px', textTransform: 'uppercase', padding: '2px 7px', borderRadius: 999, background: prio === 'high' ? 'var(--red-bg)' : prio === 'medium' ? 'var(--amber-bg)' : 'var(--neutral-bg)', color: prio === 'high' ? 'var(--red-text)' : prio === 'medium' ? 'var(--amber-text)' : 'var(--neutral-text)' }}>
                        {prio === 'high' ? 'High priority' : prio === 'medium' ? 'Medium' : 'Low'}
                      </span>
                    </div>
                    {/* Defect 6 (1 Dec 2026): older notification bodies contain
                        raw ISO timestamps; format them as IST on screen. New
                        bodies are already written in IST by the backend. */}
                    <div>{fmtTextDates(n.body)}</div>
                    <div className="vt-time" title={fmtDate(n.created_at)}>
                      {fmtRelative(n.created_at)} · {n.kind} · {n.channel === 'in_app' ? 'In-app' : 'Email outbox'}
                      {n.grievance_number ? ` · ${n.grievance_number}` : ''}
                      {!n.is_read ? ' · Unread' : ''}
                    </div>
                    <div className="btn-row" style={{ marginTop: 8 }}>
                      {!n.is_read && <button className="btn ghost small" onClick={() => markRead(n)}>Mark read</button>}
                      {n.grievance_id && <button className="btn ghost small" onClick={() => { markRead(n); onOpen(n.grievance_id, n.grievance_number); }}>Open →</button>}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
