/**
 * URL-driven routing (fix pass 4, 1 Dec 2026).
 *
 * The app used to keep its view in internal React state only: in-app
 * navigation never updated the address bar, and opening a deep link such
 * as /grievances/GRV-2026-0007 (or refreshing on a detail page) served
 * index.html via the Vercel rewrite but always rendered the Dashboard.
 * Every view now has a path, the address bar is updated on navigation,
 * and the initial view is read back from the URL (including through the
 * browser's back/forward buttons via popstate).
 *
 * Pure functions only — no React, no DOM — so they are unit-testable
 * under plain Node (see router.test.js).
 *
 * Route map:
 *   /                          → dashboard
 *   /dashboard                 → dashboard
 *   /grievances                → grievance list (optional ?level=&age=&status=&category= preset)
 *   /grievances/new            → raise a grievance (contractors only)
 *   /grievances/:segment       → detail view; :segment is a numeric id
 *                                (7) or a grievance number (GRV-2026-0007)
 *   /admin                     → admin (admins only)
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
  if (path === '/grievances/new') return { name: 'new' };
  if (path === '/grievances') {
    // Dashboard "view" shortcuts (level / ageing bucket) travel as
    // query params so a filtered list is shareable and refresh-safe.
    const preset = {};
    if (params.get('level')) preset.level = params.get('level');
    if (params.get('age')) preset.ageBucket = params.get('age');
    if (params.get('status')) preset.status = params.get('status');
    if (params.get('category')) preset.category = params.get('category');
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
      const qs = params.toString();
      return qs ? `/grievances?${qs}` : '/grievances';
    }
    case 'detail':
      // Prefer the human grievance number in the URL when the caller
      // knows it; fall back to the numeric id (both resolve in the app).
      return `/grievances/${encodeURIComponent(view.number || view.id)}`;
    case 'new':
      return '/grievances/new';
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
 * nothing: only admins see /admin, only contractors raise grievances.
 * `user` is the signed-in user object (or null before sign-in).
 */
export function routeView(view, user) {
  if (!view || typeof view.name !== 'string') return { name: 'dashboard' };
  if (view.name === 'admin' && user?.role !== 'admin') return { name: 'dashboard' };
  if (view.name === 'new' && user?.role !== 'contractor') return { name: 'dashboard' };
  return view;
}
