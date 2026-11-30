import { useEffect, useState, useCallback } from 'react';
import { api, setToken, getToken, roleLabel } from './api.js';
import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Grievances from './pages/Grievances.jsx';
import GrievanceDetail from './pages/GrievanceDetail.jsx';
import NewGrievance from './pages/NewGrievance.jsx';
import Admin from './pages/Admin.jsx';
import Notifications from './pages/Notifications.jsx';
import { Spinner } from './components.jsx';

export default function App() {
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(true);
  const [view, setView] = useState({ name: 'dashboard' });
  const [unread, setUnread] = useState(0);

  const loadMe = useCallback(async () => {
    if (!getToken()) { setBooting(false); return; }
    try {
      const me = await api('/api/auth/me');
      setUser(me);
    } catch {
      setToken(null);
      setUser(null);
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => { loadMe(); }, [loadMe]);

  const refreshUnread = useCallback(async () => {
    if (!getToken()) return;
    try {
      const { unread: n } = await api('/api/notifications/unread-count');
      setUnread(n);
    } catch { /* notifications are best-effort */ }
  }, []);

  useEffect(() => {
    if (!user) return;
    refreshUnread();
    const t = setInterval(refreshUnread, 30000);
    return () => clearInterval(t);
  }, [user, refreshUnread]);

  const nav = (name, extra = {}) => {
    setView({ name, ...extra });
    window.scrollTo({ top: 0 });
  };

  const logout = async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
    setToken(null);
    setUser(null);
    setUnread(0);
    setView({ name: 'dashboard' });
  };

  if (booting) {
    return (
      <div className="wrap"><Spinner label="Loading the portal…" /></div>
    );
  }

  if (!user) {
    return <Login onLogin={(u) => { setUser(u); setView({ name: 'dashboard' }); }} />;
  }

  const initials = user.name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const isAdmin = user.role === 'admin';
  const isContractor = user.role === 'contractor';

  return (
    <>
      <header className="topbar">
        <div className="brand">RODIC <span>Consultants</span><small>Grievance Redressal Portal</small></div>
        <nav aria-label="Main">
          <button className={view.name === 'dashboard' ? 'active' : ''} onClick={() => nav('dashboard')}>Dashboard</button>
          <button className={view.name === 'grievances' ? 'active' : ''} onClick={() => nav('grievances')}>Grievances</button>
          {!isContractor && (
            <button className={view.name === 'new' ? 'active' : ''} disabled style={{ display: 'none' }}>Raise</button>
          )}
          {isContractor && (
            <button className={view.name === 'new' ? 'active' : ''} onClick={() => nav('new')}>+ Raise grievance</button>
          )}
          {isAdmin && (
            <button className={view.name === 'admin' ? 'active' : ''} onClick={() => nav('admin')}>Admin</button>
          )}
          <button className={view.name === 'notifications' ? 'active' : ''} onClick={() => nav('notifications')}>
            Notifications{unread > 0 ? <span className="unread-dot" aria-label={`${unread} unread`} /> : null}
          </button>
        </nav>
        <div className="user">
          <span className="avatar" aria-hidden="true">{initials}</span>
          <span>{user.name} · {roleLabel(user.role)}</span>
          <button onClick={logout}>Sign out</button>
        </div>
      </header>

      <main className="wrap">
        <div className="banner">
          <strong>Demo build — sample data.</strong> All grievances, companies, officers and holidays
          shown are clearly-labelled seed data for the Rodic case-study evaluation. Server time is
          Indian Standard Time (Asia/Kolkata).
        </div>

        {view.name === 'dashboard' && (
          <Dashboard user={user} onOpen={(id) => nav('detail', { id })} onFilter={(f) => nav('grievances', { preset: f })} />
        )}
        {view.name === 'grievances' && (
          <Grievances user={user} preset={view.preset} onOpen={(id) => nav('detail', { id })} onNew={() => nav('new')} />
        )}
        {view.name === 'detail' && (
          <GrievanceDetail user={user} id={view.id} onBack={() => nav('grievances')} onOpen={(id) => nav('detail', { id })} />
        )}
        {view.name === 'new' && (
          <NewGrievance user={user} onCreated={(id) => nav('detail', { id })} />
        )}
        {view.name === 'admin' && isAdmin && <Admin user={user} />}
        {view.name === 'notifications' && (
          <Notifications onOpen={(id) => nav('detail', { id })} onRead={refreshUnread} />
        )}
      </main>

      <footer className="footer">
        Rodic Consultants · Contractor Grievance Redressal (Case Study — Assignment 2) ·
        Built by Shruti Yadav · React + Node.js/Express + PostgreSQL
      </footer>
    </>
  );
}
