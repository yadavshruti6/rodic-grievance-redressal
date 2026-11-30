/**
 * API client. In local dev the Vite proxy forwards /api to :4000.
 * In production set VITE_API_URL to the deployed backend URL.
 */
const API_URL = import.meta.env.VITE_API_URL || '';

let token = localStorage.getItem('rodic_token') || null;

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
