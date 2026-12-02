/**
 * Regression tests for the fix-pass-10 delete confirmation (1 Dec 2026).
 *
 * The bug: the package Delete button called window.confirm() before the
 * DELETE. Under an automated/headless browser that native dialog is
 * inert — the live verification proved it: the modal opens with no
 * handler attached, the renderer thread parks on it forever, and the
 * DELETE never fires (8 clicks, no dialog, no message, row persists).
 * The same pattern also gated holiday deletion. Both confirmations are
 * in-app React dialogs now (pendingDelete state in pages/Admin.jsx).
 *
 * What these tests prove, in this repo's node --test idiom (no browser,
 * no Vite, no Postgres):
 *   1. No page in the frontend may call a native dialog (window.confirm /
 *      alert / prompt) — the guard fails the moment one is reintroduced,
 *      which is exactly the test that would have caught fix pass 9.
 *   2. The delete request helpers issue the right DELETE (URL-encoded
 *      code) and surface the server's error text — including the 400
 *      that names the routing rules still using a package.
 *
 * The remaining half — table button -> dialog -> Confirm -> row removed
 * — needs a real browser; it is proven by the CDP run against a local
 * build (see docs/audit-2026-12-01.md §5, fix pass 10), not by node.
 *
 * Run: npm test   (node --test; no browser, no Vite, no Postgres)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// --- browser stubs (same idiom as api.test.js) ---------------------------
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const calls = [];
globalThis.fetch = async (url, opts = {}) => {
  calls.push({ url: String(url), method: opts.method || 'GET' });
  const u = String(url);
  if (u.endsWith('/api/admin/packages/PKG-TEST10') && opts.method === 'DELETE') {
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ ok: true, code: 'PKG-TEST10', name: 'Fix-10 repro package' }) };
  }
  if (u.endsWith('/api/admin/packages/PKG-1') && opts.method === 'DELETE') {
    return { ok: false, status: 400, headers: { get: () => null }, text: async () => JSON.stringify({ error: 'Package PKG-1 cannot be deleted — it is still used by 7 routing rules. Remove the reference first.' }) };
  }
  if (u.endsWith('/api/admin/packages/PKG-NOPE') && opts.method === 'DELETE') {
    return { ok: false, status: 404, headers: { get: () => null }, text: async () => JSON.stringify({ error: 'Package not found' }) };
  }
  if (u.endsWith('/api/admin/holidays/3') && opts.method === 'DELETE') {
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ ok: true }) };
  }
  return { ok: false, status: 404, headers: { get: () => null }, text: async () => JSON.stringify({ error: 'Not found' }) };
};

const api = await import('./api.js');

describe('deleteAdminPackage / deleteAdminHoliday (fix pass 10)', () => {
  it('issues DELETE to the URL-encoded package code and returns the body', async () => {
    calls.length = 0;
    const res = await api.deleteAdminPackage('PKG-TEST10');
    assert.equal(res.ok, true);
    assert.equal(res.code, 'PKG-TEST10');
    assert.deepEqual(calls, [{ url: '/api/admin/packages/PKG-TEST10', method: 'DELETE' }]);
  });

  it('URL-encodes codes with spaces and slashes', async () => {
    calls.length = 0;
    await assert.rejects(api.deleteAdminPackage('PKG A/B'), /Not found/);
    assert.equal(calls[0].url, '/api/admin/packages/PKG%20A%2FB');
    assert.equal(calls[0].method, 'DELETE');
  });

  it('surfaces the 400 that names the routing rules still using the package', async () => {
    // Fix pass 9's server text must reach the UI verbatim — it is the
    // whole point of the 400 path (the user learns which rule to remove).
    await assert.rejects(
      api.deleteAdminPackage('PKG-1'),
      (err) => {
        assert.equal(err.status, 400);
        assert.match(err.message, /7 routing rules/);
        assert.match(err.message, /Remove the reference first/);
        return true;
      },
    );
  });

  it('surfaces the 404 for an unknown package code', async () => {
    await assert.rejects(api.deleteAdminPackage('PKG-NOPE'), (err) => {
      assert.equal(err.status, 404);
      assert.equal(err.message, 'Package not found');
      return true;
    });
  });

  it('issues DELETE for a holiday by numeric id', async () => {
    calls.length = 0;
    const res = await api.deleteAdminHoliday(3);
    assert.equal(res.ok, true);
    assert.deepEqual(calls, [{ url: '/api/admin/holidays/3', method: 'DELETE' }]);
  });
});

describe('no native dialogs anywhere in the frontend (fix pass 10 guard)', () => {
  const pagesDir = path.join(__dirname, 'pages');
  // Shipped source only — test files are excluded: this guard test itself
  // names the banned calls, and test stubs may simulate them.
  const isShipped = (f) => /\.(jsx?|js)$/.test(f) && !/\.test\.jsx?$/.test(f);
  const sources = [
    ...fs.readdirSync(__dirname).filter(isShipped).map((f) => path.join(__dirname, f)),
    ...fs.readdirSync(pagesDir).filter(isShipped).map((f) => path.join(pagesDir, f)),
  ];

  it('no window.confirm / alert / prompt in any source file', () => {
    // A native dialog blocks the renderer thread when no handler is
    // attached (automated/headless browsers), so a confirm-gated action
    // silently never fires. In-app dialogs only — see Admin.jsx.
    for (const file of sources) {
      const src = fs.readFileSync(file, 'utf8');
      for (const banned of ['window.confirm(', 'window.alert(', 'window.prompt(']) {
        assert.equal(
          src.includes(banned), false,
          `${path.basename(file)} must not call ${banned} — use the in-app confirm dialog instead (fix pass 10)`,
        );
      }
    }
  });

  it('Admin.jsx wires delete through the in-app dialog, not a native one', () => {
    const src = fs.readFileSync(path.join(pagesDir, 'Admin.jsx'), 'utf8');
    // The table buttons only arm the dialog…
    assert.match(src, /onClick=\{\(\) => deletePackage\(p\.code\)\}/);
    assert.match(src, /setPendingDelete\(\{ kind: 'package', code \}\)/);
    assert.match(src, /setPendingDelete\(\{ kind: 'holiday', id/);
    // …the dialog is real DOM with Confirm/Cancel…
    assert.match(src, /role="alertdialog"/);
    assert.match(src, /onClick=\{confirmPendingDelete\}/);
    assert.match(src, /onClick=\{\(\) => setPendingDelete\(null\)\}/);
    // …and only the dialog's confirm issues the DELETE.
    assert.match(src, /await deleteAdminPackage\(target\.code\)/);
    assert.match(src, /await deleteAdminHoliday\(target\.id\)/);
    // The row is removed locally only after the server confirms.
    assert.match(src, /setPackages\(\(prev\) => prev\.filter\(\(p\) => p\.code !== target\.code\)\)/);
  });
});
