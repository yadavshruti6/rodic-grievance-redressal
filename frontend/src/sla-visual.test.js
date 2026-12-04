/**
 * Regression test for the SlaVisual `pauseStart` ReferenceError (5 Dec 2026).
 *
 * The bug: SlaVisual rendered a "Clock paused now" chip with
 * `{pauseStart ? ...}` but `pauseStart` was never declared — only
 * `pauseStartKey` exists (components.jsx). The expression is evaluated
 * exactly when a grievance is currently paused (status "Awaiting
 * contractor"), so opening the detail page of any paused grievance threw
 * a ReferenceError during render. There is no error boundary in the app,
 * so the whole app unmounted (whitescreen) — on precisely the case the
 * panel scenario exercises (pause 2 working days, then reply).
 *
 * Fix: `pauseStart` -> `pauseStartKey` (components.jsx).
 *
 * These tests render SlaVisual server-side for paused / not-paused /
 * resolved grievances and fail if the render throws. components.jsx is
 * JSX, so the test bundles it with esbuild (a Vite dependency, present
 * after `npm ci`) into a temp module next to this file and imports it.
 * Rendering uses react-dom/server — no browser, no Vite, no DOM needed.
 * `react` is left external so the bundle shares the test's React copy.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';

const HERE = dirname(fileURLToPath(import.meta.url));

async function loadComponents() {
  const out = join(HERE, '.sla-visual-test-bundle.mjs');
  buildSync({
    entryPoints: [join(HERE, 'components.jsx')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    // Same JSX runtime as Vite (automatic); without this esbuild emits
    // React.createElement calls and the bundle throws "React is not defined".
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/server'],
    outfile: out,
    logLevel: 'silent',
  });
  try {
    return await import(`${pathToFileURL(out).href}?t=${Date.now()}`);
  } finally {
    rmSync(out, { force: true });
  }
}

const baseGrievance = {
  status: 'Under review',
  pause_start_date: null,
  paused_at: null,
  total_paused_working_days: 0,
  original_resolve_deadline: '2026-12-15T12:30:00.000Z',
  resolve_deadline: '2026-12-15T12:30:00.000Z',
  sla_start_date: '2026-12-04T11:30:00.000Z',
  submitted_at: '2026-12-04T11:30:00.000Z',
  age_working_days: 3,
  sla_working_days_remaining: 4,
  breached: false,
};

test('SlaVisual renders a paused grievance without throwing (pauseStart regression)', async () => {
  const { SlaVisual } = await loadComponents();
  const paused = {
    ...baseGrievance,
    status: 'Awaiting contractor',
    pause_start_date: '2026-12-08T04:30:00.000Z',
    total_paused_working_days: 2,
    resolve_deadline: '2026-12-17T12:30:00.000Z',
  };
  // On the buggy code this throws: ReferenceError: pauseStart is not defined.
  const html = renderToStaticMarkup(React.createElement(SlaVisual, { g: paused }));
  assert.match(html, /Clock paused now/);
  assert.match(html, /since/);
  assert.match(html, /Total paused: 2 working days/);
  assert.match(html, /Moved by 2 paused working days/);
});

test('SlaVisual renders a paused grievance with paused_at but no pause_start_date', async () => {
  const { SlaVisual } = await loadComponents();
  const paused = {
    ...baseGrievance,
    status: 'Awaiting contractor',
    paused_at: '2026-12-08T04:30:00.000Z',
  };
  const html = renderToStaticMarkup(React.createElement(SlaVisual, { g: paused }));
  assert.match(html, /Clock paused now/);
  assert.doesNotMatch(html, /since/);
});

test('SlaVisual renders non-paused and resolved grievances without the pause chip', async () => {
  const { SlaVisual } = await loadComponents();
  const openHtml = renderToStaticMarkup(
    React.createElement(SlaVisual, { g: baseGrievance }),
  );
  assert.doesNotMatch(openHtml, /Clock paused now/);
  const resolvedHtml = renderToStaticMarkup(
    React.createElement(SlaVisual, { g: { ...baseGrievance, status: 'Resolved' } }),
  );
  assert.match(resolvedHtml, /Resolved — no live deadline/);
  assert.doesNotMatch(resolvedHtml, /Clock paused now/);
});

test('SlaVisual renders null grievance as nothing', async () => {
  const { SlaVisual } = await loadComponents();
  assert.equal(renderToStaticMarkup(React.createElement(SlaVisual, { g: null })), '');
});
