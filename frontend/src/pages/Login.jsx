import { useEffect, useState } from 'react';
import { api, setToken } from '../api.js';

export default function Login({ onLogin }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [demo, setDemo] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/api/auth/demo-users')
      .then(setDemo)
      .catch(() => setDemo(null)); // disabled in production — manual sign-in still works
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
    setPassword(demo?.password || 'rodic123');
  };

  const grouped = demo
    ? ['admin', 'officer', 'contractor'].map((role) => ({
        role,
        users: demo.users.filter((u) => u.role === role),
      })).filter((g) => g.users.length)
    : [];

  return (
    <div className="login">
      <div className="card">
        <h1>RODIC <span style={{ color: '#b7791f' }}>Consultants</span></h1>
        <p className="muted" style={{ marginTop: 2 }}>Contractor Grievance Redressal Portal</p>
        <p className="muted">
          Sign in to raise a grievance, track its SLA, or resolve it as an officer.
          Demo accounts below use password <code>rodic123</code>.
        </p>

        {error && <div className="err" role="alert">{error}</div>}

        <form onSubmit={submit}>
          <label htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="username" value={email}
            onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" required />
          <label htmlFor="password">Password</label>
          <input id="password" type="password" autoComplete="current-password" value={password}
            onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" required />
          <div className="btn-row">
            <button className="btn" type="submit" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
        </form>

        {demo && grouped.length > 0 && (
          <>
            <h3 style={{ margin: '22px 0 6px', fontSize: 14 }}>Demo accounts — click to fill in</h3>
            {grouped.map((g) => (
              <div key={g.role}>
                <p className="muted" style={{ margin: '10px 0 2px', textTransform: 'capitalize' }}>{g.role}s</p>
                {g.users.map((u) => (
                  <button key={u.id} type="button" className="demo-user" onClick={() => pickDemo(u)}>
                    <span><b>{u.name}</b> · {u.email}</span>
                    <span className="muted">{u.company || 'Rodic'}</span>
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
