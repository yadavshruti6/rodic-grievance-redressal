import express from 'express';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';

const router = express.Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT n.*, g.number AS grievance_number
         FROM notifications n
         LEFT JOIN grievances g ON g.id = n.grievance_id
        WHERE n.user_id = $1 AND n.channel = 'in_app'
        ORDER BY n.created_at DESC LIMIT 100`,
      [req.user.id]
    );
    res.json(rows);
  } catch (err) { next(err); }
});

router.post('/:id/read', async (req, res, next) => {
  try {
    if (!/^\d+$/.test(req.params.id)) return res.status(404).json({ error: 'Notification not found' });
    await pool.query(
      'UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2',
      [Number(req.params.id), req.user.id]
    );
    res.json({ ok: true });
  } catch (err) { next(err); }
});

router.get('/unread-count', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM notifications
        WHERE user_id = $1 AND channel = 'in_app' AND is_read = FALSE`,
      [req.user.id]
    );
    res.json({ unread: rows[0].n });
  } catch (err) { next(err); }
});

export default router;
