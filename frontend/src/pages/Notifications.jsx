import { useEffect, useState, useCallback } from 'react';
import { api, fmtDate, fmtTextDates } from '../api.js';
import { Spinner, EmptyState } from '../components.jsx';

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
          <button className="btn ghost" onClick={markAllRead}>Mark all as read</button>
        )}
      </div>

      <div className="tabs">
        <button className={!onlyUnread ? 'active' : ''} onClick={() => setOnlyUnread(false)}>All ({rows.length})</button>
        <button className={onlyUnread ? 'active' : ''} onClick={() => setOnlyUnread(true)}>Unread ({rows.filter((r) => !r.is_read).length})</button>
      </div>

      <div className="card">
        {visible.length === 0 ? (
          <EmptyState icon="🔔" title={onlyUnread ? 'No unread notifications' : 'No notifications yet'} text="Status changes and escalations on your grievances will appear here." />
        ) : (
          visible.map((n) => (
            <div key={n.id} className={`notif${n.is_read ? '' : ' unread'}`}>
              <div className="body">
                <strong>{n.title}</strong>
                {/* Defect 6 (1 Dec 2026): older notification bodies contain
                    raw ISO timestamps; format them as IST on screen. New
                    bodies are already written in IST by the backend. */}
                <div>{fmtTextDates(n.body)}</div>
                <div className="meta">
                  {fmtDate(n.created_at)} · {n.kind} · {n.channel === 'in_app' ? 'In-app' : 'Email outbox'}
                  {n.grievance_number ? ` · ${n.grievance_number}` : ''}
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                {!n.is_read && <button className="btn ghost small" onClick={() => markRead(n)}>Mark read</button>}
                {n.grievance_id && <button className="btn ghost small" onClick={() => { markRead(n); onOpen(n.grievance_id, n.grievance_number); }}>Open →</button>}
              </div>
            </div>
          ))
        )}
      </div>
    </>
  );
}
