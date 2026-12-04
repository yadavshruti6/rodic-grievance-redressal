/**
 * URL-driven routing (fix pass 4, 1 Dec 2026; sidebar routes added
 * in the Charcoal + Orange redesign, 3 Dec 2026).
 *
 * Every view has a path, the address bar is updated on navigation,
 * and the initial view is read back from the URL (including through
 * the browser's back/forward buttons via popstate).
 *
 * Pure functions only — no React, no DOM — so they are unit-testable
 * under plain Node (see router.test.js).
 *
 * Route map:
 *   /                          → dashboard
 *   /dashboard                 → dashboard
 *   /grievances                → grievance list (optional ?level=&age=&status=&category=&breached=&q= preset)
 *   /grievances/new            → raise a grievance (contractors only)
 *   /grievances/:segment       → detail view; :segment is a numeric id
 *                                (7) or a grievance number (GRV-2026-0007)
 *   /escalations               → escalated / breached cases (officers + admin)
 *   /reports                   → reports & analytics (officers + admin)
 *   /packages                  → packages & routing (admins only)
 *   /holidays                  → holiday management (admins only)
 *   /users                     → user management (admins only)
 *   /audit                     → audit logs (admins only)
 *   /clock                     → test clock (admins only)
 *   /settings                  → settings (admins only)
 *   /admin                     → admin, all tabs (admins only)
 *   /notifications             → notifications
 *   anything else              → dashboard (never a blank page)
 */

// A grievance "id" in the URL is either a numeric database id or the
// human grievance number shown in the UI (GRV-2026-0007). The backend's
// GET /api/grievances/:id only accepts numbers, so a number segment is
// resolved to its numeric id by GrievanceDetail via the list search.
export const isNumericId = (seg) => /^\d+$/.test(String(seg || ''));

const cleanPath = (pathname) => {
  const p = String(pathname || '/').replace(/\/+$/, '');
  return p === '' ? '/' : p;
};

/** Parse a location into the view object App.jsx renders. */
export function parseRoute(pathname, search = '') {
  const path = cleanPath(pathname);
  const params = new URLSearchParams(search || '');

  if (path === '/' || path === '/dashboard') return { name: 'dashboard' };
  if (path === '/admin') return { name: 'admin' };
  if (path === '/notifications') return { name: 'notifications' };
  if (path === '/escalations') return { name: 'escalations' };
  if (path === '/reports') return { name: 'reports' };
  if (path === '/packages') return { name: 'packages' };
  if (path === '/holidays') return { name: 'holidays' };
  if (path === '/users') return { name: 'users' };
  if (path === '/audit') return { name: 'audit' };
  if (path === '/clock') return { name: 'clock' };
  if (path === '/settings') return { name: 'settings' };
  if (path === '/grievances/new') return { name: 'new' };
  if (path === '/grievances') {
    // Dashboard "view" shortcuts (level / ageing bucket) travel as
    // query params so a filtered list is shareable and refresh-safe.
    const preset = {};
    if (params.get('level')) preset.level = params.get('level');
    if (params.get('age')) preset.ageBucket = params.get('age');
    if (params.get('status')) preset.status = params.get('status');
    if (params.get('category')) preset.category = params.get('category');
    if (params.get('breached') === 'true') preset.breached = true;
    if (params.get('q')) preset.q = params.get('q');
    return Object.keys(preset).length > 0
      ? { name: 'grievances', preset }
      : { name: 'grievances' };
  }
  const detail = path.match(/^\/grievances\/([^/]+)$/);
  if (detail) return { name: 'detail', id: decodeURIComponent(detail[1]) };
  return { name: 'dashboard' };
}

/** The canonical path for a view object (used with history.pushState). */
export function viewToPath(view) {
  switch (view?.name) {
    case 'dashboard':
      return '/dashboard';
    case 'grievances': {
      const params = new URLSearchParams();
      if (view.preset?.level) params.set('level', String(view.preset.level));
      if (view.preset?.ageBucket) params.set('age', view.preset.ageBucket);
      if (view.preset?.status) params.set('status', view.preset.status);
      if (view.preset?.category) params.set('category', view.preset.category);
      if (view.preset?.breached) params.set('breached', 'true');
      if (view.preset?.q) params.set('q', view.preset.q);
      const qs = params.toString();
      return qs ? `/grievances?${qs}` : '/grievances';
    }
    case 'detail':
      // Prefer the human grievance number in the URL when the caller
      // knows it; fall back to the numeric id (both resolve in the app).
      return `/grievances/${encodeURIComponent(view.number || view.id)}`;
    case 'new':
      return '/grievances/new';
    case 'escalations':
      return '/escalations';
    case 'reports':
      return '/reports';
    case 'packages':
      return '/packages';
    case 'holidays':
      return '/holidays';
    case 'users':
      return '/users';
    case 'audit':
      return '/audit';
    case 'clock':
      return '/clock';
    case 'settings':
      return '/settings';
    case 'admin':
      return '/admin';
    case 'notifications':
      return '/notifications';
    default:
      return '/dashboard';
  }
}

/**
 * Role-gated views fall back to the dashboard instead of rendering
 * nothing: only admins see the admin pages, only contractors raise
 * grievances, and escalations/reports are officer + admin views
 * (contractors see their own cases on the grievance list instead).
 * `user` is the signed-in user object (or null before sign-in).
 */
export function routeView(view, user) {
  if (!view || typeof view.name !== 'string') return { name: 'dashboard' };
  const adminOnly = ['admin', 'packages', 'holidays', 'users', 'audit', 'clock', 'settings'];
  if (adminOnly.includes(view.name) && user?.role !== 'admin') return { name: 'dashboard' };
  if ((view.name === 'escalations' || view.name === 'reports') && user?.role === 'contractor') {
    return { name: 'dashboard' };
  }
  if (view.name === 'new' && user?.role !== 'contractor') return { name: 'dashboard' };
  return view;
}
