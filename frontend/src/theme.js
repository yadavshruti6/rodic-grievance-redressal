/**
 * Light / dark theme for the Rodic portal.
 *
 * Pure helpers only — no React, no DOM — so they are unit-testable
 * under plain Node (see theme.test.js). App.jsx owns the DOM side:
 * it reads the stored value on boot, writes `data-theme` on
 * <html>, and persists every change to localStorage.
 *
 * - Default is Light for first-time users (no stored value, or a
 *   stored value we do not recognise).
 * - Dark mode is a properly designed token set (see styles.css), not
 *   an inversion of the light theme.
 */

export const THEMES = ['light', 'dark'];
export const DEFAULT_THEME = 'light';
export const STORAGE_KEY = 'rodic_theme';

/** Normalise any stored value to a known theme; unknown → light. */
export function resolveTheme(stored) {
  return stored === 'dark' ? 'dark' : 'light';
}

/** The opposite theme — what the toggle switches to. */
export function toggleTheme(current) {
  return resolveTheme(current) === 'dark' ? 'light' : 'dark';
}

/** Read the persisted preference from a storage-like object. */
export function readStoredTheme(storage) {
  try {
    return resolveTheme(storage?.getItem?.(STORAGE_KEY));
  } catch {
    return DEFAULT_THEME;
  }
}

/** Persist the preference; failures (private mode, disabled storage) are silent. */
export function writeStoredTheme(storage, theme) {
  try {
    storage?.setItem?.(STORAGE_KEY, resolveTheme(theme));
  } catch {
    /* theme still applies for this session */
  }
}
