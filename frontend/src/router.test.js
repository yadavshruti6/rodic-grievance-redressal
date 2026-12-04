/**
 * Regression tests for URL-driven routing (fix pass 4, 1 Dec 2026).
 *
 * Before this pass the app kept its view in internal React state only:
 * in-app navigation never updated the address bar, and opening a deep
 * link such as /grievances/GRV-2026-0007 — or refreshing on a detail
 * page — served index.html but rendered the Dashboard instead of the
 * grievance. These tests prove every view has a path, the path parses
 * back to the same view, and unknown paths never render a blank page.
 *
 * Run: npm test   (node --test; no browser, no Vite, no Postgres)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { parseRoute, viewToPath, routeView, isNumericId } from './router.js';

describe('isNumericId', () => {
  it('accepts numeric database ids and rejects grievance numbers', () => {
    assert.equal(isNumericId('7'), true);
    assert.equal(isNumericId(7), true);
    assert.equal(isNumericId('GRV-2026-0007'), false);
    assert.equal(isNumericId(''), false);
    assert.equal(isNumericId(null), false);
    assert.equal(isNumericId('7a'), false);
  });
});

describe('parseRoute — deep links open the right view', () => {
  it('opens a grievance by its human number', () => {
    assert.deepEqual(parseRoute('/grievances/GRV-2026-0007'), {
      name: 'detail', id: 'GRV-2026-0007',
    });
  });

  it('opens a grievance by its numeric id', () => {
    assert.deepEqual(parseRoute('/grievances/7'), { name: 'detail', id: '7' });
  });

  it('opens the list, dashboard, admin, notifications and new-grievance views', () => {
    assert.deepEqual(parseRoute('/'), { name: 'dashboard' });
    assert.deepEqual(parseRoute('/dashboard'), { name: 'dashboard' });
    assert.deepEqual(parseRoute('/grievances'), { name: 'grievances' });
    assert.deepEqual(parseRoute('/admin'), { name: 'admin' });
    assert.deepEqual(parseRoute('/notifications'), { name: 'notifications' });
    assert.deepEqual(parseRoute('/grievances/new'), { name: 'new' });
  });

  it('treats /grievances/new as the new-grievance view, not a grievance id', () => {
    const view = parseRoute('/grievances/new');
    assert.equal(view.name, 'new');
    assert.equal(view.id, undefined);
  });

  it('reads a dashboard preset back out of the list query string', () => {
    assert.deepEqual(parseRoute('/grievances', '?level=2'), {
      name: 'grievances', preset: { level: '2' },
    });
    assert.deepEqual(parseRoute('/grievances', '?age=0–7 days'), {
      name: 'grievances', preset: { ageBucket: '0–7 days' },
    });
    assert.deepEqual(parseRoute('/grievances', '?level=3&status=Submitted'), {
      name: 'grievances', preset: { level: '3', status: 'Submitted' },
    });
  });

  it('falls back to the dashboard for unknown paths — never a blank page', () => {
    assert.deepEqual(parseRoute('/nope'), { name: 'dashboard' });
    assert.deepEqual(parseRoute('/grievances/'), { name: 'grievances' });
    assert.deepEqual(parseRoute(''), { name: 'dashboard' });
  });

  it('tolerates a trailing slash on detail links', () => {
    assert.deepEqual(parseRoute('/grievances/GRV-2026-0007/'), {
      name: 'detail', id: 'GRV-2026-0007',
    });
  });
});

describe('viewToPath — navigation writes the matching URL', () => {
  it('prefers the human grievance number in detail URLs', () => {
    assert.equal(viewToPath({ name: 'detail', id: 7, number: 'GRV-2026-0007' }), '/grievances/GRV-2026-0007');
    assert.equal(viewToPath({ name: 'detail', id: 7 }), '/grievances/7');
  });

  it('maps every view to its path, including list presets', () => {
    assert.equal(viewToPath({ name: 'dashboard' }), '/dashboard');
    assert.equal(viewToPath({ name: 'grievances' }), '/grievances');
    assert.equal(viewToPath({ name: 'grievances', preset: { level: 2 } }), '/grievances?level=2');
    assert.equal(viewToPath({ name: 'grievances', preset: { ageBucket: '0–7 days' } }), '/grievances?age=0%E2%80%937+days');
    assert.equal(viewToPath({ name: 'new' }), '/grievances/new');
    assert.equal(viewToPath({ name: 'admin' }), '/admin');
    assert.equal(viewToPath({ name: 'notifications' }), '/notifications');
    assert.equal(viewToPath({ name: 'mystery' }), '/dashboard');
  });

  it('round-trips: view → path → the same view (back/forward safe)', () => {
    const views = [
      { name: 'dashboard' },
      { name: 'grievances' },
      { name: 'grievances', preset: { level: '2' } },
      { name: 'grievances', preset: { ageBucket: '30+ days' } },
      { name: 'detail', id: '7' },
      { name: 'detail', id: 'GRV-2026-0007' },
      { name: 'new' },
      { name: 'admin' },
      { name: 'notifications' },
    ];
    for (const view of views) {
      const path = viewToPath(view);
      const [pathname, search] = path.split('?');
      const back = parseRoute(pathname, search ? `?${search}` : '');
      // Detail views round-trip with the id as a string; the number is
      // only the URL spelling, the component resolves it the same way.
      if (view.name === 'detail') {
        assert.equal(back.name, 'detail');
        assert.equal(back.id, String(view.number || view.id));
      } else {
        assert.deepEqual(back, view);
      }
    }
  });
});

describe('parseRoute — sidebar routes (redesign, 3 Dec 2026)', () => {
  it('opens the new sidebar views', () => {
    assert.deepEqual(parseRoute('/escalations'), { name: 'escalations' });
    assert.deepEqual(parseRoute('/reports'), { name: 'reports' });
    assert.deepEqual(parseRoute('/packages'), { name: 'packages' });
    assert.deepEqual(parseRoute('/holidays'), { name: 'holidays' });
    assert.deepEqual(parseRoute('/users'), { name: 'users' });
    assert.deepEqual(parseRoute('/audit'), { name: 'audit' });
    assert.deepEqual(parseRoute('/clock'), { name: 'clock' });
    assert.deepEqual(parseRoute('/settings'), { name: 'settings' });
  });

  it('reads breached and search presets out of the list query string', () => {
    assert.deepEqual(parseRoute('/grievances', '?breached=true'), {
      name: 'grievances', preset: { breached: true },
    });
    assert.deepEqual(parseRoute('/grievances', '?q=GRV-2026-0007'), {
      name: 'grievances', preset: { q: 'GRV-2026-0007' },
    });
    assert.equal(parseRoute('/grievances', '?breached=false').preset, undefined);
  });
});

describe('viewToPath — sidebar routes round-trip', () => {
  it('maps every sidebar view to its path and back', () => {
    const views = [
      { name: 'escalations' },
      { name: 'reports' },
      { name: 'packages' },
      { name: 'holidays' },
      { name: 'users' },
      { name: 'audit' },
      { name: 'clock' },
      { name: 'settings' },
      { name: 'grievances', preset: { breached: true } },
      { name: 'grievances', preset: { q: 'payment' } },
    ];
    for (const view of views) {
      const path = viewToPath(view);
      const [pathname, search] = path.split('?');
      assert.deepEqual(parseRoute(pathname, search ? `?${search}` : ''), view);
    }
  });
});

describe('routeView — sidebar role gates', () => {
  it('keeps admin pages from non-admins and escalations/reports from contractors', () => {
    const admin = { role: 'admin' };
    const contractor = { role: 'contractor' };
    const officer = { role: 'officer_l1' };
    for (const name of ['packages', 'holidays', 'users', 'audit', 'clock', 'settings']) {
      assert.deepEqual(routeView({ name }, admin), { name });
      assert.deepEqual(routeView({ name }, officer), { name: 'dashboard' });
      assert.deepEqual(routeView({ name }, contractor), { name: 'dashboard' });
    }
    assert.deepEqual(routeView({ name: 'escalations' }, officer), { name: 'escalations' });
    assert.deepEqual(routeView({ name: 'escalations' }, admin), { name: 'escalations' });
    assert.deepEqual(routeView({ name: 'escalations' }, contractor), { name: 'dashboard' });
    assert.deepEqual(routeView({ name: 'reports' }, officer), { name: 'reports' });
    assert.deepEqual(routeView({ name: 'reports' }, contractor), { name: 'dashboard' });
  });

  it('keeps /admin from non-admins and /grievances/new from non-contractors', () => {
    const admin = { role: 'admin' };
    const contractor = { role: 'contractor' };
    const officer = { role: 'officer_l1' };
    assert.deepEqual(routeView({ name: 'admin' }, admin), { name: 'admin' });
    assert.deepEqual(routeView({ name: 'admin' }, contractor), { name: 'dashboard' });
    assert.deepEqual(routeView({ name: 'admin' }, null), { name: 'dashboard' });
    assert.deepEqual(routeView({ name: 'new' }, contractor), { name: 'new' });
    assert.deepEqual(routeView({ name: 'new' }, officer), { name: 'dashboard' });
    assert.deepEqual(routeView({ name: 'new' }, admin), { name: 'dashboard' });
    assert.deepEqual(routeView({ name: 'detail', id: 'GRV-2026-0007' }, officer), {
      name: 'detail', id: 'GRV-2026-0007',
    });
    assert.deepEqual(routeView(null, admin), { name: 'dashboard' });
  });
});
