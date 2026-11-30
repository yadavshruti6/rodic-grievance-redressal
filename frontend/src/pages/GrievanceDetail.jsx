import { useEffect, useState, useCallback } from 'react';
import { api, getToken, fmtDate, fmtDay } from '../api.js';
import { Spinner, EmptyState, StatusBadge, LevelBadge, CategoryLabel } from '../components.jsx';

const ACTION_LABELS = {
  Acknowledged: 'Acknowledge',
  'Under review': 'Start review',
  'Awaiting contractor': 'Ask contractor for info',
  Resolved: 'Mark resolved',
  Closed: 'Accept & close',
};

const FLOW = ['Submitted', 'Acknowledged', 'Under review', 'Resolved', 'Closed'];

function actionLabel(to, from, role) {
  if (to === 'Under review' && from === 'Resolved') return 'Reopen — dispute resolution';
  if (to === 'Under review' && from === 'Awaiting contractor') return 'Reply — resume review';
  return ACTION_LABELS[to] || to;
}

export default function GrievanceDetail({ user, id, onBack, onOpen }) {
  const [g, setG] = useState(null);
  const [audit, setAudit] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const [reason, setReason] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [noteInternal, setNoteInternal] = useState(false);
  const [file, setFile] = useState(null);
  const [fileInternal, setFileInternal] = useState(false);

  const isContractor = user.role === 'contractor';
  const isOfficer = user.role.startsWith('officer') || user.role === 'admin';

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [detail, auditRows] = await Promise.all([
        api(`/api/grievances/${id}`),
        api(`/api/grievances/${id}/audit`),
      ]);
      setG(detail);
      setAudit(auditRows);
    } catch (err) {
      setError(err.message || 'Could not load this grievance');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  const doStatus = async (to) => {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const updated = await api(`/api/grievances/${id}/status`, {
        method: 'POST',
        body: { to, reply: to === 'Resolved' ? reason : undefined, reason: to === 'Resolved' ? undefined : reason || undefined },
      });
      setG(updated);
      setReason('');
      setAudit(await api(`/api/grievances/${id}/audit`));
      setNotice(`Status changed to “${to}”.`);
    } catch (err) {
      setError(err.message || 'Status change failed');
    } finally {
      setBusy(false);
    }
  };

  const addNote = async (e) => {
    e.preventDefault();
    if (!noteBody.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api(`/api/grievances/${id}/notes`, {
        method: 'POST',
        body: { body: noteBody.trim(), is_internal: noteInternal },
      });
      setNoteBody('');
      setNoteInternal(false);
      setNotice(noteInternal ? 'Internal note added — contractors cannot see it.' : 'Note added.');
      await load();
    } catch (err) {
      setError(err.message || 'Could not add the note');
    } finally {
      setBusy(false);
    }
  };

  const uploadFile = async (e) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('is_internal', String(fileInternal));
      await api(`/api/grievances/${id}/attachments`, { method: 'POST', form });
      setFile(null);
      setFileInternal(false);
      e.target.reset();
      setNotice(fileInternal ? 'Internal attachment uploaded — contractors cannot see or download it.' : 'Attachment uploaded.');
      await load();
    } catch (err) {
      setError(err.message || 'Upload failed');
    } finally {
      setBusy(false);
    }
  };

  const download = async (att) => {
    try {
      const res = await fetch(`/api/grievances/attachments/${att.id}/download`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = att.filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    }
  };

  if (loading) return <Spinner label="Loading grievance…" />;
  if (error && !g) return <div className="err" role="alert">{error} <button className="btn ghost small" onClick={load}>Retry</button></div>;
  if (!g) return null;

  const moved = g.original_resolve_deadline && g.resolve_deadline !== g.original_resolve_deadline;
  const flowIdx = FLOW.indexOf(g.status === 'Reopened' ? 'Under review' : g.status);
  const isResolved = g.status === 'Resolved';

  return (
    <>
      <button className="btn ghost small" onClick={onBack}>← All grievances</button>
      <div className="page-head" style={{ marginTop: 12 }}>
        <div>
          <h1>{g.number} — {g.subject}</h1>
          <p>{g.company_name} · {g.package_code} — {g.package_name} · raised by {g.raised_by_name}</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <LevelBadge level={g.level} breached={g.breached} />
          <StatusBadge status={g.status} />
        </div>
      </div>

      {notice && <div className="ok" role="status">{notice}</div>}
      {error && <div className="err" role="alert">{error}</div>}

      {/* status flow stepper */}
      <div className="card" style={{ padding: '14px 20px' }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {FLOW.map((step, i) => (
            <span key={step} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className={`chip ${i <= flowIdx ? '' : ''}`} style={i === flowIdx ? { background: '#0f2a44', color: '#fff', borderColor: '#0f2a44' } : i < flowIdx ? { background: '#e3f3e9', borderColor: '#a7d8b8', color: '#157347' } : {}}>
                {i < flowIdx ? '✓ ' : ''}{step}
              </span>
              {i < FLOW.length - 1 && <span aria-hidden="true" style={{ color: '#9aa8b5' }}>→</span>}
            </span>
          ))}
          {g.status === 'Awaiting contractor' && <span className="badge b-awaiting-contractor">Clock paused</span>}
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>SLA &amp; deadlines</h2>
          <p className="sub">Working days in IST. Sundays, 2nd &amp; 4th Saturdays and holidays are skipped.</p>
          <dl className="kv">
            <dt>Category</dt><dd><CategoryLabel category={g.category} /></dd>
            <dt>Submitted</dt><dd>{fmtDate(g.submitted_at)}</dd>
            <dt>SLA clock started</dt><dd>{fmtDay(g.sla_start_date)}{g.sla_start_date && new Date(g.sla_start_date).toDateString() !== new Date(g.submitted_at).toDateString() ? ' (raised after 18:00 — counted from next working day)' : ''}</dd>
            <dt>Acknowledge by</dt><dd>{fmtDate(g.ack_deadline)}{g.acknowledged_at ? ` · acknowledged ${fmtDate(g.acknowledged_at)}` : ' · not yet acknowledged'}</dd>
            <dt>Resolve by (current)</dt><dd><strong>{fmtDate(g.resolve_deadline)}</strong></dd>
            <dt>Resolve by (original)</dt><dd>{fmtDate(g.original_resolve_deadline)}{moved ? ' · moved by paused days' : ''}</dd>
            <dt>Clock paused</dt><dd>{g.total_paused_working_days ? `${g.total_paused_working_days} working day(s) while awaiting contractor` : 'Never paused'}</dd>
            <dt>Age</dt><dd>{g.age_working_days != null ? `${g.age_working_days} working days` : '—'}</dd>
            <dt>Current officer</dt><dd>{g.current_officer_name || '—'}</dd>
            {g.amount_involved != null && (<><dt>Amount involved</dt><dd>₹{Number(g.amount_involved).toLocaleString('en-IN')}</dd></>)}
            {g.related_reference && (<><dt>Related reference</dt><dd>{g.related_reference}</dd></>)}
            {g.linked_grievance_id && (<><dt>Linked duplicate</dt><dd><button className="btn ghost small" onClick={() => onOpen(g.linked_grievance_id)}>Open linked grievance →</button></dd></>)}
            {isResolved && g.resolved_reply && (<><dt>Resolution reply</dt><dd>{g.resolved_reply}</dd></>)}
          </dl>
        </div>

        <div className="card">
          <h2>Description</h2>
          <p style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{g.description}</p>
          {g.allowed_transitions?.length > 0 && (
            <>
              <h3 style={{ marginTop: 20 }}>Actions</h3>
              <label htmlFor="reason">Reason / reply {g.allowed_transitions.includes('Resolved') ? '(sent to the contractor as the resolution reply)' : '(optional, recorded in the audit trail)'}</label>
              <textarea id="reason" value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder={g.allowed_transitions.includes('Resolved') ? 'Explain how this was resolved…' : 'Add a short reason for this change…'} />
              <div className="btn-row">
                {g.allowed_transitions.map((to) => (
                  <button key={to} className="btn" disabled={busy} onClick={() => doStatus(to)}>
                    {actionLabel(to, g.status, user.role)}
                  </button>
                ))}
              </div>
            </>
          )}
          {g.allowed_transitions?.length === 0 && (
            <p className="muted" style={{ marginTop: 18 }}>
              {g.status === 'Closed'
                ? 'This grievance is closed. No further actions are available.'
                : 'No actions are available to you for this grievance at its current status.'}
            </p>
          )}
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Notes &amp; discussion</h2>
          <p className="sub">
            {isContractor
              ? 'You see only public notes. Internal notes and files are never shown to contractors.'
              : 'Mark a note “internal” to hide it from the contractor — enforced server-side.'}
          </p>
          {g.notes.length === 0 && <EmptyState icon="💬" title="No notes yet" text="Add the first note below." />}
          {g.notes.map((n) => (
            <div key={n.id} className={`note${n.is_internal ? ' internal' : ''}`}>
              <div className="meta">
                <strong>{n.author_name}</strong>
                <span>{fmtDate(n.created_at)}</span>
                {n.is_internal && <span className="badge b-internal">Internal — officers only</span>}
              </div>
              <div style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div>
            </div>
          ))}
          <form onSubmit={addNote}>
            <label htmlFor="note">Add a note</label>
            <textarea id="note" value={noteBody} onChange={(e) => setNoteBody(e.target.value)} placeholder="Write a note…" />
            {isOfficer && (
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 500, color: 'var(--text)' }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={noteInternal} onChange={(e) => setNoteInternal(e.target.checked)} />
                Internal note — hidden from the contractor
              </label>
            )}
            <div className="btn-row">
              <button className="btn" type="submit" disabled={busy || !noteBody.trim()}>Add note</button>
            </div>
          </form>
        </div>

        <div className="card">
          <h2>Attachments</h2>
          <p className="sub">
            {isContractor
              ? 'Only files shared with you are listed. Internal files are never listed or downloadable.'
              : 'Internal files are hidden from contractors — even with a direct download link.'}
          </p>
          {g.attachments.length === 0 && <EmptyState icon="📎" title="No attachments" text="Upload supporting documents below." />}
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {g.attachments.map((a) => (
              <li key={a.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '9px 0', borderBottom: '1px solid var(--line-soft)', fontSize: 14 }}>
                <span>
                  {a.is_internal && <span className="badge b-internal">Internal</span>} {a.filename}
                  <br /><span className="muted">{(a.size_bytes / 1024).toFixed(1)} KB · {fmtDate(a.created_at)}</span>
                </span>
                <button className="btn ghost small" onClick={() => download(a)}>Download</button>
              </li>
            ))}
          </ul>
          <form onSubmit={uploadFile}>
            <label htmlFor="file">Upload a file (max 25 MB)</label>
            <input id="file" type="file" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            {isOfficer && (
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 500, color: 'var(--text)' }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={fileInternal} onChange={(e) => setFileInternal(e.target.checked)} />
                Internal attachment — hidden from the contractor
              </label>
            )}
            <div className="btn-row">
              <button className="btn" type="submit" disabled={busy || !file}>Upload</button>
            </div>
          </form>
        </div>
      </div>

      <div className="card">
        <h2>Audit trail</h2>
        <p className="sub">Every change, who made it and when. This record is append-only — the database blocks edits and deletes.</p>
        {audit.length === 0 ? (
          <EmptyState icon="📜" title="No audit entries" text="Actions on this grievance will appear here." />
        ) : (
          <ul className="timeline">
            {audit.map((a) => (
              <li key={a.id}>
                <strong>{a.action.replace(/_/g, ' ')}</strong>
                {a.field ? ` — ${a.field}` : ''}
                {a.old_value || a.new_value ? (
                  <>: <code>{a.old_value ?? '—'}</code> → <code>{a.new_value ?? '—'}</code></>
                ) : null}
                <div className="t">{a.actor_name || 'System'} · {fmtDate(a.created_at)}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
