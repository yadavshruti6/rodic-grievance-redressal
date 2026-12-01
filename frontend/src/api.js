/**
 * API client. In local dev the Vite proxy forwards /api to :4000.
 * In production set VITE_API_URL to the deployed backend URL.
 */
const API_URL = import.meta.env.VITE_API_URL || '';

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
 */
const getCache = new Map(); // path -> { at, data }
export function cachedApi(path, ttlMs = 30000) {
  const hit = getCache.get(path);
  if (hit && Date.now() - hit.at < ttlMs) return Promise.resolve(hit.data);
  return api(path).then((data) => {
    getCache.set(path, { at: Date.now(), data });
    return data;
  });
}
export function invalidateCache(prefix) {
  for (const key of [...getCache.keys()]) {
    if (!prefix || key.startsWith(prefix)) getCache.delete(key);
  }
}

export function setToken(t) {
  token = t;
  if (t) localStorage.setItem('rodic_token', t);
  else localStorage.removeItem('rodic_token');
}
export function getToken() { return token; }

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
