import express from 'express';
import { login, publicUser, requireAuth } from '../auth.js';
import { pool } from '../db.js';

const router = express.Router();

router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const result = await login(email, password);
    if (!result) return res.status(401).json({ error: 'Invalid email or password' });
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
