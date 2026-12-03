import { useEffect, useState } from 'react';
import { api, setToken, roleLabel } from '../api.js';

/**
 * Demo accounts, verified against backend/src/seed.js (the source of truth).
 * Two names in the task brief were WRONG and are corrected here:
 *  - "Devendra Singh" is actually Devendra Prasad (seed.js).
 *  - "Rohan Mehta" is actually Rohan Shakti (seed.js), Shakti Constructions Pvt Ltd.
 * The Rodic staff belong to "Rodic Consultants" — the organisation name
 * used by the assignment itself (README title, portal header) and now a
 * real company row in seed.js. The old fallback said just "Rodic" while
 * the contractor button showed the full "Shakti Constructions Pvt Ltd",
 * which looked like a truncated label (fix pass 3, 1 Dec 2026).
 * Shown as the standard list because GET /api/auth/demo-users is
 * intentionally disabled when NODE_ENV is 'production'
 * (backend/src/routes/auth.js) — listing users is not something a
 * production API should do. The API list is still preferred when it
 * answers (local dev); the fallback below is identical either way.
 */
const FALLBACK_DEMO_ACCOUNTS = [
  { id: 'fallback-admin', name: 'Anita Deshmukh', email: 'admin@rodic.demo', role: 'admin', company: 'Rodic Consultants' },
  { id: 'fallback-l1', name: 'Rajesh Kumar', email: 'rajesh@rodic.demo', role: 'officer_l1', company: 'Rodic Consultants' },
  { id: 'fallback-l2', name: 'Vikram Malhotra', email: 'vikram@rodic.demo', role: 'officer_l2', company: 'Rodic Consultants' },
  { id: 'fallback-l3', name: 'Devendra Prasad', email: 'devendra@rodic.demo', role: 'officer_l3', company: 'Rodic Consultants' },
  { id: 'fallback-contractor', name: 'Rohan Shakti', email: 'rohan@shakti.demo', role: 'contractor', company: 'Shakti Constructions Pvt Ltd' },
];
const FALLBACK_DEMO_PASSWORD = 'rodic123';

export default function Login({ onLogin, theme, onToggleTheme }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [demo, setDemo] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/api/auth/demo-users')
      .then(setDemo)
      .catch(() => setDemo(null)); // disabled in production — fallback list below still works
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const { token, user } = await api('/api/auth/login', {
        method: 'POST',
        body: { email: email.trim(), password },
      });
      setToken(token);
      onLogin(user);
    } catch (err) {
      setError(err.message || 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  const pickDemo = (u) => {
    setEmail(u.email);
    setPassword(demo?.password || FALLBACK_DEMO_PASSWORD);
  };

  // Defect 15: the old grouping filtered role === 'officer', but real roles
  // are officer_l1 / officer_l2 / officer_l3, so officers never matched and
  // no officer button ever rendered even when the API answered. Group by
  // role family instead. `demoUsers` falls back to the verified seed list
  // when the demo-users endpoint is unavailable (production).
  const demoUsers = demo?.users?.length ? demo.users : FALLBACK_DEMO_ACCOUNTS;
  const grouped = ['admin', 'officer', 'contractor'].map((family) => ({
    family,
    label: family === 'admin' ? 'Admin' : family === 'officer' ? 'Officers' : 'Contractors',
    users: demoUsers.filter((u) => (family === 'officer' ? u.role.startsWith('officer') : u.role === family)),
  })).filter((g) => g.users.length);

  return (
    <div className="login">
      {onToggleTheme && (
        <div className="login-theme">
          <button className="icon-btn" onClick={onToggleTheme} aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
            {theme === 'dark' ? '☀' : '☾'}
          </button>
        </div>
      )}
      <div className="card">
        <h1>RODIC <span className="brand-accent">Consultants</span></h1>
        <p className="muted" style={{ marginTop: 2 }}>Contractor Grievance Redressal Portal</p>
        <p className="muted">
          Sign in to raise a grievance, track its SLA, or resolve it as an officer.
          Demo accounts below use password <code>rodic123</code>.
        </p>

        {error && <div className="err" role="alert">{error}</div>}

        {/* Defect 9: the inputs had no `name` attributes and the email field
            used autoComplete="username", so browsers keyed saved logins
            unpredictably and could autofill a different stored email into
            the demo fields ("Invalid email or password"). With name +
            autoComplete="email" / "current-password" on a real login form,
            the browser matches the saved credential for this form's fields.
            Note: no markup can force a browser to pick one saved login over
            another for the same origin — the quick-fill buttons below are
            the one-tap override when autofill still guesses wrong. */}
        <form onSubmit={submit} method="post" autoComplete="on">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="email" value={email}
            onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" required />
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="current-password" value={password}
            onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" required />
          <div className="btn-row">
            <button className="btn" type="submit" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
        </form>

        {grouped.length > 0 && (
          <>
            <h3 style={{ margin: '22px 0 6px', fontSize: 14 }}>Demo accounts — click to fill in</h3>
            <p className="muted" style={{ margin: '0 0 4px' }}>
              Password for every demo account is <code>rodic123</code>.
            </p>
            {grouped.map((g) => (
              <div key={g.family}>
                <p className="muted" style={{ margin: '10px 0 2px' }}>{g.label}</p>
                {g.users.map((u) => (
                  <button key={u.id} type="button" className="demo-user" onClick={() => pickDemo(u)}>
                    <span className="demo-main"><b>{u.name}</b>{' '}·{' '}{roleLabel(u.role)}{' '}·{' '}{u.email}</span>
                    <span className="muted demo-company">{u.company || 'Rodic Consultants'}</span>
                  </button>
                ))}
              </div>
            ))}
          </>
        )}
      </div>
      <p className="footer">Case Study — Assignment 2 · React + Node.js/Express + PostgreSQL</p>
    </div>
  );
}
