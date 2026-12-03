import { useEffect, useState, useCallback } from 'react';
import { api, setToken, getToken, roleLabel } from './api.js';
import { parseRoute, viewToPath, routeView } from './router.js';
import { readStoredTheme, writeStoredTheme, toggleTheme } from './theme.js';
import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Grievances from './pages/Grievances.jsx';
import GrievanceDetail from './pages/GrievanceDetail.jsx';
import NewGrievance from './pages/NewGrievance.jsx';
import Admin from './pages/Admin.jsx';
import Notifications from './pages/Notifications.jsx';
import Escalations from './pages/Escalations.jsx';
import Reports from './pages/Reports.jsx';
import { Spinner } from './components.jsx';

// Redesign, 3 Dec 2026: the sidebar carries all 11 navigation items.
// Role visibility matches the router gates (router.js routeView):
//  - Raise Grievance: contractors only
//  - Escalations / Reports: officers + admin
//  - Packages / Holidays / Users / Audit / Test Clock: admin only
const NAV_SECTIONS = [
  {
    label: 'Main',
    items: [
      { name: 'dashboard', label: 'Dashboard', icon: '▦' },
      { name: 'grievances', label: 'Grievances', icon: '🗂' },
      { name: 'new', label: 'Raise Grievance', icon: '+', roles: ['contractor'] },
      { name: 'escalations', label: 'Escalations', icon: '⚠', roles: ['officer_l1', 'officer_l2', 'officer_l3', 'admin'] },
      { name: 'notifications', label: 'Notifications', icon: '🔔', badge: true },
    ],
  },
  {
    label: 'Insights',
    items: [
      { name: 'reports', label: 'Reports & Analytics', icon: '📊', roles: ['officer_l1', 'officer_l2', 'officer_l3', 'admin'] },
    ],
  },
  {
    label: 'Administration',
    items: [
      { name: 'packages', label: 'Packages & Routing', icon: '🗺', roles: ['admin'] },
      { name: 'holidays', label: 'Holiday Management', icon: '📅', roles: ['admin'] },
      { name: 'users', label: 'User Management', icon: '👥', roles: ['admin'] },
      { name: 'audit', label: 'Audit Logs', icon: '📜', roles: ['admin'] },
      { name: 'clock', label: 'Test Clock', icon: '🕐', roles: ['admin'], tag: 'Dev' },
    ],
  },
];

const VIEW_TITLES = {
  dashboard: 'Dashboard',
  grievances: 'Grievances',
  detail: 'Grievance detail',
  new: 'Raise Grievance',
  escalations: 'Escalations',
  reports: 'Reports & Analytics',
  packages: 'Packages & Routing',
  holidays: 'Holiday Management',
  users: 'User Management',
  audit: 'Audit Logs',
  clock: 'Test Clock',
  admin: 'Admin',
  notifications: 'Notifications',
};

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
  // Redesign, 3 Dec 2026: theme (light default) + mobile sidebar drawer.
  const [theme, setTheme] = useState(() => readStoredTheme());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [topSearch, setTopSearch] = useState('');

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    writeStoredTheme(theme);
  }, [theme]);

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
    setDrawerOpen(false);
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

  const onToggleTheme = () => setTheme((t) => toggleTheme(t));

  if (booting) {
    return (
      <div className="wrap"><Spinner label="Loading the portal…" /></div>
    );
  }

  if (!user) {
    // Fix pass 4: a deep link survives sign-in — after login the view
    // comes from the URL the user arrived on, not always the dashboard.
    return <Login onLogin={(u) => { setUser(u); applyUrlRoute(u); }} theme={theme} onToggleTheme={onToggleTheme} />;
  }

  const initials = user.name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const isAdmin = user.role === 'admin';

  const visibleNav = (item) => !item.roles || item.roles.includes(user.role);
  const isActive = (name) => view.name === name
    || (name === 'packages' && view.name === 'admin');

  return (
    <div className="app-shell">
      {drawerOpen && (
        <button className="drawer-backdrop" aria-label="Close navigation menu" onClick={() => setDrawerOpen(false)} />
      )}
      <aside className={`sidebar${drawerOpen ? ' open' : ''}`} aria-label="Main navigation">
        <div className="brand">
          <span className="mark" aria-hidden="true">R</span>
          <div className="name">RODIC <span>Consultants</span><small>Grievance Redressal Portal</small></div>
        </div>
        <nav>
          {NAV_SECTIONS.map((section) => {
            const items = section.items.filter(visibleNav);
            if (items.length === 0) return null;
            return (
              <div key={section.label}>
                <div className="nav-section">{section.label}</div>
                {items.map((item) => (
                  <button
                    key={item.name}
                    className={isActive(item.name) ? 'active' : ''}
                    aria-current={isActive(item.name) ? 'page' : undefined}
                    onClick={() => nav(item.name)}
                  >
                    <span className="ico" aria-hidden="true">{item.icon}</span>
                    {item.label}
                    {item.badge && unread > 0 && (
                      <span className="count-badge" aria-label={`${unread} unread notifications`}>{unread}</span>
                    )}
                    {item.tag && <span className="tag">{item.tag}</span>}
                  </button>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="side-user">
          <span className="avatar" aria-hidden="true">{initials}</span>
          <span className="who"><b>{user.name}</b><span>{roleLabel(user.role)}</span></span>
          <button onClick={logout}>Sign out</button>
        </div>
      </aside>

      <div className="main-col">
        <header className="topbar">
          <button className="icon-btn hamburger" aria-label="Open navigation menu" onClick={() => setDrawerOpen(true)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          </button>
          <div className="crumb">{VIEW_TITLES[view.name] || 'Dashboard'} <span>· Rodic Consultants</span></div>
          <div className="top-search">
            <input
              type="search"
              value={topSearch}
              onChange={(e) => setTopSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && topSearch.trim()) {
                  nav('grievances', { preset: { q: topSearch.trim() } });
                  setTopSearch('');
                }
              }}
              placeholder="Search grievance number or subject…"
              aria-label="Search grievances"
            />
          </div>
          <div className="top-actions">
            <button className="icon-btn" onClick={() => nav('notifications')} aria-label={`Notifications${unread > 0 ? `, ${unread} unread` : ''}`}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" /></svg>
              {unread > 0 && <span className="unread-dot" aria-hidden="true" />}
            </button>
            <button className="icon-btn" onClick={onToggleTheme} aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
              {theme === 'dark' ? (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
              ) : (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z" /></svg>
              )}
            </button>
          </div>
        </header>

        <main className="content">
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
          {view.name === 'escalations' && (
            <Escalations user={user} onOpen={(id, number) => nav('detail', { id, number })} />
          )}
          {view.name === 'reports' && (
            <Reports onOpen={(id, number) => nav('detail', { id, number })} />
          )}
          {view.name === 'packages' && isAdmin && (
            <Admin initialTab="routing" title="Packages & Routing" subtitle="Routing rules (category + package → officers per level) and the package list. The latest rule is used when a grievance is raised; older cases keep their snapshot." visibleTabs={['routing', 'packages']} />
          )}
          {view.name === 'holidays' && isAdmin && (
            <Admin initialTab="holidays" title="Holiday Management" subtitle="Days the SLA clock skips, in addition to Sundays and 2nd / 4th Saturdays." visibleTabs={['holidays']} />
          )}
          {view.name === 'users' && isAdmin && (
            <Admin initialTab="users" title="User Management" subtitle="Officers, contractors and admins. New users get the demo password rodic123 — change it before any real use." visibleTabs={['users']} />
          )}
          {view.name === 'audit' && isAdmin && (
            <Admin initialTab="audit" title="Audit Logs" subtitle="Every admin config change — users, packages and routing rules — who made it and when." visibleTabs={['audit']} />
          )}
          {view.name === 'clock' && isAdmin && (
            <Admin initialTab="clock" title="Test Clock" subtitle="Move the server clock forward to verify SLA expiry and escalation without waiting days. Development only — disabled on the live deployment." visibleTabs={['clock']} />
          )}
          {view.name === 'admin' && isAdmin && <Admin />}
          {view.name === 'notifications' && (
            <Notifications onOpen={(id, number) => nav('detail', { id, number })} onRead={refreshUnread} />
          )}
        </main>

        <footer className="footer">
          Rodic Consultants · Contractor Grievance Redressal (Case Study — Assignment 2) ·
          Built by Shruti Yadav · React + Node.js/Express + PostgreSQL
        </footer>
      </div>
    </div>
  );
}
