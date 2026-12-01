import { useEffect, useState, useCallback } from 'react';
import { api, setToken, getToken, roleLabel } from './api.js';
import { parseRoute, viewToPath, routeView } from './router.js';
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
  // Fix pass 4: the initial view comes from the URL, so a deep link such
  // as /grievances/GRV-2026-0007 (or a refresh on a detail page) opens
  // that view instead of always landing on the dashboard.
  const [view, setView] = useState(() => parseRoute(window.location.pathname, window.location.search));
  const [unread, setUnread] = useState(0);
  // Shown when a deep-linked grievance does not exist: the list, with a
  // clear note — never a blank page (fix pass 4).
  const [routeNotice, setRouteNotice] = useState('');

  const applyUrlRoute = useCallback((u) => {
    setView(routeView(parseRoute(window.location.pathname, window.location.search), u));
  }, []);

  const loadMe = useCallback(async () => {
    if (!getToken()) { setBooting(false); return; }
    try {
      const me = await api('/api/auth/me');
      setUser(me);
      // Role-gated deep links (e.g. /admin) are clamped once the user is
      // known; an unknown role never renders a blank page.
      applyUrlRoute(me);
    } catch {
      setToken(null);
      setUser(null);
    } finally {
      setBooting(false);
    }
  }, [applyUrlRoute]);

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

  // Fix pass 4: every in-app navigation writes the matching URL, and
  // browser back/forward re-reads the view from the URL.
  const nav = (name, extra = {}) => {
    const next = routeView({ name, ...extra }, user);
    setView(next);
    setRouteNotice('');
    const path = viewToPath(next);
    if (window.location.pathname + window.location.search !== path) {
      window.history.pushState(null, '', path);
    }
    window.scrollTo({ top: 0 });
  };

  useEffect(() => {
    const onPop = () => {
      setRouteNotice('');
      setView(routeView(parseRoute(window.location.pathname, window.location.search), user));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [user]);

  // A deep-linked grievance that does not exist: show the list with a
  // clear note instead of a blank or error-only page (fix pass 4).
  const handleNotFound = useCallback((segment) => {
    nav('grievances');
    setRouteNotice(`Grievance ${segment} was not found — showing all grievances.`);
  }, [nav]);

  const logout = async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
    setToken(null);
    setUser(null);
    setUnread(0);
    setRouteNotice('');
    setView({ name: 'dashboard' });
    if (window.location.pathname !== '/') window.history.pushState(null, '', '/');
  };

  if (booting) {
    return (
      <div className="wrap"><Spinner label="Loading the portal…" /></div>
    );
  }

  if (!user) {
    // Fix pass 4: a deep link survives sign-in — after login the view
    // comes from the URL the user arrived on, not always the dashboard.
    return <Login onLogin={(u) => { setUser(u); applyUrlRoute(u); }} />;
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

        {routeNotice && (
          <div className="ok" role="status" style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
            <span>{routeNotice}</span>
            <button className="btn ghost small" onClick={() => setRouteNotice('')}>Dismiss</button>
          </div>
        )}

        {view.name === 'dashboard' && (
          <Dashboard user={user} onOpen={(id, number) => nav('detail', { id, number })} onFilter={(f) => nav('grievances', { preset: f })} />
        )}
        {view.name === 'grievances' && (
          <Grievances user={user} preset={view.preset} onOpen={(id, number) => nav('detail', { id, number })} onNew={() => nav('new')} />
        )}
        {view.name === 'detail' && (
          <GrievanceDetail user={user} id={view.id} onBack={() => nav('grievances')} onOpen={(id, number) => nav('detail', { id, number })} onNotFound={handleNotFound} />
        )}
        {view.name === 'new' && (
          <NewGrievance user={user} onCreated={(id, number) => nav('detail', { id, number })} />
        )}
        {view.name === 'admin' && isAdmin && <Admin user={user} />}
        {view.name === 'notifications' && (
          <Notifications onOpen={(id, number) => nav('detail', { id, number })} onRead={refreshUnread} />
        )}
      </main>

      <footer className="footer">
        Rodic Consultants · Contractor Grievance Redressal (Case Study — Assignment 2) ·
        Built by Shruti Yadav · React + Node.js/Express + PostgreSQL
      </footer>
    </>
  );
}
