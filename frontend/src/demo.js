/**
 * Demo-account UI gating (C-1).
 *
 * The login page's demo-account list and the demo password must NEVER
 * render in a production build. They are a development convenience only:
 * demo accounts must still work in dev / Docker, where the backend
 * serves them from the seed data.
 *
 * Pure helper `isDemoEnabled` takes its inputs as arguments so it is
 * unit-testable under plain Node (see demo.test.js). `demoEnabled()`
 * reads the real environment: Vite dev mode, or a local hostname
 * (localhost / 127.0.0.1 / *.local — the Docker and `vite preview`
 * hosts). A production build served from any other hostname shows no
 * demo UI at all — no list, no password, no hint.
 */
export function isDemoEnabled({ dev, hostname } = {}) {
  if (dev) return true;
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost'
    || host === '127.0.0.1'
    || host === '[::1]'
    || host.endsWith('.local');
}

export function demoEnabled() {
  try {
    return isDemoEnabled({
      dev: import.meta.env?.DEV,
      hostname: globalThis.window?.location?.hostname,
    });
  } catch {
    return false;
  }
}
