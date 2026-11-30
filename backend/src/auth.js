import { createHash, randomBytes } from 'node:crypto';
import { pool } from './db.js';

/**
 * Demo authentication for the case-study build.
 *
 * - POST /api/auth/login { email, password } -> { token, user }
 * - Seeded demo password for every user is "rodic123" (sha256, demo only).
 * - The token is stored in `sessions` and sent as `Authorization: Bearer <token>`.
 * - req.user is attached by `requireAuth`. Role checks live in the routes.
 *
 * This is deliberately simple for a panel demo; a production build must
 * use bcrypt/argon2, HttpOnly cookies and proper session rotation.
 */

export function hashPassword(password) {
  return createHash('sha256').update(String(password)).digest('hex');
}

export async function login(email, password) {
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
  const user = rows[0];
  if (!user || user.password_hash !== hashPassword(password)) return null;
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
