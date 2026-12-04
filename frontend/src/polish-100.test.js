/**
 * Regression tests for the 100/100 polish pass (5 Dec 2026).
 *
 * The independent audit scored the working tree 98/100: every hard
 * requirement passed, and the only deductions were five pre-redesign
 * polish gaps. These tests pin each fix in place, in this repo's
 * node --test idiom (no browser, no Vite, no Postgres — source-text
 * assertions plus pure computations, like delete-confirm.test.js).
 *
 *   1. Admin theme divergence — Admin's Settings tab wrote localStorage
 *      and <html data-theme> directly while App's theme state stayed
 *      stale, so the topbar icon showed the old theme until reload.
 *   2. Dark-mode L3 chart contrast — the darkest chart segment was a
 *      literal #17191f in both themes: 1.29:1 on a dark card, nearly
 *      invisible.
 *   3. Reports 100-row cap — the satisfaction KPI and the satisfaction
 *      card described the capped 100-row sample with no caption (the
 *      trend charts already had one); the package donut sub also said
 *      "from the live list", which is false when the sample is capped.
 *   4. Admin single-Promise.all, no Retry — one failed endpoint blanked
 *      the whole Admin page with a bare error and no way back.
 *   5. Dialog focus gaps — the two in-app dialogs opened with focus
 *      still on the page behind them, Escape did nothing, and closing
 *      dropped focus nowhere; GrievanceDetail's section links also
 *      misused role=tablist / role=tab (they scroll, they are not tabs).
 *
 * Run: npm test   (node --test; no browser, no Vite, no Postgres)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');

const appSrc = read('App.jsx');
const adminSrc = read('pages/Admin.jsx');
const componentsSrc = read('components.jsx');
const reportsSrc = read('pages/Reports.jsx');
const detailSrc = read('pages/GrievanceDetail.jsx');
const cssSrc = read('styles.css');

// WCAG relative luminance + contrast ratio (pure computation).
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('1. Admin theme: App owns the single source of truth', () => {
  it('every Admin render in App.jsx passes theme + onThemeChange', () => {
    const usages = appSrc.match(/<Admin[\s\S]*?\/>/g) || [];
    assert.ok(usages.length >= 7, `expected 7 Admin renders, found ${usages.length}`);
    for (const u of usages) {
      assert.match(u, /theme=\{theme\}/, `Admin render missing theme prop: ${u}`);
      assert.match(u, /onThemeChange=\{setTheme\}/, `Admin render missing onThemeChange prop: ${u}`);
    }
  });

  it('Admin calls back into App when the props are given', () => {
    assert.match(adminSrc, /export default function Admin\(\{[^}]*theme, onThemeChange[^}]*\}\)/);
    assert.match(adminSrc, /if \(onThemeChange\) \{ onThemeChange\(t\); return; \}/);
  });

  it('Admin falls back to local state only when App gives it no props', () => {
    // The direct DOM write must live ONLY in the fallback branch — the
    // bug was the direct write running unconditionally, bypassing App.
    const idx = adminSrc.indexOf('document.documentElement.setAttribute');
    assert.ok(idx > 0, 'fallback direct write missing');
    const before = adminSrc.slice(0, idx);
    assert.match(before, /if \(onThemeChange\) \{ onThemeChange\(t\); return; \}/);
  });
});

describe('2. Dark-mode chart segment: theme-aware, readable on the dark card', () => {
  it('styles.css defines --chart-dark in both themes', () => {
    const light = cssSrc.match(/:root,\s*\[data-theme="light"\] \{([\s\S]*?)\n\}/);
    const dark = cssSrc.match(/\[data-theme="dark"\] \{([\s\S]*?)\n\}/);
    assert.ok(light, 'light theme block not found');
    assert.ok(dark, 'dark theme block not found');
    assert.match(light[1], /--chart-dark: #17191f/);
    assert.match(dark[1], /--chart-dark: #b9bec8/);
  });

  it('the dark value clears 4.5:1 on the dark card and on the donut track', () => {
    // The old value was 1.29:1 on the card — the audit's exact finding.
    assert.ok(contrast('#17191f', '#292e38') < 1.5, 'sanity: old value really was ~1.29:1');
    assert.ok(contrast('#b9bec8', '#292e38') >= 4.5,
      `dark segment vs card: ${contrast('#b9bec8', '#292e38').toFixed(2)}:1`);
    assert.ok(contrast('#b9bec8', '#323845') >= 4.5,
      `dark segment vs donut track: ${contrast('#b9bec8', '#323845').toFixed(2)}:1`);
    // Light theme keeps the near-black segment (17.6:1 on white).
    assert.ok(contrast('#17191f', '#ffffff') >= 4.5);
  });

  it('no chart segment is a literal #17191f any more', () => {
    const stackLine = componentsSrc.match(/const STACK_COLORS = \{[^}]*\}/)[0];
    assert.match(stackLine, /3: 'var\(--chart-dark\)'/);
    assert.doesNotMatch(stackLine, /#17191f/);
    const donutLine = componentsSrc.match(/charcoal: '[^']*'/)[0];
    assert.equal(donutLine, "charcoal: 'var(--chart-dark)'");
    assert.match(componentsSrc, /background: 'var\(--chart-dark\)'[^>]*\/>Level 3/);
  });
});

describe('3. Reports: capped-sample figures carry the sample caption', () => {
  it('the satisfaction KPI hint names the sample when capped', () => {
    const hint = reportsSrc.match(/label="Avg satisfaction"[\s\S]*?hint=\{[\s\S]*?trendNote/);
    assert.ok(hint, 'Avg satisfaction KpiCard not found');
    assert.match(hint[0], /trendNote/);
  });

  it('the Contractor satisfaction card carries the caption', () => {
    assert.match(reportsSrc, /Ratings contractors left on closed grievances — real ratings only\.\{trendNote/);
  });

  it('the package donut no longer claims to be "from the live list"', () => {
    // The phrase still appears in a code comment explaining the change —
    // scope the check to the rendered sub line itself.
    const line = reportsSrc.split('\n').find((l) => l.includes('Share of open cases per package'));
    assert.ok(line, 'package donut sub not found');
    assert.doesNotMatch(line, /from the live list/);
    assert.match(line, /trendNote/);
  });
});

describe('4. Admin load: partial failure names sections and offers Retry', () => {
  it('loads the 9 endpoints independently (allSettled, not one Promise.all)', () => {
    assert.match(adminSrc, /Promise\.allSettled\(jobs\.map\(\(j\) => j\.run\(\)\)\)/);
    assert.doesNotMatch(adminSrc, /await Promise\.all\(\[/);
  });

  it('a failed section is named in the error message', () => {
    assert.match(adminSrc, /Could not load: \$\{failed\.join\(', '\)\}/);
    assert.match(adminSrc, /failed\.push\(jobs\[i\]\.label\)/);
  });

  it('the error banner carries a Retry button wired to load()', () => {
    assert.match(adminSrc, /<button className="btn ghost small" type="button" onClick=\{load\}.*>Retry<\/button>/);
  });

  it('the full-page spinner shows only on the first load', () => {
    assert.match(adminSrc, /if \(!loadedOnce\.current\) setLoading\(true\)/);
  });
});

describe('5. Dialog focus + GrievanceDetail section links', () => {
  it('useModalFocus exists and implements focus-in, Escape, Tab trap, focus return', () => {
    assert.match(componentsSrc, /export function useModalFocus\(open, onClose\)/);
    assert.match(componentsSrc, /node\?\.focus\(\)/);
    assert.match(componentsSrc, /if \(e\.key === 'Escape'\)/);
    assert.match(componentsSrc, /if \(e\.key !== 'Tab'/);
    assert.match(componentsSrc, /previouslyFocused\.current = document\.activeElement/);
    assert.match(componentsSrc, /prev\.focus\(\)/);
  });

  it('the Admin delete dialog uses the hook with a focusable dialog element', () => {
    assert.match(adminSrc, /const deleteDialogRef = useModalFocus\(!!pendingDelete/);
    assert.match(adminSrc, /role="alertdialog"[^>]*ref=\{deleteDialogRef\} tabIndex=\{-1\}/);
  });

  it('the GrievanceDetail preview dialog uses the hook with a focusable dialog element', () => {
    assert.match(detailSrc, /const previewDialogRef = useModalFocus\(!!preview, closePreview\)/);
    assert.match(detailSrc, /role="dialog"[^>]*ref=\{previewDialogRef\} tabIndex=\{-1\}/);
  });

  it('GrievanceDetail section links are plain buttons, not fake tabs', () => {
    assert.doesNotMatch(detailSrc, /role="tablist"/);
    assert.doesNotMatch(detailSrc, /role="tab"/);
    assert.match(detailSrc, /<div className="tabs" role="group" aria-label="Grievance sections">/);
  });
});
