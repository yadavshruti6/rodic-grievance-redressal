import test from 'node:test';
import assert from 'node:assert/strict';
import { isDemoEnabled, demoEnabled } from './demo.js';

test('demo UI is enabled in Vite dev mode', () => {
  assert.equal(isDemoEnabled({ dev: true, hostname: 'rodic-grievance-redressal.vercel.app' }), true);
});

test('demo UI is enabled on localhost hosts', () => {
  for (const hostname of ['localhost', '127.0.0.1', '[::1]', 'rodic.local']) {
    assert.equal(isDemoEnabled({ dev: false, hostname }), true, hostname);
  }
});

test('demo UI is DISABLED on a production hostname', () => {
  assert.equal(isDemoEnabled({ dev: false, hostname: 'rodic-grievance-redressal.vercel.app' }), false);
  assert.equal(isDemoEnabled({ dev: false, hostname: '' }), false);
  assert.equal(isDemoEnabled({}), false);
});

test('demoEnabled() is false under Node (no window, no Vite dev)', () => {
  assert.equal(demoEnabled(), false);
});
