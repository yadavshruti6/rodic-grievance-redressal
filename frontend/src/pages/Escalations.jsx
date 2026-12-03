/**
 * Escalations — the escalated and SLA-breached caseload (redesign, 3 Dec 2026).
 *
 * Officers and admins only (contractors see their own cases on the
 * grievance list; routeView enforces the gate). Two views of the same
 * list: breached cases (past the resolve deadline) and cases sitting at
 * Level 2 / Level 3 after an automatic escalation. All data comes from
 * the existing list endpoint — no new queries, no rule changes.
 */
import { useEffect, useState, useCallback, useRef } from 'react';
import { cachedApi, buildGrievanceQuery, fmtDay } from '../api.js';
import { Spinner, EmptyState, StatusBadge, LevelBadge, SlaCountdown } from '../components.jsx';

const PAGE_SIZE = 20;

export default function Escalations({ user, onOpen }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [mode, setMode] = useState('breached'); // 'breached' | 'l2' | 'l3' | 'all'
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const hasRows = useRef(false);

  const load = useCallback(async () => {
    if (!hasRows.current) setLoading(true);
    setError('');
    try {
      const query = buildGrievanceQuery({
        breached: mode === 'breached' ? true : undefined,
        level: mode === 'l2' ? 2 : mode === 'l3' ? 3 : undefined,
        page, pageSize: PAGE_SIZE,
      });
      const data = await cachedApi(`/api/grievances?${query}`, 30000);
      hasRows.current = true;
      if (Array.isArray(data)) {
        setRows(data); setTotal(data.length); setTotalPages(1);
      } else {
        setRows(Array.isArray(data.rows) ? data.rows : []);
        setTotal(data.total ?? 0);
        setTotalPages(data.total_pages ?? 1);
      }
    } catch (err) {
      setError(err.message || 'Could not load escalations');
    } finally {
      setLoading(false);
    }
  }, [mode, page]);

  useEffect(() => { load(); }, [load]);

  const pickMode = (m) => { setMode(m); setPage(1); };

  if (loading) return <Spinner label="Loading escalations…" />;
  if (error) return <div className="err" role="alert">{error} <button className="btn ghost small" onClick={load}>Retry</button></div>;

  const title = mode === 'breached' ? 'SLA-breached cases'
    : mode === 'l2' ? 'Cases at Level 2 — Project Director'
    : mode === 'l3' ? 'Cases at Level 3 — Chief Engineer'
    : 'All escalated cases';
  const sub = mode === 'breached'
    ? 'Past the resolve deadline. Escalation is automatic — these need an officer today.'
    : 'Cases that reached this level by automatic escalation when a deadline passed.';

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Escalations</h1>
          <p>{sub}</p>
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label="Escalation views">
        {[
          ['breached', 'SLA breached'],
          ['l2', 'Level 2'],
          ['l3', 'Level 3'],
          ['all', 'All grievances'],
        ].map(([key, label]) => (
          <button key={key} role="tab" className={mode === key ? 'active' : ''} onClick={() => pickMode(key)}>{label}</button>
        ))}
      </div>

      <div className="card">
        <h2>{title}</h2>
        <p className="sub">
          {total > 0 ? `${total} case${total === 1 ? '' : 's'} found.` : 'No cases in this view.'}
          {user?.role === 'admin' ? ' Admins see every case; officers see their own.' : ''}
        </p>
        {rows.length === 0 ? (
          <EmptyState icon="✅" title="Nothing here" text={mode === 'breached' ? 'No breached cases — every open grievance is still inside its SLA.' : 'No cases at this level right now.'} />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Grievance ID</th><th>Contractor</th><th>Subject</th>
                  <th>Level</th><th>Status</th><th className="num">Current deadline</th><th>SLA countdown</th><th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((g) => (
                  <tr key={g.id} className="clickable" onClick={() => onOpen(g.id, g.number)}>
                    <td><strong>{g.number}</strong></td>
                    <td>{g.company_name}</td>
                    <td>{g.subject}</td>
                    <td><LevelBadge level={g.level} breached={g.breached} /></td>
                    <td>
                      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <StatusBadge status={g.status} />
                        {g.breached && <span className="badge b-breached">Breached</span>}
                      </span>
                    </td>
                    <td className="num">{fmtDay(g.resolve_deadline)}</td>
                    <td><SlaCountdown g={g} /></td>
                    <td><button className="btn ghost small" onClick={(e) => { e.stopPropagation(); onOpen(g.id, g.number); }}>Open →</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {totalPages > 1 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '8px 4px 4px' }}>
            <p className="muted" style={{ margin: 0 }}>Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}</p>
            <div className="btn-row" style={{ margin: 0 }}>
              <button className="btn ghost small" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>← Prev</button>
              <span className="muted" style={{ alignSelf: 'center' }}>Page {page} of {totalPages}</span>
              <button className="btn ghost small" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next →</button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
