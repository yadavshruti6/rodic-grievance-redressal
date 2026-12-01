import express from 'express';
import { pool, withTx } from '../db.js';
import { requireAuth, requireRole, hashPassword } from '../auth.js';
import { getNow, getTestClock, setTestClock } from '../clock.js';
import { runEscalationSweep } from '../services/escalation.js';
import {
  OUTBOX_LOCK_KEY,
  noEmailProviderSender,
  processOutbox,
} from '../services/notifications.js';

const router = express.Router();

/**
 * Gap (a): the Render Cron Job calls POST /api/admin/sweep with a shared
 * secret instead of a user session. `CRON_SECRET` must be set to the same
 * value on the web service and on the cron job (Render dashboard →
 * Environment; see render.yaml + README). When it is unset, bearer auth
 * is disabled and the endpoint requires an admin session exactly as
 * before. A wrong token is 401; a valid session without the admin role
 * is 403.
 */
function requireAdminOrCron(req, res, next) {
  const secret = process.env.CRON_SECRET;
  const header = req.headers.authorization || '';
  if (secret && header === `Bearer ${secret}`) return next();
  return requireAuth(req, res, (err) => {
    if (err) return next(err);
    return requireRole('admin')(req, res, next);
  });
}

// ------------------------------------------------------------ sweep
// Manual trigger (panel demo) AND the Render Cron Job target (gap a:
// every 5 minutes). The endpoint holds the advisory lock + exactly-once
// claim, so a cron tick racing the in-process 60 s timer is harmless.
router.post('/sweep', requireAdminOrCron, async (req, res, next) => {
  try {
    const result = await runEscalationSweep();
    res.json(result);
  } catch (err) { next(err); }
});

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
    if (!/^\d+$/.test(req.params.id)) return res.status(404).json({ error: 'Holiday not found' });
    await pool.query('DELETE FROM holidays WHERE id = $1', [Number(req.params.id)]);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ test clock
// Defect 4 (1 Dec 2026): the Admin test-clock screen read the server time
// from the HTTP `Date` response header. `Date` is NOT a CORS-safelisted
// response header, so a cross-origin frontend (Vercel → Render) can never
// read it — the screen stayed on "Current server time — IST (loading…)"
// forever in production, while it worked in local dev (same-origin proxy).
// The server time now travels in this JSON body — the same source the
// dashboard "Figures as of" line already uses, which is why that one
// always worked. `server_now` is the real wall-clock time;
// `effective_now` is the time the SLA engine actually uses (the test
// clock when enabled outside production, real time otherwise).
async function testClockResponse() {
  const clock = await getTestClock(pool);
  return {
    ...clock,
    server_now: new Date().toISOString(),
    effective_now: (await getNow(pool)).toISOString(),
  };
}

router.get('/test-clock', async (req, res, next) => {
  try {
    res.json(await testClockResponse());
  } catch (err) { next(err); }
});

router.post('/test-clock', async (req, res, next) => {
  try {
    // The test clock is a development-mode feature (assignment PDF:
    // "In dev mode, an admin screen lets the panel set the server's
    // current time"). In production the engine always uses real time
    // (clock.js), so accepting a value here would silently do nothing —
    // refuse explicitly instead. The panel scenario runs on the local /
    // Docker deployment (NODE_ENV=development), not on the live link.
    if (process.env.NODE_ENV === 'production') {
      return res.status(400).json({
        error: 'Test clock is disabled in production. Run the panel scenario on the local / Docker deployment (NODE_ENV=development).',
      });
    }
    const { enabled, value } = req.body;
    if (enabled && value && Number.isNaN(new Date(value).getTime())) {
      return res.status(400).json({ error: 'Invalid ISO timestamp' });
    }
    await setTestClock(pool, !!enabled, value || null);
    res.json(await testClockResponse());
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ notification outbox (gap c)
// GET /api/admin/outbox — list the email outbox, optionally by status.
// POST /api/admin/outbox/retry — run one bounded retry pass over due
// email rows (backoff 1m/5m/15m/1h/6h, max 5 attempts, then `failed`).
// The pass uses the default sender, which declines every row because no
// real email provider is configured in this build — so it reports
// `skipped` and leaves rows pending. A real provider plugs in as the
// `sendEmail` argument to processOutbox() (services/notifications.js).
router.get('/outbox', async (req, res, next) => {
  try {
    const status = req.query.status;
    if (status && !['pending', 'sent', 'failed'].includes(status)) {
      return res.status(400).json({ error: 'status must be pending, sent or failed' });
    }
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const params = [];
    let where = "WHERE n.channel = 'email'";
    if (status) { params.push(status); where += ` AND n.status = $${params.length}`; }
    params.push(limit);
    const { rows } = await pool.query(
      `SELECT n.*, u.name AS user_name, u.email AS user_email
         FROM notifications n JOIN users u ON u.id = n.user_id
        ${where} ORDER BY n.created_at DESC LIMIT $${params.length}`,
      params
    );
    const { rows: counts } = await pool.query(
      `SELECT status, COUNT(*)::int AS n FROM notifications
        WHERE channel = 'email' GROUP BY status`
    );
    res.json({
      rows,
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n])),
      note: 'No real email is sent in this build — email rows stay pending until a provider is configured.',
    });
  } catch (err) { next(err); }
});

router.post('/outbox/retry', async (req, res, next) => {
  try {
    const result = await withTx(async (client) => {
      const { rows: lockRows } = await client.query(
        'SELECT pg_try_advisory_xact_lock($1) AS locked', [OUTBOX_LOCK_KEY]
      );
      if (!lockRows[0].locked) {
        return { processed: 0, sent: 0, failed: 0, skipped: 0, note: 'another retry pass is running' };
      }
      return processOutbox(client, noEmailProviderSender);
    });
    res.json(result);
  } catch (err) { next(err); }
});

router.get('/companies', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT id, name FROM companies ORDER BY name');
    res.json(rows);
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

// Admin manages users (assignment PDF: Admin "manages users, packages,
// the routing table and the holiday list"). New users get the demo
// password 'rodic123' unless a password is supplied — demo only, same
// as every seeded account (see auth.js).
router.post('/users', async (req, res, next) => {
  try {
    const { name, email, role, company_id, password } = req.body;
    if (!name || !email || !role) {
      return res.status(400).json({ error: 'name, email and role are required' });
    }
    if (!['contractor', 'officer_l1', 'officer_l2', 'officer_l3', 'admin'].includes(role)) {
      return res.status(400).json({ error: `Unknown role: ${role}` });
    }
    if (role === 'contractor' && !company_id) {
      return res.status(400).json({ error: 'contractors need a company_id' });
    }
    const { rows: [u] } = await pool.query(
      `INSERT INTO users (name, email, role, company_id, password_hash)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, email, role, company_id`,
      [name, email, role, company_id || null, hashPassword(password || 'rodic123')]
    );
    res.status(201).json(u);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A user with this email already exists' });
    }
    next(err);
  }
});

router.get('/packages', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT * FROM packages ORDER BY code');
    res.json(rows);
  } catch (err) { next(err); }
});

// Admin manages packages: code (e.g. PKG-4) + name. Duplicate codes 409.
router.post('/packages', async (req, res, next) => {
  try {
    const { code, name } = req.body;
    if (!code || !name) {
      return res.status(400).json({ error: 'code and name are required' });
    }
    const { rows: [p] } = await pool.query(
      'INSERT INTO packages (code, name) VALUES ($1, $2) RETURNING *',
      [code, name]
    );
    res.status(201).json(p);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A package with this code already exists' });
    }
    next(err);
  }
});

export default router;
