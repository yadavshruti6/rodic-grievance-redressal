/**
 * Unit tests for the light/dark theme helpers (theme.js).
 *
 * Run: npm test   (node --test; no browser, no Vite)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { resolveTheme, toggleTheme, readStoredTheme, writeStoredTheme, STORAGE_KEY, DEFAULT_THEME } from './theme.js';

const memStorage = (initial = {}) => {
  const store = { ...initial };
  return {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = v; },
    _store: store,
  };
};

describe('resolveTheme — default is light', () => {
  it('returns light for null, undefined, empty and unknown values', () => {
    assert.equal(resolveTheme(null), 'light');
    assert.equal(resolveTheme(undefined), 'light');
    assert.equal(resolveTheme(''), 'light');
    assert.equal(resolveTheme('sepia'), 'light');
    assert.equal(resolveTheme('DARK'), 'light');
  });

  it('returns dark only for the exact stored value', () => {
    assert.equal(resolveTheme('dark'), 'dark');
    assert.equal(resolveTheme('light'), 'light');
  });
});

describe('toggleTheme', () => {
  it('flips light ↔ dark and normalises unknown input to light first', () => {
    assert.equal(toggleTheme('light'), 'dark');
    assert.equal(toggleTheme('dark'), 'light');
    assert.equal(toggleTheme('bogus'), 'dark');
  });
});

describe('readStoredTheme / writeStoredTheme — persistence', () => {
  it('reads the stored value and defaults to light when nothing is stored', () => {
    assert.equal(readStoredTheme(memStorage({ [STORAGE_KEY]: 'dark' })), 'dark');
    assert.equal(readStoredTheme(memStorage({})), DEFAULT_THEME);
    assert.equal(readStoredTheme(null), DEFAULT_THEME);
  });

  it('round-trips: write then read returns the same theme', () => {
    const storage = memStorage();
    writeStoredTheme('dark', storage);
    assert.equal(readStoredTheme(storage), 'dark');
    writeStoredTheme('light', storage);
    assert.equal(readStoredTheme(storage), 'light');
  });

  it('never throws when storage is unavailable', () => {
    const broken = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    assert.equal(readStoredTheme(broken), DEFAULT_THEME);
    assert.doesNotThrow(() => writeStoredTheme('dark', broken));
  });

  it('defaults to the real localStorage when no storage is passed', () => {
    // In Node there is no localStorage: a no-arg read is light and a
    // no-arg write must not throw. (This is the App.jsx wiring — the
    // 3 Dec live check caught that the old injectable-only signatures
    // silently persisted nothing when called with no storage.)
    assert.equal(readStoredTheme(), 'light');
    assert.doesNotThrow(() => writeStoredTheme('dark'));
  });
});
