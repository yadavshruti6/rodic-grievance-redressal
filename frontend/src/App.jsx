import { useEffect, useState, useCallback, useRef } from 'react';
import {
  LayoutDashboard, FolderKanban, PlusCircle, AlertTriangle, Bell,
  BarChart3, Map, CalendarDays, Users, ScrollText, Clock3, Menu,
  Moon, Sun, LogOut, Search, Settings,
} from 'lucide-react';
import { api, setSessionUser, roleLabel } from './api.js';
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
      { name: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { name: 'grievances', label: 'Grievances', icon: FolderKanban },
      { name: 'new', label: 'Raise Grievance', icon: PlusCircle, roles: ['contractor'] },
      { name: 'escalations', label: 'Escalations', icon: AlertTriangle, roles: ['officer_l1', 'officer_l2', 'officer_l3', 'admin'] },
      { name: 'notifications', label: 'Notifications', icon: Bell, badge: true },
    ],
  },
  {
    label: 'Insights',
    items: [
      { name: 'reports', label: 'Reports & Analytics', icon: BarChart3, roles: ['officer_l1', 'officer_l2', 'officer_l3', 'admin'] },
    ],
  },
  {
    label: 'Administration',
    items: [
      { name: 'packages', label: 'Packages & Routing', icon: Map, roles: ['admin'] },
      { name: 'holidays', label: 'Holiday Management', icon: CalendarDays, roles: ['admin'] },
      { name: 'users', label: 'User Management', icon: Users, roles: ['admin'] },
      { name: 'audit', label: 'Audit Logs', icon: ScrollText, roles: ['admin'] },
      { name: 'clock', label: 'Test Clock', icon: Clock3, roles: ['admin'], tag: 'Dev' },
      { name: 'settings', label: 'Settings', icon: Settings, roles: ['admin'] },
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
  settings: 'Settings',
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
  const searchRef = useRef(null);

  // ⌘K / Ctrl+K focuses the top search from anywhere in the app.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    writeStoredTheme(theme);
  }, [theme]);

  const applyUrlRoute = useCallback((u) => {
    setView(routeView(parseRoute(window.location.pathname, window.location.search), u));
  }, []);

  // H-1: the session lives in the HttpOnly cookie, so boot always asks
  // /me — a 401 means no session (the cookie is absent or expired).
  const loadMe = useCallback(async () => {
    try {
      const me = await api('/api/auth/me');
      setSessionUser(me);
      setUser(me);
      // Role-gated deep links (e.g. /admin) are clamped once the user is
      // known; an unknown role never renders a blank page.
      applyUrlRoute(me);
    } catch {
      setSessionUser(null);
      setUser(null);
    } finally {
      setBooting(false);
    }
  }, [applyUrlRoute]);

  useEffect(() => { loadMe(); }, [loadMe]);

  const refreshUnread = useCallback(async () => {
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
    setSessionUser(null);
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
    return <Login onLogin={(u) => { setSessionUser(u); setUser(u); applyUrlRoute(u); }} theme={theme} onToggleTheme={onToggleTheme} />;
  }

  const initials = user.name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const isAdmin = user.role === 'admin';

  const visibleNav = (item) => !item.roles || item.roles.includes(user.role);
  const isActive = (name) => view.name === name
    || (name === 'packages' && view.name === 'admin');

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">Skip to main content</a>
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
                {items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.name}
                      className={isActive(item.name) ? 'active' : ''}
                      aria-current={isActive(item.name) ? 'page' : undefined}
                      onClick={() => nav(item.name)}
                    >
                      <span className="ico" aria-hidden="true"><Icon /></span>
                      {item.label}
                      {item.badge && unread > 0 && (
                        <span className="count-badge" aria-label={`${unread} unread notifications`}>{unread}</span>
                      )}
                      {item.tag && <span className="tag">{item.tag}</span>}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>
        <div className="side-user">
          <span className="avatar" aria-hidden="true">{initials}</span>
          <span className="who"><b>{user.name}</b><span>{roleLabel(user.role)}</span></span>
          <button onClick={logout} aria-label="Sign out" title="Sign out"><LogOut size={15} aria-hidden="true" /></button>
        </div>
      </aside>

      <div className="main-col">
        <header className="topbar">
          <button className="icon-btn hamburger" aria-label="Open navigation menu" onClick={() => setDrawerOpen(true)}>
            <Menu aria-hidden="true" />
          </button>
          <div className="crumb">{VIEW_TITLES[view.name] || 'Dashboard'} <span>· Rodic Consultants</span></div>
          <div className="top-search">
            <Search size={15} style={{ position: 'absolute', margin: '11px 0 0 11px', color: 'var(--faint)', pointerEvents: 'none' }} aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              value={topSearch}
              onChange={(e) => setTopSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && topSearch.trim()) {
                  nav('grievances', { preset: { q: topSearch.trim() } });
                  setTopSearch('');
                }
              }}
              placeholder="Search grievances, packages…"
              aria-label="Search grievances"
              style={{ paddingLeft: 32, paddingRight: 40 }}
            />
            <kbd className="search-kbd" aria-hidden="true">⌘K</kbd>
          </div>
          <div className="top-actions">
            <button className="icon-btn" onClick={() => nav('notifications')} aria-label={`Notifications${unread > 0 ? `, ${unread} unread` : ''}`}>
              <Bell aria-hidden="true" />
              {unread > 0 && <span className="unread-dot" aria-hidden="true" />}
            </button>
            <button className="icon-btn" onClick={onToggleTheme} aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
              {theme === 'dark' ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
            </button>
          </div>
        </header>

        <main className="content" key={view.name} id="main-content" tabIndex={-1}>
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
            <Dashboard user={user} onOpen={(id, number) => nav('detail', { id, number })} onFilter={(f) => nav('grievances', { preset: f })} onEscalations={() => nav('escalations')} />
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
            <Admin initialTab="routing" title="Packages & Routing" subtitle="Routing rules (category + package → officers per level) and the package list. The latest rule is used when a grievance is raised; older cases keep their snapshot." visibleTabs={['routing', 'packages']} theme={theme} onThemeChange={setTheme} />
          )}
          {view.name === 'holidays' && isAdmin && (
            <Admin initialTab="holidays" title="Holiday Management" subtitle="Days the SLA clock skips, in addition to Sundays and 2nd / 4th Saturdays." visibleTabs={['holidays']} theme={theme} onThemeChange={setTheme} />
          )}
          {view.name === 'users' && isAdmin && (
            <Admin initialTab="users" title="User Management" subtitle="Officers, contractors and admins." visibleTabs={['users']} theme={theme} onThemeChange={setTheme} />
          )}
          {view.name === 'audit' && isAdmin && (
            <Admin initialTab="audit" title="Audit Logs" subtitle="Every admin config change — users, packages and routing rules — who made it and when." visibleTabs={['audit']} theme={theme} onThemeChange={setTheme} />
          )}
          {view.name === 'clock' && isAdmin && (
            <Admin initialTab="clock" title="Test Clock" subtitle="Move the server clock forward to verify SLA expiry and escalation without waiting days. Development only — disabled on the live deployment." visibleTabs={['clock']} theme={theme} onThemeChange={setTheme} />
          )}
          {view.name === 'settings' && isAdmin && (
            <Admin initialTab="settings" title="Settings" subtitle="Portal preferences and build information." visibleTabs={['settings']} theme={theme} onThemeChange={setTheme} />
          )}
          {view.name === 'admin' && isAdmin && <Admin theme={theme} onThemeChange={setTheme} />}
          {view.name === 'notifications' && (
            <Notifications onOpen={(id, number) => nav('detail', { id, number })} onRead={refreshUnread} />
          )}
        </main>

        <footer className="footer-banner">
          <div className="fb-brand">
            <span className="mark" aria-hidden="true">R</span>
            <div><b>RODIC</b><span>Grievance Redressal</span></div>
          </div>
          <div className="fb-tag">Building a Better Tomorrow Together</div>
          <div className="fb-right">
            <button className="theme-switch" type="button" role="switch" aria-checked={theme === 'dark'}
              onClick={onToggleTheme} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>
              <Sun size={14} aria-hidden="true" /><span>Light</span>
              <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
              <Moon size={14} aria-hidden="true" /><span>Dark</span>
            </button>
            <span className="fb-meta">v1.0.0 · Secure • Reliable • Transparent</span>
          </div>
        </footer>
      </div>
    </div>
  );
}
