import express from 'express';
import { pool } from '../db.js';
import { requireAuth, requireRole } from '../auth.js';
import { getTestClock, setTestClock } from '../clock.js';
import { runEscalationSweep } from '../services/escalation.js';

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

// ------------------------------------------------------------ routing rules
router.get('/routing', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT r.*, p.code AS package_code,
              u1.name AS l1_name, u2.name AS l2_name, u3.name AS l3_name
         FROM routing_rules r
         JOIN packages p ON p.id = r.package_id
         LEFT JOIN users u1 ON u1.id = r.level1_officer_id
         LEFT JOIN users u2 ON u2.id = r.level2_officer_id
         LEFT JOIN users u3 ON u3.id = r.level3_officer_id
        ORDER BY r.category, p.code, r.effective_from DESC`
    );
    res.json(rows);
  } catch (err) { next(err); }
});

router.post('/routing', async (req, res, next) => {
  try {
    const { category, package_id, level1_officer_id, level2_officer_id, level3_officer_id } = req.body;
    if (!category || !package_id || !level1_officer_id) {
      return res.status(400).json({ error: 'category, package_id and level1_officer_id are required' });
    }
    // Defect 4: re-saving an existing combination silently created a
    // second identical row. The same category + package + officer chain
    // (NULL levels compare equal via IS NOT DISTINCT FROM) is a
    // duplicate — reject it with a clear 409. A matching DB unique
    // index (schema.sql, idx_routing_rules_unique_chain) backs this up;
    // a race that slips past the check surfaces as 23505, also a 409.
    const { rows: existing } = await pool.query(
      `SELECT id FROM routing_rules
        WHERE category = $1 AND package_id = $2
          AND level1_officer_id IS NOT DISTINCT FROM $3
          AND level2_officer_id IS NOT DISTINCT FROM $4
          AND level3_officer_id IS NOT DISTINCT FROM $5`,
      [category, package_id, level1_officer_id, level2_officer_id || null,
       level3_officer_id || null]
    );
    if (existing[0]) {
      return res.status(409).json({
        error: `A routing rule for this category + package with the same officer chain already exists (rule #${existing[0].id}). Change an officer to create a new rule.`,
        existing_rule_id: existing[0].id,
      });
    }
    const { rows: [rule] } = await pool.query(
      `INSERT INTO routing_rules
         (category, package_id, level1_officer_id, level2_officer_id, level3_officer_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [category, package_id, level1_officer_id, level2_officer_id || null,
       level3_officer_id || null, req.user.id]
    );
    // Applies only to NEW grievances: existing ones keep their snapshot.
    res.status(201).json({ ...rule, note: 'Applies only to grievances raised after this change.' });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({
        error: 'A routing rule for this category + package with the same officer chain already exists. Change an officer to create a new rule.',
      });
    }
    next(err);
  }
});

// ------------------------------------------------------------ holidays
router.get('/holidays', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT * FROM holidays ORDER BY day');
    res.json(rows);
  } catch (err) { next(err); }
});

router.post('/holidays', async (req, res, next) => {
  try {
    const { day, label } = req.body;
    if (!day || !label) return res.status(400).json({ error: 'day and label are required' });
    const { rows: [h] } = await pool.query(
      'INSERT INTO holidays (day, label) VALUES ($1, $2) ON CONFLICT (day) DO UPDATE SET label = EXCLUDED.label RETURNING *',
      [day, label]
    );
    res.status(201).json(h);
  } catch (err) { next(err); }
});

router.delete('/holidays/:id', async (req, res, next) => {
  try {
    await pool.query('DELETE FROM holidays WHERE id = $1', [Number(req.params.id)]);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ test clock
router.get('/test-clock', async (req, res, next) => {
  try {
    res.json(await getTestClock(pool));
  } catch (err) { next(err); }
});

router.post('/test-clock', async (req, res, next) => {
  try {
    const { enabled, value } = req.body;
    if (enabled && value && Number.isNaN(new Date(value).getTime())) {
      return res.status(400).json({ error: 'Invalid ISO timestamp' });
    }
    await setTestClock(pool, !!enabled, value || null);
    res.json(await getTestClock(pool));
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ manual sweep (panel demo)
router.post('/sweep', async (req, res, next) => {
  try {
    const result = await runEscalationSweep();
    res.json(result);
  } catch (err) { next(err); }
});

router.get('/users', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.email, u.role, c.name AS company
         FROM users u LEFT JOIN companies c ON c.id = u.company_id ORDER BY u.name`
    );
    res.json(rows);
  } catch (err) { next(err); }
});

router.get('/packages', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT * FROM packages ORDER BY code');
    res.json(rows);
  } catch (err) { next(err); }
});

export default router;
