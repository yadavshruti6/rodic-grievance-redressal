import { useEffect, useState } from 'react';
import { api, CATEGORIES } from '../api.js';

export default function NewGrievance({ onCreated }) {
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

  useEffect(() => {
    api('/api/packages').then(setPackages).catch((err) => setError(err.message));
  }, []);

  const submit = async (e) => {
    e.preventDefault();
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
          link_to: linkTo ? Number(linkTo) : undefined,
        },
      });
      if (created.duplicate_warning) {
        setDup(created.duplicate_warning);
        setLinkTo(String(created.duplicate_warning.matches[0]?.id || ''));
      }
      onCreated(created.id);
    } catch (err) {
      setError(err.message || 'Could not raise the grievance');
    } finally {
      setBusy(false);
    }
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
          <strong>Possible duplicate.</strong> {dup.message}
          <ul style={{ margin: '8px 0 0' }}>
            {dup.matches.map((m) => (
              <li key={m.id}>
                {m.number} — {m.subject} ({m.status}, {new Date(m.submitted_at).toLocaleDateString('en-IN')})
              </li>
            ))}
          </ul>
          <p style={{ margin: '8px 0 0' }}>
            If this is the same issue, link it below — otherwise submit as a new grievance.
          </p>
        </div>
      )}

      <div className="card">
        <form onSubmit={submit}>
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

          {dup && (
            <>
              <label htmlFor="link">Link to earlier grievance (optional — duplicate)</label>
              <select id="link" value={linkTo} onChange={(e) => setLinkTo(e.target.value)}>
                <option value="">No — submit as a new grievance</option>
                {dup.matches.map((m) => <option key={m.id} value={m.id}>{m.number} — {m.subject}</option>)}
              </select>
            </>
          )}

          <div className="btn-row">
            <button className="btn" type="submit" disabled={busy}>
              {busy ? 'Submitting…' : 'Submit grievance'}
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
