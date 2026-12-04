import { useEffect, useRef, useState } from 'react';
import { Send, Paperclip } from 'lucide-react';
import { api, cachedApi, CATEGORIES } from '../api.js';

export default function NewGrievance({ user, onCreated }) {
  const [packages, setPackages] = useState([]);
  const [pkg, setPkg] = useState('');
  const [category, setCategory] = useState('');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dup, setDup] = useState(null);
  const [linkTo, setLinkTo] = useState('');
  const [createdId, setCreatedId] = useState(null);
  const [createdNumber, setCreatedNumber] = useState('');

  // --- Defect 1: live duplicate check -------------------------------------
  // GET /api/grievances/duplicates?contractorId&packageId&category&subject
  // (backend route added in the same fix pass). The POST /api/grievances
  // also pre-checks and returns 409 { duplicates, duplicate_warning }
  // when a duplicate exists and the caller has neither confirmed nor
  // linked — handled in doSubmit's catch below, so the contractor can
  // link or confirm instead of losing the submission to an error.
  const [liveDup, setLiveDup] = useState(null); // null = not checked / unavailable
  const [dupChecking, setDupChecking] = useState(false);
  const [dupBlocked, setDupBlocked] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const [linkChoice, setLinkChoice] = useState('');
  const [files, setFiles] = useState([]);
  const liveDupRef = useRef(null);
  liveDupRef.current = liveDup;

  useEffect(() => {
    cachedApi('/api/packages', 300000).then(setPackages).catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    // A new subject/package/category starts a fresh check.
    setDupBlocked(false);
    setConfirmNew(false);
    setLinkChoice('');
    if (!pkg || !category || subject.trim().length < 4) {
      setLiveDup(null);
      return undefined;
    }
    const t = setTimeout(async () => {
      setDupChecking(true);
      try {
        const params = new URLSearchParams({
          contractorId: String(user?.id ?? ''),
          packageId: pkg,
          category,
          subject: subject.trim(),
        });
        const res = await api(`/api/grievances/duplicates?${params.toString()}`);
        const matches = Array.isArray(res) ? res : (res?.matches || res?.duplicates || []);
        setLiveDup(matches.length ? matches : []);
      } catch {
        setLiveDup(null); // endpoint not deployed yet — stay silent, submit still guarded by create-time check
      } finally {
        setDupChecking(false);
      }
    }, 400); // debounced while typing the subject
    return () => clearTimeout(t);
  }, [subject, pkg, category, user?.id]);

  const doSubmit = async ({ link, forceNew } = {}) => {
    setError('');
    setBusy(true);
    try {
      const created = await api('/api/grievances', {
        method: 'POST',
        body: {
          package_id: Number(pkg),
          category,
          subject: subject.trim(),
          description: description.trim(),
          amount_involved: amount ? Number(amount) : undefined,
          related_reference: reference.trim() || undefined,
          link_to: link ? Number(link) : (linkTo ? Number(linkTo) : undefined),
          // Defect 1 (integration): the backend returns 409 unless the
          // contractor confirms a re-raise or links to the earlier case.
          confirm_duplicate: forceNew ? true : undefined,
        },
      });
      // Fix pass 6: the assignment's contractor flow includes attachments
      // when raising; the form used to have no file input. Upload each
      // chosen file to the created grievance (public, not internal). A
      // failed upload does not lose the grievance — it is reported and
      // the file can be added from the detail page.
      let uploadFailed = false;
      for (const f of files) {
        const form = new FormData();
        form.append('file', f);
        form.append('is_internal', 'false');
        try {
          await api(`/api/grievances/${created.id}/attachments`, { method: 'POST', form });
        } catch {
          uploadFailed = true;
        }
      }
      if (uploadFailed) setError('Grievance created, but an attachment failed to upload — add it from the detail page.');
      if (created.duplicate_warning && !link && !linkTo && !forceNew) {
        // The grievance was already created, so do NOT navigate away and
        // lose this warning (the old code called onCreated immediately).
        // Show the warning with a way through to the created grievance.
        setDup(created.duplicate_warning);
        setLinkTo(String(created.duplicate_warning.matches[0]?.id || ''));
        setCreatedId(created.id);
        setCreatedNumber(created.number || '');
        return;
      }
      onCreated(created.id, created.number);
    } catch (err) {
      // Defect 1 (integration): 409 means the backend found a similar
      // grievance and created nothing. Show its matches in the same
      // link-or-confirm panel as the live check instead of a bare error.
      if (err.status === 409 && err.data?.duplicates?.length) {
        setLiveDup(err.data.duplicates);
        setDupBlocked(true);
        setError('');
        return;
      }
      setError(err.message || 'Could not raise the grievance');
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    // Block the submit when the live check found an earlier grievance and
    // the contractor has neither linked to it nor confirmed "submit as new".
    const matches = liveDupRef.current;
    if (matches?.length && !linkTo && !confirmNew) {
      setDupBlocked(true);
      return;
    }
    await doSubmit();
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Raise a grievance</h1>
          <p>
            It is routed automatically to the right officer for your package and category,
            and the SLA clock starts immediately (after 18:00 IST it starts next working day).
          </p>
        </div>
      </div>

      {error && <div className="err" role="alert">{error}</div>}

      {dup && (
        <div className="info" role="status">
          <strong>Possible duplicate — grievance already created.</strong> {dup.message}
          <ul style={{ margin: '8px 0 0' }}>
            {dup.matches.map((m) => (
              <li key={m.id}>
                {m.number} — {m.subject} ({m.status}, {new Date(m.submitted_at).toLocaleDateString('en-IN')})
              </li>
            ))}
          </ul>
          <p style={{ margin: '8px 0 0' }}>
            Your grievance was saved as a new case. If it is the same issue, open it and ask an officer to link it — or continue to the created grievance below.
          </p>
          <div className="btn-row">
            <button className="btn" type="button" onClick={() => createdId && onCreated(createdId, createdNumber)}>
              View created grievance →
            </button>
          </div>
        </div>
      )}

      {dupBlocked && liveDup?.length > 0 && (
        <div className="info" role="alert">
          <strong>Possible duplicate — please check before submitting.</strong>
          <ul style={{ margin: '8px 0 0' }}>
            {liveDup.map((m) => (
              <li key={m.id}>
                {m.number} — {m.subject} ({m.status}, {new Date(m.submitted_at).toLocaleDateString('en-IN')})
              </li>
            ))}
          </ul>
          <label htmlFor="link-live" style={{ marginTop: 10 }}>Link to the earlier grievance instead</label>
          <select id="link-live" value={linkChoice} onChange={(e) => setLinkChoice(e.target.value)}>
            <option value="">Choose an earlier grievance…</option>
            {liveDup.map((m) => <option key={m.id} value={m.id}>{m.number} — {m.subject}</option>)}
          </select>
          <div className="btn-row">
            <button className="btn" type="button" disabled={busy || !linkChoice}
              onClick={() => { setLinkTo(linkChoice); setDupBlocked(false); doSubmit({ link: linkChoice }); }}>
              Submit linked to {linkChoice ? liveDup.find((m) => String(m.id) === linkChoice)?.number : 'earlier grievance'}
            </button>
            <button className="btn ghost" type="button" disabled={busy}
              onClick={() => { setConfirmNew(true); setDupBlocked(false); doSubmit({ forceNew: true }); }}>
              No — submit as a new grievance
            </button>
          </div>
        </div>
      )}

      <div className="card">
        <form onSubmit={submit}>
          <h3 style={{ margin: '2px 0 0', fontSize: 14 }}>1 · Where &amp; what</h3>
          <p className="sub">The package and category decide which officer the grievance is routed to.</p>
          <div className="row">
            <div>
              <label htmlFor="pkg">Package <span className="req">*</span></label>
              <select id="pkg" value={pkg} onChange={(e) => setPkg(e.target.value)} required>
                <option value="">Select a package…</option>
                {packages.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="cat">Category <span className="req">*</span></label>
              <select id="cat" value={category} onChange={(e) => setCategory(e.target.value)} required>
                <option value="">Select a category…</option>
                {Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
          </div>

          <label htmlFor="subject">Subject <span className="req">*</span></label>
          <input id="subject" value={subject} onChange={(e) => setSubject(e.target.value)}
            placeholder="e.g. Payment for RA Bill 12 pending for 45 days" required maxLength={200} />
          <p className="muted" style={{ margin: '4px 0 0', textAlign: 'right' }}>{subject.length}/200</p>
          {dupChecking && <p className="muted" role="status" style={{ margin: '4px 0 0' }}>Checking for earlier similar grievances…</p>}
          {!dupBlocked && liveDup?.length > 0 && (
            <div className="info" role="status" style={{ marginTop: 8 }}>
              <strong>Possible duplicate.</strong> An earlier grievance on this package and category has a similar subject:
              <ul style={{ margin: '8px 0 0' }}>
                {liveDup.map((m) => (
                  <li key={m.id}>
                    {m.number} — {m.subject} ({m.status}, {new Date(m.submitted_at).toLocaleDateString('en-IN')})
                  </li>
                ))}
              </ul>
              <p style={{ margin: '8px 0 0' }}>
                If this is the same issue, link it below before submitting — otherwise you can still submit as a new grievance.
              </p>
            </div>
          )}

          <h3 style={{ margin: '18px 0 0', fontSize: 14 }}>2 · Details</h3>
          <label htmlFor="desc">Description <span className="req">*</span></label>
          <textarea id="desc" value={description} onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe the issue with dates, amounts and what you have already tried…" required />

          <div className="row">
            <div>
              <label htmlFor="amount">Amount involved (₹, optional)</label>
              <input id="amount" type="number" min="0" step="1" value={amount}
                onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 1250000" />
            </div>
            <div>
              <label htmlFor="ref">Related reference (optional)</label>
              <input id="ref" value={reference} onChange={(e) => setReference(e.target.value)}
                placeholder="e.g. RA Bill 12 / RFI-104" />
            </div>
          </div>

          <div>
            <h3 style={{ margin: '18px 0 0', fontSize: 14 }}>3 · Evidence &amp; amounts</h3>
            <label htmlFor="files">Attachments (optional — bill, RFI, photos)</label>
            <input id="files" type="file" multiple onChange={(e) => setFiles([...(e.target.files || [])])} />
            {files.length > 0 && (
              <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0 }}>
                {files.map((f, i) => (
                  <li key={`${f.name}-${i}`} className="muted" style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '2px 0' }}>
                    <Paperclip size={13} aria-hidden="true" /> {f.name} · {(f.size / 1024).toFixed(0)} KB
                  </li>
                ))}
              </ul>
            )}
          </div>

          {(dup || liveDup?.length > 0) && (
            <>
              <label htmlFor="link">Link to earlier grievance (optional — duplicate)</label>
              <select id="link" value={linkTo} onChange={(e) => { setLinkTo(e.target.value); setConfirmNew(false); }}>
                <option value="">No — submit as a new grievance</option>
                {(dup?.matches || liveDup || []).map((m) => <option key={m.id} value={m.id}>{m.number} — {m.subject}</option>)}
              </select>
            </>
          )}

          <div className="btn-row">
            <button className="btn" type="submit" disabled={busy}>
              <Send size={15} aria-hidden="true" /> {busy ? 'Submitting…' : 'Submit grievance'}
            </button>
          </div>
          <p className="muted" style={{ marginTop: 10 }}>
            After submitting, the Level 1 officer must acknowledge within 2 working days.
            You will get a notification on every status change and escalation.
          </p>
        </form>
      </div>
    </>
  );
}
