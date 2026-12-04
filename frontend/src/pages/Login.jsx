import { useEffect, useState } from 'react';
import { Sun, Moon, ShieldCheck, UserRound, Building2, LogIn, Mail, Lock, HardHat } from 'lucide-react';
import { api, roleLabel } from '../api.js';
import { demoEnabled } from '../demo.js';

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
 *
 * C-1 demo gating: this list (and the password below) render ONLY when
 * `demoEnabled()` is true — Vite dev mode or a localhost host. A
 * production build shows NO demo list, NO demo password and NO demo
 * hint. The API list is still preferred when it answers (local dev);
 * the fallback below is identical either way. The backend disables
 * GET /api/auth/demo-users when NODE_ENV is 'production' (see
 * backend/src/routes/auth.js) — listing users is not something a
 * production API should do.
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

  // C-1: demo UI only in dev / localhost. In production `showDemo` is
  // false, so no demo list is fetched and nothing demo-related renders.
  const showDemo = demoEnabled();

  useEffect(() => {
    if (!showDemo) return;
    api('/api/auth/demo-users')
      .then(setDemo)
      .catch(() => setDemo(null)); // disabled in production — fallback list below still works in dev
  }, [showDemo]);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      // H-1: the login response still carries a token for API clients,
      // but the browser ignores it — the session arrives as an HttpOnly
      // cookie, and no token is ever stored in localStorage.
      const { user } = await api('/api/auth/login', {
        method: 'POST',
        body: { email: email.trim(), password },
      });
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

  // C-1: in production the demo list is empty by construction — the
  // fallback list is dev-only too, so a production build can never
  // render a demo account, even if the API answered.
  const demoUsers = showDemo ? (demo?.users?.length ? demo.users : FALLBACK_DEMO_ACCOUNTS) : [];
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
            {theme === 'dark' ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
          </button>
        </div>
      )}
      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4 }}>
          <span style={{ width: 42, height: 42, borderRadius: 12, background: 'var(--accent)', color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 20, flexShrink: 0 }} aria-hidden="true">R</span>
          <div>
            <h1 style={{ margin: 0 }}>RODIC <span className="brand-accent">Consultants</span></h1>
            <p className="muted" style={{ margin: 0 }}>Contractor Grievance Redressal Portal</p>
          </div>
        </div>
        <p className="muted">
          Sign in to raise a grievance, track its SLA, or resolve it as an officer.
          {showDemo && <> Demo accounts below use password <code>rodic123</code>.</>}
        </p>

        <div className="login-context">
          <HardHat size={16} aria-hidden="true" />
          <span>Built for infrastructure projects — payment delays, RFI and
          inspection delays, drawing approvals, land and site hindrances,
          utility shifting and extension-of-time claims, tracked package by
          package against working-day SLAs.</span>
        </div>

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
          <div style={{ position: 'relative' }}>
            <Mail size={15} style={{ position: 'absolute', left: 11, top: 12, color: 'var(--faint)', pointerEvents: 'none' }} aria-hidden="true" />
            <input id="email" name="email" type="email" autoComplete="email" value={email}
              onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" required style={{ paddingLeft: 33 }} />
          </div>
          <label htmlFor="password">Password</label>
          <div style={{ position: 'relative' }}>
            <Lock size={15} style={{ position: 'absolute', left: 11, top: 12, color: 'var(--faint)', pointerEvents: 'none' }} aria-hidden="true" />
            <input id="password" name="password" type="password" autoComplete="current-password" value={password}
              onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" required style={{ paddingLeft: 33 }} />
          </div>
          <div className="btn-row">
            <button className="btn" type="submit" disabled={busy} style={{ flex: 1, justifyContent: 'center' }}>
              <LogIn size={15} aria-hidden="true" /> {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
        </form>

        {/* C-1: the whole demo block (heading, password hint, buttons)
            renders only in dev / localhost. Production shows just the
            sign-in form above. */}
        {showDemo && grouped.length > 0 && (
          <>
            <h3 style={{ margin: '22px 0 6px', fontSize: 14 }}>Demo accounts — click to fill in</h3>
            <p className="muted" style={{ margin: '0 0 4px' }}>
              Password for every demo account is <code>rodic123</code>.
            </p>
            {grouped.map((g) => (
              <div key={g.family}>
                <p className="muted" style={{ margin: '10px 0 2px' }}>{g.label}</p>
                {g.users.map((u) => {
                  const RoleIcon = u.role === 'admin' ? ShieldCheck : u.role === 'contractor' ? Building2 : UserRound;
                  return (
                    <button key={u.id} type="button" className="demo-user" onClick={() => pickDemo(u)}>
                      <span className="demo-main"><RoleIcon aria-hidden="true" /><span><b>{u.name}</b>{' '}·{' '}{roleLabel(u.role)}{' '}·{' '}{u.email}</span></span>
                      <span className="muted demo-company">{u.company || 'Rodic Consultants'}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </>
        )}
      </div>
      <p className="footer">Case Study — Assignment 2 · React + Node.js/Express + PostgreSQL</p>
    </div>
  );
}
