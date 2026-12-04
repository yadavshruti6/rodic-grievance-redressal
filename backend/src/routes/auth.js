import express from 'express';
import { changePassword, clearSessionCookie, hashSessionToken, login, publicUser, requireAuth, setSessionCookie } from '../auth.js';
import { pool } from '../db.js';
import { isNonEmptyString } from '../validate.js';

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

/** M-2: audit auth events (scope 'admin'). Best-effort — logging must
 * never block the auth flow itself. */
async function auditAuthEvent(action, actorId, email) {
  try {
    await pool.query(
      `INSERT INTO audit_log (grievance_id, scope, actor_id, action, field, old_value, new_value)
       VALUES (NULL, 'admin', $1, $2, 'user', $3, NULL)`,
      [actorId ?? null, action, email ?? null]
    );
  } catch (err) {
    console.error('[api] auth audit failed:', err.message);
  }
}

router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body;
    // M-7: non-string or missing credentials used to reach pg and throw.
    if (!isNonEmptyString(email) || !isNonEmptyString(password)) {
      return res.status(400).json({ error: 'email and password are required' });
    }
    if (!checkRateLimit(req, res, email)) {
      await auditAuthEvent('login_rate_limited', null, email);
      return;
    }
    const result = await login(email, password);
    if (!result) {
      recordFailure(req, email);
      // Best-effort: record the actor when the email belongs to a user.
      const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [email])
        .catch(() => ({ rows: [] }));
      await auditAuthEvent('login_failed', rows[0]?.id ?? null, email);
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    // Account flagged by the legacy-hash migration: no session until the
    // owner sets a new password via /change-password below.
    if (result.resetRequired) {
      return res.status(403).json({
        error: 'Password change required. Set a new password to continue.',
        password_change_required: true,
      });
    }
    recordSuccess(req, email);
    await auditAuthEvent('login', result.user.id, email);
    // H-1: set the HttpOnly session cookie for browsers. The token is
    // still returned in the body for API clients and the tests; the
    // browser frontend ignores it and never stores it in localStorage.
    setSessionCookie(res, result.token, req);
    res.json(result);
  } catch (err) { next(err); }
});

// M-9: change password. Public endpoint, rate-limited like login — the
// current password is the proof of identity, so a flagged account that
// cannot log in can still recover. A successful change invalidates every
// session for the user (see changePassword in auth.js).
router.post('/change-password', async (req, res, next) => {
  try {
    const { email, current_password, new_password } = req.body;
    if (!email || !current_password || !new_password) {
      return res.status(400).json({ error: 'email, current_password and new_password are required' });
    }
    if (!checkRateLimit(req, res, email)) return;
    const result = await changePassword(email, current_password, new_password);
    if (result.error) {
      recordFailure(req, email);
      return res.status(400).json({ error: result.error });
    }
    recordSuccess(req, email);
    await auditAuthEvent('password_changed', result.user.id, email);
    res.json({ ok: true, user: result.user });
  } catch (err) { next(err); }
});

router.get('/me', requireAuth, (req, res) => res.json(publicUser(req.user)));

router.post('/logout', requireAuth, async (req, res, next) => {
  try {
    // H-1: the token came from the cookie or the Bearer header —
    // requireAuth saved whichever it used on req.sessionToken.
    const token = req.sessionToken || '';
    await pool.query('DELETE FROM sessions WHERE id = $1', [hashSessionToken(token)]);
    clearSessionCookie(res, req);
    await auditAuthEvent('logout', req.user.id, req.user.email);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// H-6: log out everywhere — invalidate every session for this user.
router.post('/logout-all', requireAuth, async (req, res, next) => {
  try {
    await pool.query('DELETE FROM sessions WHERE user_id = $1', [req.user.id]);
    clearSessionCookie(res, req);
    await auditAuthEvent('logout_all', req.user.id, req.user.email);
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
