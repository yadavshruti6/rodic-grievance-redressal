import { useEffect, useState, useCallback, useRef } from 'react';
import {
  MessageSquare, Paperclip, ScrollText, X, TrendingUp, CheckCircle2,
  Pause, Play, FilePlus2, Star, AlertTriangle, Lock,
} from 'lucide-react';
import { api, cachedApi, invalidateCache, apiUrl, fmtDate, fmtDay, fmtValue } from '../api.js';
import { isNumericId } from '../router.js';
import {
  Spinner, EmptyState, StatusBadge, LevelBadge, CategoryLabel, SlaCountdown, ProgressBar,
  SlaVisual, EscalationJourney, AttachmentCards, ActivityTimeline, useModalFocus,
} from '../components.jsx';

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

export default function GrievanceDetail({ user, id, onBack, onOpen, onNotFound }) {
  const [g, setG] = useState(null);
  const [audit, setAudit] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  // Fix pass 4 — deep links use the human grievance number
  // (/grievances/GRV-2026-0007), but the backend's /api/grievances/:id
  // only accepts numeric ids. A number segment is resolved to its
  // numeric id here, via the list search (scoped to the viewer, so a
  // contractor can never resolve another company's case). A segment
  // that resolves to nothing is a dead deep link: the app is told once
  // (onNotFound) and shows the list with a clear note instead of a
  // blank or error-only page.
  const [numericId, setNumericId] = useState(isNumericId(id) ? Number(id) : null);
  const [resolving, setResolving] = useState(!isNumericId(id));
  const notFoundReported = useRef(false);
  // The parent's onNotFound changes identity every render (it closes
  // over App's nav); hold it in a ref so the resolution effect below
  // re-runs only when the URL segment changes, not on every keystroke.
  const onNotFoundRef = useRef(onNotFound);
  onNotFoundRef.current = onNotFound;
  const reportNotFound = useCallback(() => {
    if (notFoundReported.current) return;
    notFoundReported.current = true;
    onNotFoundRef.current?.(id);
  }, [id]);

  useEffect(() => {
    notFoundReported.current = false;
    if (isNumericId(id)) {
      setNumericId(Number(id));
      setResolving(false);
      return undefined;
    }
    let cancelled = false;
    setNumericId(null);
    setResolving(true);
    cachedApi(`/api/grievances?q=${encodeURIComponent(id)}`, 30000)
      .then((rows) => {
        if (cancelled) return;
        const match = (Array.isArray(rows) ? rows : []).find(
          (r) => String(r.number).toLowerCase() === String(id).toLowerCase()
        );
        if (match) setNumericId(match.id);
        else reportNotFound();
      })
      .catch(() => { if (!cancelled) reportNotFound(); })
      .finally(() => { if (!cancelled) setResolving(false); });
    return () => { cancelled = true; };
  }, [id, reportNotFound]);

  const [reason, setReason] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [noteInternal, setNoteInternal] = useState(false);
  const [file, setFile] = useState(null);
  const [fileInternal, setFileInternal] = useState(false);
  const [rating, setRating] = useState(0);
  const [ratingComment, setRatingComment] = useState('');
  // Image attachment preview (modal) — fetched with the auth token,
  // shown only for image files the viewer is allowed to download.
  const [preview, setPreview] = useState(null); // { url, name } | null
  const [previewBusy, setPreviewBusy] = useState(false);
  const isImageFile = (name) => /\.(png|jpe?g|gif|webp)$/i.test(name || '');
  const previewFile = async (att) => {
    setPreviewBusy(true);
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/grievances/attachments/${att.id}/download`), {
        credentials: 'include',
      });
      if (!res.ok) throw new Error(`Preview failed (${res.status})`);
      const blob = await res.blob();
      setPreview({ url: URL.createObjectURL(blob), name: att.filename });
    } catch (err) {
      setError(err.message);
    } finally {
      setPreviewBusy(false);
    }
  };
  const closePreview = () => {
    if (preview?.url) URL.revokeObjectURL(preview.url);
    setPreview(null);
  };
  // 100/100 polish: the image-preview dialog manages focus (hook in
  // components.jsx) — focus moves into the dialog on open, Tab stays
  // inside it, Escape closes it, and focus returns to the preview
  // button that opened it.
  const previewDialogRef = useModalFocus(!!preview, closePreview);

  const isContractor = user.role === 'contractor';
  const isOfficer = user.role.startsWith('officer') || user.role === 'admin';
  const hasData = useRef(false);
  const loadedId = useRef(null);

  // Defect 8: previously every navigation refetched detail + audit from the
  // slow backend and showed a full "Loading grievance…" skeleton, and adding
  // a note re-ran that full load (flashing the skeleton again). Detail/audit
  // are now cached briefly (15 s), a refresh keeps the loaded grievance on
  // screen, and notes/attachments update local state instead of refetching.
  const load = useCallback(async () => {
    // A number segment (GRV-2026-0007) is still resolving to its numeric
    // id — nothing to fetch yet; the spinner stays up meanwhile.
    if (resolving || numericId == null) return;
    // A different grievance id must never keep showing the previous one's
    // data while the new one loads — clear and show the spinner for it.
    if (loadedId.current !== id) {
      loadedId.current = id;
      hasData.current = false;
      setG(null);
      setAudit([]);
    }
    if (!hasData.current) setLoading(true);
    setError('');
    try {
      const [detail, auditRows] = await Promise.all([
        cachedApi(`/api/grievances/${numericId}`, 15000),
        cachedApi(`/api/grievances/${numericId}/audit`, 15000),
      ]);
      hasData.current = true;
      setG(detail);
      setAudit(auditRows);
    } catch (err) {
      // Fix pass 4: an id that does not exist is a dead deep link, not a
      // retryable error — hand it to the app, which shows the list with
      // a clear "not found" note instead of a bare error page.
      if (err.status === 404) reportNotFound();
      else setError(err.message || 'Could not load this grievance');
    } finally {
      setLoading(false);
    }
  }, [id, numericId, resolving, reportNotFound]);

  useEffect(() => { load(); }, [load]);

  const doStatus = async (to) => {
    // The backend requires a written reply to resolve (assignment: L1
    // "resolves with a written reply"). Check client-side too so the
    // officer gets the message before the request goes out.
    if (to === 'Resolved' && !reason.trim()) {
      setError('A written reply is required to resolve a grievance');
      return;
    }
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const updated = await api(`/api/grievances/${numericId}/status`, {
        method: 'POST',
        body: { to, reply: to === 'Resolved' ? reason : undefined, reason: to === 'Resolved' ? undefined : reason || undefined },
      });
      // The status endpoint serialises the grievance without notes /
      // attachments — keep the ones already on screen instead of wiping them.
      setG((prev) => ({ ...updated, notes: prev?.notes ?? [], attachments: prev?.attachments ?? [] }));
      setReason('');
      invalidateCache(`/api/grievances/${numericId}`);
      setAudit(await api(`/api/grievances/${numericId}/audit`));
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
      // The create-note endpoint returns the saved note row (without
      // author_name) — append it locally instead of refetching the whole
      // grievance (defect 8: no more full "Loading grievance…" flash).
      const created = await api(`/api/grievances/${numericId}/notes`, {
        method: 'POST',
        body: { body: noteBody.trim(), is_internal: noteInternal },
      });
      setG((prev) => (prev ? {
        ...prev,
        notes: [...(prev.notes || []), { ...created, author_name: user.name }],
      } : prev));
      invalidateCache(`/api/grievances/${numericId}`);
      setNoteBody('');
      setNoteInternal(false);
      setNotice(noteInternal ? 'Internal note added — contractors cannot see it.' : 'Note added.');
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
      // Append the returned attachment row locally (defect 8) instead of a
      // full refetch; the upload endpoint returns the saved row.
      const created = await api(`/api/grievances/${numericId}/attachments`, { method: 'POST', form });
      setG((prev) => (prev ? {
        ...prev,
        attachments: [...(prev.attachments || []), created],
      } : prev));
      invalidateCache(`/api/grievances/${numericId}`);
      setFile(null);
      setFileInternal(false);
      e.target.reset();
      setNotice(fileInternal ? 'Internal attachment uploaded — contractors cannot see or download it.' : 'Attachment uploaded.');
    } catch (err) {
      setError(err.message || 'Upload failed');
    } finally {
      setBusy(false);
    }
  };

  const download = async (att) => {
    try {
      const res = await fetch(apiUrl(`/api/grievances/attachments/${att.id}/download`), {
        credentials: 'include',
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

  // Stretch (1 Dec 2026): PDF acknowledgement letter — public fields only.
  const downloadLetter = async () => {
    try {
      const res = await fetch(apiUrl(`/api/grievances/${numericId}/acknowledgement.pdf`), {
        credentials: 'include',
      });
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${g.number}-acknowledgement.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    }
  };

  // Stretch (1 Dec 2026): contractor satisfaction rating at closure.
  const submitRating = async () => {
    if (!rating) { setError('Choose a rating from 1 to 5 stars.'); return; }
    setBusy(true);
    setError('');
    try {
      const updated = await api(`/api/grievances/${numericId}/satisfaction`, {
        method: 'POST',
        body: { rating, comment: ratingComment.trim() || undefined },
      });
      // The satisfaction endpoint returns a bare grievance row (no
      // attachments array); merge into the loaded grievance instead of
      // replacing it, or the Attachments section crashes on
      // g.attachments.length (whitescreen after rating).
      setG((prev) => ({ ...prev, ...updated, attachments: prev.attachments }));
      invalidateCache(`/api/grievances/${numericId}`);
      setNotice('Thank you — your rating was recorded.');
    } catch (err) {
      setError(err.message || 'Could not save the rating');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <Spinner label="Loading grievance…" />;
  if (error && !g) return <div className="err" role="alert">{error} <button className="btn ghost small" onClick={load}>Retry</button></div>;
  if (!g) return null;

  // Defect 5 (frontend part): the old code showed "moved by paused days"
  // whenever the current deadline differed from the original — but a
  // deadline also moves when a grievance is REOPENED (fresh resolve window),
  // which has nothing to do with pausing. That produced the contradiction
  // "Deadline moved by paused days" + "Clock paused: Never paused". Only
  // attribute the move to paused days when days were actually paused.
  const moved = g.original_resolve_deadline && g.resolve_deadline !== g.original_resolve_deadline;
  const pausedDays = g.total_paused_working_days || 0;
  const currentlyPaused = !!g.pause_start_date || !!g.paused_at;
  const flowIdx = FLOW.indexOf(g.status === 'Reopened' ? 'Under review' : g.status);
  const isResolved = g.status === 'Resolved';
  // SLA used %: age ÷ (age + working days left), from server fields.
  const slaUsed = (typeof g.age_working_days === 'number' && typeof g.sla_working_days_remaining === 'number'
    && (g.age_working_days + g.sla_working_days_remaining) > 0)
    ? Math.round((100 * g.age_working_days) / (g.age_working_days + g.sla_working_days_remaining))
    : null;
  // Pause / resume history, read from the audit trail (the SLA clock
  // pauses while a case awaits a contractor reply).
  const pauseRows = audit.filter((a) => /pause|resume/i.test(`${a.action || ''} ${a.field || ''}`));

  // Audit trail as a vertical timeline (icon per event kind). Raw ISO
  // values are formatted as IST (defect 6, 1 Dec 2026).
  const auditItems = audit.map((a) => {
    const text = `${a.action || ''} ${a.field || ''}`;
    const kind = a.action === 'escalate' ? { icon: <TrendingUp size={15} />, tone: 'amber' }
      : /resume/i.test(text) ? { icon: <Play size={15} />, tone: 'green' }
      : /pause/i.test(text) ? { icon: <Pause size={15} />, tone: 'amber' }
      : /breach/i.test(text) ? { icon: <AlertTriangle size={15} />, tone: 'red' }
      : /resolved|closed/i.test(text) ? { icon: <CheckCircle2 size={15} />, tone: 'green' }
      : /satisfaction|rating/i.test(text) ? { icon: <Star size={15} />, tone: 'amber' }
      : /created/i.test(text) ? { icon: <FilePlus2 size={15} />, tone: 'orange' }
      : { icon: <ScrollText size={15} />, tone: 'orange' };
    return {
      id: a.id,
      icon: kind.icon,
      tone: kind.tone,
      title: (
        <>
          <strong>{a.action.replace(/_/g, ' ')}</strong>
          {a.field ? ` — ${a.field}` : ''}
          {a.old_value || a.new_value ? (
            <>: <code>{fmtValue(a.old_value)}</code> → <code>{fmtValue(a.new_value)}</code></>
          ) : null}
        </>
      ),
      time: `${a.actor_name || 'System'} · ${fmtDate(a.created_at)}`,
    };
  });

  // Notes split: public notes are the contractor communication
  // timeline; internal notes live in their own officers-only panel.
  // The backend strips internal notes for contractors, so they can
  // never see this panel's content even if it rendered.
  const publicNotes = (g.notes || []).filter((n) => !n.is_internal);
  const internalNotes = (g.notes || []).filter((n) => n.is_internal);

  return (
    <>
      <button className="btn ghost small" onClick={onBack}>← All grievances</button>
      <div className="page-head" style={{ marginTop: 12 }}>
        <div>
          <h1>{g.number} — {g.subject}</h1>
          <p>{g.company_name}{' '}·{' '}{g.package_code}{' '}—{' '}{g.package_name}{' '}· raised by{' '}{g.raised_by_name}</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <LevelBadge level={g.level} breached={g.breached} />
          <StatusBadge status={g.status} />
          {/* Fix pass 7: breach as a first-class status — the badge sits
              next to the status, so a breached case is unmistakable even
              where the level badge is not in view. */}
          {g.breached && <span className="badge b-breached">Breached</span>}
          <button className="btn ghost small" onClick={downloadLetter}>Acknowledgement (PDF)</button>
        </div>
      </div>

      {/* Mockup pattern: Details / Timeline / Attachments / Notes links.
          The sections stay on one page (nothing is hidden); a button
          scrolls to its section, so deep content is one click away.
          100/100 polish: these used to carry role=tablist / role=tab,
          but they are in-page navigation, not tabs (no tabpanels, no
          selection state) — the tab roles misled screen readers.
          Plain buttons in a labelled group now. */}
      <div className="tabs" role="group" aria-label="Grievance sections">
        {[
          ['sec-details', 'Details'],
          ['sec-timeline', 'Timeline'],
          ['sec-attachments', 'Attachments'],
          ['sec-notes', isContractor ? 'Notes' : 'Internal notes'],
        ].map(([id, label]) => (
          <button key={id} type="button"
            onClick={() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
            {label}
          </button>
        ))}
      </div>

      {notice && <div className="ok" role="status">{notice}</div>}
      {error && <div className="err" role="alert">{error}</div>}

      {/* status flow stepper */}
      <div className="card" id="sec-details" style={{ padding: '14px 20px' }}>
        <div className="stepper">
          {FLOW.map((step, i) => (
            <span key={step} className="step">
              <span className={`chip ${i < flowIdx ? 'step-done' : i === flowIdx ? 'step-current' : 'step-todo'}`}>
                {i < flowIdx ? '✓ ' : ''}{step}
              </span>
              {i < FLOW.length - 1 && <span className="arr" aria-hidden="true">→</span>}
            </span>
          ))}
          {g.status === 'Awaiting contractor' && <span className="badge b-awaiting-contractor">Clock paused</span>}
        </div>
      </div>

      {/* Redesign, 3 Dec 2026: SLA hero — the countdown is the first thing
          on the page, with the original and current deadlines side by
          side so a moved deadline is never confused with the original. */}
      <div className={`card sla-hero ${g.breached ? 'bad' : (g.sla_working_days_remaining != null && g.sla_working_days_remaining <= 3) ? 'warn' : ''}`}>
        <div>
          <div className="lbl">SLA countdown — working days left</div>
          <div className={`big ${g.breached ? 'bad' : (g.sla_working_days_remaining != null && g.sla_working_days_remaining <= 3) ? 'warn' : 'ok'}`}>
            <SlaCountdown g={g} />
          </div>
          <div className="muted">
            {g.breached
              ? 'Past the resolve deadline — escalated automatically.'
              : g.status === 'Resolved' || g.status === 'Closed'
                ? 'Resolved — no live deadline.'
                : 'Working days, on the SLA calendar (weekends and holidays skipped).'}
          </div>
          {slaUsed != null && g.status !== 'Resolved' && g.status !== 'Closed' && (
            <div style={{ marginTop: 10, minWidth: 220 }}>
              <ProgressBar value={slaUsed} tone={g.breached ? 'red' : slaUsed >= 80 ? 'red' : slaUsed >= 55 ? 'amber' : 'green'} showPct />
              <div className="muted" style={{ marginTop: 4 }}>{slaUsed}% of the resolve window used</div>
            </div>
          )}
        </div>
        <div className="deadlines">
          <div className="d"><span>Original deadline</span><b>{fmtDay(g.original_resolve_deadline)}</b></div>
          <div className="d"><span>Current deadline</span><b>{fmtDay(g.resolve_deadline)}</b></div>
          <div className="d"><span>Acknowledge by</span><b>{fmtDay(g.ack_deadline)}</b></div>
        </div>
      </div>

      {/* Escalation journey L1 → L2 → L3 → Breached, with the assigned
          officer, escalation history and the deadline at each level. */}
      <div className="card">
        <h2>Escalation journey</h2>
        <p className="sub">Automatic escalation when a deadline passes — each level gets a fresh 5-working-day resolve window.</p>
        <EscalationJourney g={g} audit={audit} />
      </div>

      {/* SLA visualisation: original vs current deadline, remaining
          working days, progress, paused-clock indicator and the
          working-day calendar. */}
      <div className="card">
        <h2>SLA visualisation</h2>
        <p className="sub">Working days in IST. Sundays, 2nd &amp; 4th Saturdays and holidays are skipped; time awaiting a contractor reply does not count.</p>
        <SlaVisual g={g} />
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
            <dt>Resolve by (original)</dt><dd>{fmtDate(g.original_resolve_deadline)}{moved ? (pausedDays > 0 ? ` · moved by ${pausedDays} paused working day(s)` : ' · moved — deadline was reset (e.g. reopened), not by a pause') : ''}</dd>
            <dt>Clock paused</dt><dd>{currentlyPaused ? `Paused now — clock paused since ${fmtDay(g.pause_start_date)}${pausedDays > 0 ? ` (${pausedDays} working day(s) paused in total)` : ''}` : pausedDays > 0 ? `${pausedDays} working day(s) while awaiting contractor` : 'Never paused'}</dd>
            <dt>Pause history</dt><dd>
              {pauseRows.length === 0
                ? 'No pause / resume events recorded.'
                : pauseRows.map((a) => `${a.action.replace(/_/g, ' ')} — ${fmtDate(a.created_at)}${a.actor_name ? ` · ${a.actor_name}` : ''}`).join(' · ')}
            </dd>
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
                {g.allowed_transitions.map((to, i) => (
                  <button key={to} className={i === 0 ? 'btn' : 'btn ghost'} disabled={busy} onClick={() => doStatus(to)}>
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
          {/* Stretch (1 Dec 2026): contractor satisfaction rating at closure. */}
          {g.status === 'Closed' && (
            <div style={{ marginTop: 20 }}>
              <h3>Satisfaction</h3>
              {g.satisfaction_rating ? (
                <p>
                  Rated <strong>{'★'.repeat(g.satisfaction_rating)}{'☆'.repeat(5 - g.satisfaction_rating)}</strong>
                  {' '}({g.satisfaction_rating}/5)
                  {g.satisfaction_comment ? <><br />“{g.satisfaction_comment}”</> : null}
                </p>
              ) : isContractor ? (
                <>
                  <p className="sub">How was this grievance handled? Your rating is recorded once.</p>
                  <div className="btn-row" role="group" aria-label="Satisfaction rating">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button key={n} type="button" className={rating >= n ? 'btn small' : 'btn ghost small'}
                        onClick={() => setRating(n)} aria-label={`${n} star${n > 1 ? 's' : ''}`}>
                        {rating >= n ? '★' : '☆'} {n}
                      </button>
                    ))}
                  </div>
                  <textarea value={ratingComment} onChange={(e) => setRatingComment(e.target.value)}
                    placeholder="Anything to add? (optional, max 500 characters)" maxLength={500} />
                  <div className="btn-row">
                    <button className="btn" disabled={busy || !rating} onClick={submitRating}>Submit rating</button>
                  </div>
                </>
              ) : (
                <p className="muted">Not rated yet — the contractor can rate this closed grievance.</p>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="grid-2">
        <div className="card" id="sec-notes">
          {/* Defect 14: every note is now badged Internal or Public, and the
              heading names the distinction — previously only internal notes
              carried a badge, so a public note (e.g. on GRV-2026-0002) showed
              no badge at all and its visibility was ambiguous.
              Defect 3 (1 Dec 2026): contractors only ever see public notes,
              so the heading must not say "internal & public" to them.
              Polish pass 2: public notes are the contractor communication
              timeline; internal notes live in their own officers-only
              panel below (never rendered for contractors). */}
          <h2>{isContractor ? 'Notes & discussion — public notes only' : 'Contractor communication — public notes'}</h2>
          <p className="sub">
            {isContractor
              ? 'You see only public notes. Internal notes and files are never shown to contractors.'
              : 'Public notes are visible to the contractor — this is the shared communication timeline.'}
          </p>
          {publicNotes.length === 0 && <EmptyState icon={<MessageSquare size={34} />} title="No public notes yet" text="Add the first note below." />}
          {publicNotes.map((n) => (
            <div key={n.id} className="note">
              <div className="meta">
                <strong>{n.author_name}</strong>
                <span>{fmtDate(n.created_at)}</span>
                <span className="badge b-public">Public — visible to contractor</span>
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

        <div className="card" id="sec-attachments">
          <h2>Attachments</h2>
          <p className="sub">
            {isContractor
              ? 'Only files shared with you are listed. Internal files are never listed or downloadable.'
              : 'Internal files are hidden from contractors — even with a direct download link.'}
          </p>
          {g.attachments.length === 0 && <EmptyState icon={<Paperclip size={34} />} title="No attachments" text="Upload supporting documents below." />}
          <AttachmentCards attachments={g.attachments} onPreview={previewFile} onDownload={download} isImageFile={isImageFile} previewBusy={previewBusy} />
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

      {/* Internal notes — officers only. The backend strips internal
          notes for contractors, so this panel's content can never reach
          a contractor view; the panel itself does not render for them. */}
      {isOfficer && (
        <div className="card internal-panel">
          <h3><Lock size={14} style={{ verticalAlign: '-2px', marginRight: 6 }} aria-hidden="true" />Internal notes — officers only</h3>
          <p className="sub">Hidden from the contractor, even with a direct link. Use this for internal coordination.</p>
          {internalNotes.length === 0
            ? <p className="muted" style={{ margin: 0 }}>No internal notes yet — tick “Internal note” when adding a note above.</p>
            : internalNotes.map((n) => (
              <div key={n.id} className="note internal">
                <div className="meta">
                  <strong>{n.author_name}</strong>
                  <span>{fmtDate(n.created_at)}</span>
                  <span className="badge b-internal">Internal — officers only</span>
                </div>
                <div style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div>
              </div>
            ))}
        </div>
      )}

      <div className="card" id="sec-timeline">
        <h2>Audit trail</h2>
        <p className="sub">Every change, who made it and when. This record is append-only — the database blocks edits and deletes.</p>
        {audit.length === 0 ? (
          <EmptyState icon={<ScrollText size={34} />} title="No audit entries" text="Actions on this grievance will appear here." />
        ) : (
          <ActivityTimeline items={auditItems} />
        )}
      </div>

      {preview && (
        <div className="modal-backdrop" onClick={closePreview}>
          <div className="modal" role="dialog" aria-modal="true" aria-label={`Preview of ${preview.name}`} ref={previewDialogRef} tabIndex={-1}
            onClick={(e) => e.stopPropagation()} style={{ maxWidth: 640 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 12 }}>
              <h3 style={{ margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{preview.name}</h3>
              <button className="icon-btn" onClick={closePreview} aria-label="Close preview"><X /></button>
            </div>
            <img src={preview.url} alt={preview.name} style={{ width: '100%', borderRadius: 10, display: 'block' }} />
          </div>
        </div>
      )}
    </>
  );
}
