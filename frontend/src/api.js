/**
 * API client. In local dev the Vite proxy forwards /api to :4000.
 * In production set VITE_API_URL to the deployed backend URL.
 */
// import.meta.env exists under Vite; under plain Node (unit tests) it
// does not, so the optional chain keeps this module importable there.
const API_URL = import.meta.env?.VITE_API_URL || '';

/**
 * Absolute URL for a path. File downloads (PDF/Excel/attachments) bypass
 * `api()` because they need a raw fetch for the blob — they used to use
 * relative `/api/...` URLs, which work in local dev (Vite proxy) but on
 * Vercel hit the SPA rewrite (vercel.json sends every path to
 * /index.html) and returned HTML instead of the file. Always build
 * download URLs with this helper.
 */
export const apiUrl = (path) => `${API_URL}${path}`;

let token = localStorage.getItem('rodic_token') || null;

/** Last `Date` response header seen from the API — the server's own clock
 * (defect 17: the only server-time source the current API exposes). */
let lastServerTime = null;
export function getLastServerTime() { return lastServerTime; }

/**
 * Tiny in-memory GET cache (defect 8). Lists/detail used to refetch from the
 * (slow, free-tier) backend on EVERY navigation, so each view showed a full
 * "Loading…" skeleton for ~8–12 s. Cached GETs are reused within `ttlMs`;
 * mutations invalidate the affected keys instead of refetching everything.
 *
 * Fix pass 3 (1 Dec 2026) — the cache used to be keyed by URL only, so
 * after a sign-out + sign-in as a different user the dashboard briefly
 * served the PREVIOUS user's role-scoped figures (a contractor saw the
 * admin's global figures, including other companies' grievances, until
 * Refresh was clicked). Two guards now: entries are namespaced by the
 * current session token, AND the whole cache is cleared whenever the
 * token changes (login, logout, user switch). A stale entry can therefore
 * never be served to another user — see frontend/src/api.test.js.
 */
const getCache = new Map(); // namespaced key -> { at, data }
const cacheKey = (path) => `${token || 'anon'}::${path}`;
const cachePath = (key) => key.slice(key.indexOf('::') + 2);
export function cachedApi(path, ttlMs = 30000) {
  const key = cacheKey(path);
  const hit = getCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return Promise.resolve(hit.data);
  return api(path).then((data) => {
    getCache.set(key, { at: Date.now(), data });
    return data;
  });
}
export function invalidateCache(prefix) {
  for (const key of [...getCache.keys()]) {
    if (!prefix || cachePath(key).startsWith(prefix)) getCache.delete(key);
  }
}

export function setToken(t) {
  // A token change means a different session (login / logout / user
  // switch): drop every cached response with it, so the next user never
  // sees the previous user's data (fix pass 3).
  if (t !== token) getCache.clear();
  token = t;
  if (t) localStorage.setItem('rodic_token', t);
  else localStorage.removeItem('rodic_token');
}
export function getToken() { return token; }

/**
 * Fetch the admin config audit trail (fix pass 9). Deliberately NOT
 * cached: the Admin audit tab must show the latest rows after every
 * admin mutation, and a cached list is exactly how the tab used to go
 * stale until a full page reload. Callers refetch on demand (tab open,
 * after a mutation, manual Refresh) — see pages/Admin.jsx.
 */
export const fetchAdminAudit = () => api('/api/admin/audit');

/**
 * Admin package / holiday deletion (fix pass 10). Thin wrappers so the
 * request shape (DELETE + URL-encoded identifier) and the server's
 * error text — e.g. the 400 naming the routing rules that still use a
 * package — are unit-tested in delete-confirm.test.js.
 */
export const deleteAdminPackage = (code) => api(`/api/admin/packages/${encodeURIComponent(code)}`, { method: 'DELETE' });
export const deleteAdminHoliday = (id) => api(`/api/admin/holidays/${id}`, { method: 'DELETE' });

export async function api(path, { method = 'GET', body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const opts = { method, headers };
  if (form) opts.body = form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`${API_URL}${path}`, opts);
  } catch {
    // The API is unreachable (server down, wrong VITE_API_URL, offline).
    // Say so plainly instead of leaking a bare "Failed to fetch".
    throw new Error('Could not reach the server. Check that the API is running and VITE_API_URL is correct.');
  }
  const text = await res.text();
  // Capture the server's clock from the response Date header (defect 17).
  const dateHeader = res.headers.get('Date');
  if (dateHeader) {
    const d = new Date(dateHeader);
    if (!Number.isNaN(d.getTime())) lastServerTime = d;
  }
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—');
export const fmtDay = (iso) => (iso ? new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—');

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const ISO_IN_TEXT_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z/g;
/**
 * Format a bare audit/notification value for display (defect 6, 1 Dec
 * 2026): raw ISO timestamps such as 2026-12-03T12:30:00.000Z used to be
 * shown to users verbatim. ISO-looking values become IST; anything else
 * passes through untouched.
 */
export const fmtValue = (v) => (typeof v === 'string' && ISO_RE.test(v) ? fmtDate(v) : (v ?? '—'));
/** Replace ISO timestamps embedded in free text (notification bodies)
 * with IST-formatted ones. */
export const fmtTextDates = (text) => (typeof text === 'string'
  ? text.replace(ISO_IN_TEXT_RE, (m) => fmtDate(m))
  : text);

export const roleLabel = (role) => ({
  admin: 'Admin',
  officer_l1: 'Officer · Level 1',
  officer_l2: 'Officer · Level 2',
  officer_l3: 'Officer · Level 3',
  contractor: 'Contractor',
}[role] || role);

export const CATEGORIES = {
  payment_delay: 'Payment delay',
  rfi_inspection_delay: 'RFI / inspection delay',
  drawing_approval_delay: 'Drawing approval delay',
  land_site_hindrance: 'Land / site hindrance',
  utility_shifting: 'Utility shifting',
  extension_of_time: 'Extension of time',
  other: 'Other',
};

export const STATUSES = ['Submitted', 'Acknowledged', 'Under review', 'Awaiting contractor', 'Resolved', 'Closed', 'Reopened'];

/** Build the grievance-list query string (fix pass 7). Pure function,
 * unit-tested in api.test.js — the list page calls this instead of
 * hand-building URLSearchParams. Pagination params are only sent when
 * the caller asks for a page: without them the API returns the legacy
 * bare array (the deep-link resolver in GrievanceDetail relies on it).
 * `breached: true` adds `breached=true` (the "Breached only" checkbox);
 * `breached: false` sends nothing, so the filter is simply off. */
export function buildGrievanceQuery({ status, category, level, packageId, q, breached, page, pageSize } = {}) {
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (category) params.set('category', category);
  if (level) params.set('level', String(level));
  if (packageId) params.set('package_id', String(packageId));
  if (q && String(q).trim()) params.set('q', String(q).trim());
  if (breached === true) params.set('breached', 'true');
  if (page != null) params.set('page', String(page));
  if (pageSize != null) params.set('page_size', String(pageSize));
  return params.toString();
}
