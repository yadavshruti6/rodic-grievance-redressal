import bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'node:crypto';
import { pool } from './db.js';

/**
 * Demo authentication for the case-study build.
 *
 * - POST /api/auth/login { email, password } -> { token, user }
 * - Seeded demo password for every user is "rodic123" (bcrypt, demo only).
 * - The token is stored in `sessions` and sent as `Authorization: Bearer <token>`.
 * - req.user is attached by `requireAuth`. Role checks live in the routes.
 * - Login attempts are rate-limited in routes/auth.js (5 failures / 15 min
 *   per email+IP -> 429) to stop password guessing against the demo.
 *
 * Security (3 Dec 2026): passwords are bcrypt (cost 12) ONLY — the old
 * SHA-256 fallback is deleted. Any pre-bcrypt hash left in a database is
 * upgraded once by the boot migration (migrate.js): a legacy hash of the
 * published demo password 'rodic123' is re-hashed to bcrypt in place, and
 * any other legacy hash is replaced with a random bcrypt hash while the
 * account is flagged password_reset_required, so its owner must set a new
 * password via POST /api/auth/change-password (current password required).
 *
 * Sessions store SHA-256(token), never the raw token — a read-only
 * database leak does not hand out live sessions. Tokens live 12 h.
 *
 * This is deliberately simple for a panel demo; a production build must
 * use HttpOnly cookies and proper session rotation.
 */

const BCRYPT_ROUNDS = 12;

// The published demo password. New accounts must not reuse it (H-5).
export const DEMO_PASSWORD = 'rodic123';

export async function hashPassword(password) {
  return bcrypt.hash(String(password), BCRYPT_ROUNDS);
}

/** SHA-256 of a session token — what is actually stored in `sessions`. */
export function hashSessionToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

/**
 * Password policy (H-5): at least 12 characters, at least one letter and
 * one digit, and not the published demo password. Returns null when the
 * password is acceptable, otherwise a human-readable reason.
 */
export function validatePassword(password) {
  const pw = String(password || '');
  if (pw.length < 12) return 'Password must be at least 12 characters';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) {
    return 'Password must contain at least one letter and one digit';
  }
  if (pw === DEMO_PASSWORD) return 'Password must not be the demo password';
  return null;
}

/** bcrypt only — a non-bcrypt stored hash never verifies (H-2). */
export async function verifyPassword(plain, stored) {
  if (!stored || typeof stored !== 'string' || !stored.startsWith('$2')) return false;
  return bcrypt.compare(String(plain), stored);
}

export async function login(email, password) {
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
  const user = rows[0];
  if (!user || !(await verifyPassword(password, user.password_hash))) return null;
  // Account flagged by the legacy-hash migration: no session until the
  // owner sets a new password (POST /api/auth/change-password).
  if (user.password_reset_required) return { resetRequired: true };
  const token = randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 12 * 60 * 60 * 1000);
  await pool.query(
    'INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)',
    [hashSessionToken(token), user.id, expires]
  );
  return { token, user: publicUser(user) };
}

/**
 * Change a password (M-9). Verifies the current password, enforces the
 * policy on the new one, stores a bcrypt hash, clears the reset flag and
 * invalidates ALL sessions for the user (other devices are logged out).
 * Returns { ok: true, user } or { error }.
 */
export async function changePassword(email, currentPassword, newPassword) {
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
  const user = rows[0];
  if (!user || !(await verifyPassword(currentPassword, user.password_hash))) {
    return { error: 'Invalid email or current password' };
  }
  const policyError = validatePassword(newPassword);
  if (policyError) return { error: policyError };
  if (await verifyPassword(newPassword, user.password_hash)) {
    return { error: 'New password must be different from the current password' };
  }
  await pool.query(
    'UPDATE users SET password_hash = $1, password_reset_required = FALSE WHERE id = $2',
    [await hashPassword(newPassword), user.id]
  );
  await pool.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
  return { ok: true, user: publicUser(user) };
}

export function publicUser(u) {
  if (!u) return null;
  return { id: u.id, name: u.name, email: u.email, role: u.role, company_id: u.company_id };
}

export async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing auth token' });
  const { rows } = await pool.query(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.expires_at > now()`,
    [hashSessionToken(token)]
  );
  if (!rows[0]) return res.status(401).json({ error: 'Invalid or expired token' });
  req.user = rows[0];
  next();
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: `Requires role: ${roles.join(' or ')}` });
    }
    next();
  };
}
