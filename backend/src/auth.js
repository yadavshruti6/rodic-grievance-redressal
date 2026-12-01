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
 * Fix pass 7: passwords are hashed with bcrypt (cost 10). Accounts seeded
 * before this pass still carry the old SHA-256 hashes — verifyPassword()
 * accepts them, and a successful login transparently upgrades the stored
 * hash to bcrypt, so the live Render database (and any older seed) keeps
 * working with no password reset and no downtime.
 *
 * This is deliberately simple for a panel demo; a production build must
 * use HttpOnly cookies and proper session rotation.
 */

const BCRYPT_ROUNDS = 10;

export async function hashPassword(password) {
  return bcrypt.hash(String(password), BCRYPT_ROUNDS);
}

function isBcryptHash(stored) {
  return typeof stored === 'string' && stored.startsWith('$2');
}

function sha256(password) {
  return createHash('sha256').update(String(password)).digest('hex');
}

/** True when `plain` matches the stored hash — bcrypt or legacy SHA-256. */
export async function verifyPassword(plain, stored) {
  if (!stored) return false;
  if (isBcryptHash(stored)) return bcrypt.compare(String(plain), stored);
  return sha256(plain) === stored;
}

/** True when the stored hash is a legacy SHA-256 hash (needs an upgrade). */
export function isLegacyHash(stored) {
  return !!stored && !isBcryptHash(stored);
}

export async function login(email, password) {
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
  const user = rows[0];
  if (!user || !(await verifyPassword(password, user.password_hash))) return null;
  // Legacy SHA-256 hash that just verified: upgrade it to bcrypt now,
  // in place. A failure here must never block the login itself.
  if (isLegacyHash(user.password_hash)) {
    try {
      await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2',
        [await hashPassword(password), user.id]);
    } catch { /* upgrade is best-effort; the login still succeeds */ }
  }
  const token = randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 12 * 60 * 60 * 1000);
  await pool.query(
    'INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)',
    [token, user.id, expires]
  );
  return { token, user: publicUser(user) };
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
    [token]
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
