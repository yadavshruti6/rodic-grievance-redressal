import express from 'express';
import { login, publicUser, requireAuth } from '../auth.js';
import { pool } from '../db.js';

const router = express.Router();

// Fix pass 7: rate-limit login attempts — 5 failed logins in 15 minutes
// per (email + IP) lock the account out with 429 until the window passes.
// The demo password is published in the README, so without this an
// attacker could guess passwords against any account unchecked; with it,
// the worst case is a locked-out demo account that recovers on its own.
// A successful login clears the counter. This is in-memory and
// per-process: a restart (or a second server copy) resets it, which is
// acceptable for a demo — the sweep's exactly-once guarantees are
// database-backed, this one is not, and the comment says so.
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;
const attempts = new Map(); // key -> { failures, firstFailureAt, blockedUntil }

/** Test hook: clear all recorded login attempts (tests/auth.test.js). */
export function resetLoginAttempts() {
  attempts.clear();
}

function attemptKey(req, email) {
  return `${String(email || '').toLowerCase()}|${req.ip || 'unknown'}`;
}

function checkRateLimit(req, res, email) {
  const key = attemptKey(req, email);
  const rec = attempts.get(key);
  if (rec && rec.blockedUntil && Date.now() < rec.blockedUntil) {
    const retryAfter = Math.ceil((rec.blockedUntil - Date.now()) / 1000);
    res.set('Retry-After', String(retryAfter));
    res.status(429).json({
      error: `Too many failed login attempts. Try again in ${retryAfter} seconds.`,
    });
    return false;
  }
  return true;
}

function recordFailure(req, email) {
  const key = attemptKey(req, email);
  const now = Date.now();
  const rec = attempts.get(key);
  if (!rec || now - rec.firstFailureAt > WINDOW_MS) {
    attempts.set(key, { failures: 1, firstFailureAt: now, blockedUntil: null });
    return;
  }
  rec.failures += 1;
  if (rec.failures >= MAX_FAILURES) rec.blockedUntil = now + WINDOW_MS;
}

function recordSuccess(req, email) {
  attempts.delete(attemptKey(req, email));
}

router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body;
    if (!checkRateLimit(req, res, email)) return;
    const result = await login(email, password);
    if (!result) {
      recordFailure(req, email);
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    recordSuccess(req, email);
    res.json(result);
  } catch (err) { next(err); }
});

router.get('/me', requireAuth, (req, res) => res.json(publicUser(req.user)));

router.post('/logout', requireAuth, async (req, res, next) => {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    await pool.query('DELETE FROM sessions WHERE id = $1', [token]);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

/** Dev-only helper: list demo users so the panel can log in quickly. */
router.get('/demo-users', async (req, res, next) => {
  try {
    if (process.env.NODE_ENV === 'production') {
      return res.status(404).json({ error: 'Not available' });
    }
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.email, u.role, c.name AS company
         FROM users u LEFT JOIN companies c ON c.id = u.company_id
        ORDER BY u.role, u.name`
    );
    res.json({ users: rows, password: 'rodic123' });
  } catch (err) { next(err); }
});

export default router;
