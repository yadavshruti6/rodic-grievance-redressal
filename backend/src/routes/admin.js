import crypto from 'node:crypto';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, withTx } from '../db.js';
import { requireAuth, requireRole, hashPassword, validatePassword } from '../auth.js';
import { sweepOrphanUploads } from '../attachments.js';
import { isDateString, isIntString } from '../validate.js';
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
  // L-4: constant-time comparison so the secret cannot be probed by
  // timing. A non-matching bearer still falls through to the admin
  // session check below (unchanged behaviour).
  if (secret) {
    const expected = Buffer.from(`Bearer ${secret}`);
    const actual = Buffer.from(header);
    if (actual.length === expected.length && crypto.timingSafeEqual(actual, expected)) {
      return next();
    }
  }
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

// Fix pass 7: admin config changes are written to the audit trail too.
// They belong to no grievance, so the row has grievance_id NULL and
// scope='admin' (audit_log.grievance_id became nullable in this pass).
// Call inside the same transaction as the change so the two never part.
async function auditAdmin(client, actorId, action, field, oldValue, newValue) {
  await client.query(
    `INSERT INTO audit_log (grievance_id, scope, actor_id, action, field, old_value, new_value)
     VALUES (NULL, 'admin', $1, $2, $3, $4, $5)`,
    [actorId, action, field, oldValue ?? null, newValue ?? null]
  );
}

// ------------------------------------------------------------ admin audit
// The admin config audit trail: users/packages/routing-rule changes, most
// recent first. Admin-only (the router.use above already enforces it).
router.get('/audit', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT a.id, a.action, a.field, a.old_value, a.new_value, a.created_at,
              u.name AS actor_name
         FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor_id
        WHERE a.scope = 'admin'
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT 100`
    );
    res.json(rows);
  } catch (err) { next(err); }
});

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
    // Fix pass 7: a routing rule with a null L2 or L3 officer is a hole
    // in the escalation chain — a grievance that escalates to a level
    // with no officer has nobody to assign to. Refuse to save it.
    if (!level2_officer_id || !level3_officer_id) {
      return res.status(400).json({
        error: 'level2_officer_id and level3_officer_id are required — a routing rule must name an officer at every level',
      });
    }
    // The named package and officers must exist (clear 400s, not a
    // foreign-key 500 from the insert). The same officer may legitimately
    // serve two levels (the seed tests do this), so existence is checked
    // against the DISTINCT ids, not the raw count.
    const { rows: [pkg] } = await pool.query(
      'SELECT id FROM packages WHERE id = $1', [package_id]);
    const distinctOfficers = [...new Set([level1_officer_id, level2_officer_id, level3_officer_id])];
    const { rows: officers } = await pool.query(
      'SELECT id FROM users WHERE id = ANY($1::int[])', [distinctOfficers]);
    if (!pkg || officers.length !== distinctOfficers.length) {
      return res.status(400).json({ error: 'package_id or an officer id does not exist' });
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
    const rule = await withTx(async (client) => {
      const { rows: [r] } = await client.query(
        `INSERT INTO routing_rules
           (category, package_id, level1_officer_id, level2_officer_id, level3_officer_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [category, package_id, level1_officer_id, level2_officer_id || null,
         level3_officer_id || null, req.user.id]
      );
      await auditAdmin(client, req.user.id, 'admin_routing_rule_created', 'routing_rule',
        null, `${category} · package ${package_id} · L1 ${level1_officer_id} / L2 ${level2_officer_id} / L3 ${level3_officer_id}`);
      return r;
    });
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
    // M-7: the day must be a real YYYY-MM-DD date — an unparseable value
    // used to reach Postgres and surface as a 500.
    if (!isDateString(day)) {
      return res.status(400).json({ error: 'day must be a valid YYYY-MM-DD date' });
    }
    const { rows: [h] } = await pool.query(
      'INSERT INTO holidays (day, label) VALUES ($1, $2) ON CONFLICT (day) DO UPDATE SET label = EXCLUDED.label RETURNING *',
      [day, label]
    );
    // M-2: holidays change SLA deadlines — audit the change.
    try {
      await auditAdmin(pool, req.user.id, 'admin_holiday_created', 'holiday',
        null, `${h.day} — ${h.label}`);
    } catch (auditErr) { console.error('[api] holiday audit failed:', auditErr.message); }
    res.status(201).json(h);
  } catch (err) { next(err); }
});

router.delete('/holidays/:id', async (req, res, next) => {
  try {
    if (!/^\d+$/.test(req.params.id)) return res.status(404).json({ error: 'Holiday not found' });
    const { rows: [h] } = await pool.query(
      'SELECT * FROM holidays WHERE id = $1', [Number(req.params.id)]);
    if (!h) return res.status(404).json({ error: 'Holiday not found' });
    await pool.query('DELETE FROM holidays WHERE id = $1', [Number(req.params.id)]);
    try {
      await auditAdmin(pool, req.user.id, 'admin_holiday_deleted', 'holiday',
        `${h.day} — ${h.label}`, null);
    } catch (auditErr) { console.error('[api] holiday audit failed:', auditErr.message); }
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ officer leave (variant D)
// GET /api/admin/leave — list leave rows with officer + alternate names.
// POST /api/admin/leave — record leave. Validates: both users exist, both
// hold officer roles, the alternate holds the SAME officer role as the
// officer (role compatibility), alternate != officer, from <= to, and no
// overlapping leave for the same officer (400 on overlap). The rows only
// affect routing while variant D is active; otherwise they are inert
// records. Every create/delete is written to the admin audit trail.
// DELETE /api/admin/leave/:id — remove a leave row.
router.get('/leave', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT l.*, o.name AS officer_name, a.name AS alternate_name
         FROM leave l
         JOIN users o ON o.id = l.officer_id
         JOIN users a ON a.id = l.alternate_id
        ORDER BY l.from_date, l.officer_id`
    );
    res.json(rows);
  } catch (err) { next(err); }
});

const OFFICER_ROLES = ['officer_l1', 'officer_l2', 'officer_l3'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

router.post('/leave', async (req, res, next) => {
  try {
    const { officer_id, alternate_id, from_date, to_date } = req.body;
    if (!officer_id || !alternate_id || !from_date || !to_date) {
      return res.status(400).json({ error: 'officer_id, alternate_id, from_date and to_date are required' });
    }
    if (!DATE_RE.test(from_date) || !DATE_RE.test(to_date)
      || Number.isNaN(new Date(from_date).getTime()) || Number.isNaN(new Date(to_date).getTime())) {
      return res.status(400).json({ error: 'from_date and to_date must be YYYY-MM-DD dates' });
    }
    if (from_date > to_date) {
      return res.status(400).json({ error: 'from_date must be on or before to_date' });
    }
    if (Number(officer_id) === Number(alternate_id)) {
      return res.status(400).json({ error: 'alternate_id must be a different officer than officer_id' });
    }
    const { rows: people } = await pool.query(
      'SELECT id, name, role FROM users WHERE id = ANY($1::int[])',
      [[officer_id, alternate_id]]
    );
    const officer = people.find((u) => u.id === Number(officer_id));
    const alternate = people.find((u) => u.id === Number(alternate_id));
    if (!officer || !alternate) {
      return res.status(400).json({ error: 'officer_id or alternate_id does not exist' });
    }
    if (!OFFICER_ROLES.includes(officer.role) || !OFFICER_ROLES.includes(alternate.role)) {
      return res.status(400).json({ error: 'both officer_id and alternate_id must be officers' });
    }
    if (officer.role !== alternate.role) {
      return res.status(400).json({
        error: `role mismatch: ${officer.name} is ${officer.role} but the alternate ${alternate.name} is ${alternate.role} — the alternate must hold the same officer role`,
      });
    }
    const { rows: overlap } = await pool.query(
      `SELECT id FROM leave
        WHERE officer_id = $1 AND from_date <= $3 AND to_date >= $2`,
      [officer_id, from_date, to_date]
    );
    if (overlap[0]) {
      return res.status(400).json({
        error: `${officer.name} already has leave overlapping ${from_date} to ${to_date} (leave #${overlap[0].id})`,
      });
    }
    const row = await withTx(async (client) => {
      const { rows: [r] } = await client.query(
        `INSERT INTO leave (officer_id, alternate_id, from_date, to_date, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [officer_id, alternate_id, from_date, to_date, req.user.id]
      );
      await auditAdmin(client, req.user.id, 'admin_leave_created', 'leave',
        null, `${officer.name} on leave ${from_date} to ${to_date}, alternate ${alternate.name}`);
      return r;
    });
    res.status(201).json({ ...row, officer_name: officer.name, alternate_name: alternate.name });
  } catch (err) {
    if (err.code === '23514') {
      return res.status(400).json({ error: 'invalid leave dates or officer/alternate combination' });
    }
    next(err);
  }
});

router.delete('/leave/:id', async (req, res, next) => {
  try {
    if (!/^\d+$/.test(req.params.id)) return res.status(404).json({ error: 'Leave not found' });
    const deleted = await withTx(async (client) => {
      const { rows: [r] } = await client.query(
        `SELECT l.*, o.name AS officer_name, a.name AS alternate_name
           FROM leave l
           JOIN users o ON o.id = l.officer_id
           JOIN users a ON a.id = l.alternate_id
          WHERE l.id = $1`,
        [Number(req.params.id)]
      );
      if (!r) return null;
      await client.query('DELETE FROM leave WHERE id = $1', [Number(req.params.id)]);
      await auditAdmin(client, req.user.id, 'admin_leave_deleted', 'leave',
        `${r.officer_name} on leave ${String(r.from_date).slice(0, 10)} to ${String(r.to_date).slice(0, 10)}, alternate ${r.alternate_name}`,
        null);
      return r;
    });
    if (!deleted) return res.status(404).json({ error: 'Leave not found' });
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
    // M-2: the test clock changes what the SLA engine believes the time
    // is — audit who set it and to what.
    try {
      await auditAdmin(pool, req.user.id, 'admin_test_clock_set', 'test_clock',
        null, `enabled=${!!enabled} value=${value || '—'}`);
    } catch (auditErr) { console.error('[api] test-clock audit failed:', auditErr.message); }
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
    // M-2: audit the retry pass (counts in new_value).
    try {
      await auditAdmin(pool, req.user.id, 'admin_outbox_retry', 'outbox', null,
        `processed=${result.processed} sent=${result.sent} failed=${result.failed} skipped=${result.skipped}`);
    } catch (auditErr) { console.error('[api] outbox audit failed:', auditErr.message); }
    res.json(result);
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ upload orphans (M-5)
// POST /api/admin/uploads/sweep — delete files in backend/uploads that
// have no `attachments` row and are older than one hour (a younger file
// may still be mid-upload, its row not yet written). Sample files are
// never touched. The same sweep also runs hourly inside the api process
// (see startEscalationScheduler in services/escalation.js).
const UPLOAD_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'uploads');
router.post('/uploads/sweep', async (req, res, next) => {
  try {
    const result = await sweepOrphanUploads(pool, UPLOAD_DIR);
    try {
      await auditAdmin(pool, req.user.id, 'admin_upload_sweep', 'uploads', null,
        `checked=${result.checked} deleted=${result.deleted}`);
    } catch (auditErr) { console.error('[api] upload sweep audit failed:', auditErr.message); }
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
// the routing table and the holiday list"). H-5: a password is REQUIRED
// for every new account and must pass the policy in auth.js — the old
// silent 'rodic123' default is gone, so an admin can never create an
// account whose password they (and the user) do not know. The frontend
// Add User form must collect the password (see README security notes).
router.post('/users', async (req, res, next) => {
  try {
    const { name, email, role, company_id, password } = req.body;
    if (!name || !email || !role) {
      return res.status(400).json({ error: 'name, email and role are required' });
    }
    if (!password) {
      return res.status(400).json({ error: 'password is required for a new user' });
    }
    const policyError = validatePassword(password);
    if (policyError) return res.status(400).json({ error: policyError });
    if (!['contractor', 'officer_l1', 'officer_l2', 'officer_l3', 'admin'].includes(role)) {
      return res.status(400).json({ error: `Unknown role: ${role}` });
    }
    if (role === 'contractor' && !company_id) {
      return res.status(400).json({ error: 'contractors need a company_id' });
    }
    // M-7: pre-check the company instead of letting the FK violation
    // surface as a 500.
    if (company_id) {
      if (!isIntString(company_id)) {
        return res.status(400).json({ error: 'company_id must be an integer' });
      }
      const { rows: [c] } = await pool.query('SELECT id FROM companies WHERE id = $1', [Number(company_id)]);
      if (!c) return res.status(400).json({ error: 'Company not found' });
    }
    const u = await withTx(async (client) => {
      const { rows: [row] } = await client.query(
        `INSERT INTO users (name, email, role, company_id, password_hash)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, email, role, company_id`,
        // Fix pass 7: hashPassword is async (bcrypt) — it must be awaited
        // before the insert, or a Promise object lands in password_hash.
        [name, email, role, company_id || null, await hashPassword(password)]
      );
      await auditAdmin(client, req.user.id, 'admin_user_created', 'user',
        null, `${row.name} <${row.email}> (${row.role})`);
      return row;
    });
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
    const p = await withTx(async (client) => {
      const { rows: [row] } = await client.query(
        'INSERT INTO packages (code, name) VALUES ($1, $2) RETURNING *',
        [code, name]
      );
      await auditAdmin(client, req.user.id, 'admin_package_created', 'package',
        null, `${row.code} — ${row.name}`);
      return row;
    });
    res.status(201).json(p);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A package with this code already exists' });
    }
    next(err);
  }
});

// Fix pass 9: Admin can delete a package — but only one nothing
// references. A package named by a routing rule or by a grievance cannot
// be deleted: the foreign keys would refuse it anyway, so check first and
// say so plainly (400) instead of surfacing a 23503. The deletion writes
// an audit row (scope 'admin'), like every other admin config change.
router.delete('/packages/:code', async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim();
    if (!code) return res.status(404).json({ error: 'Package not found' });
    const deleted = await withTx(async (client) => {
      const { rows: [pkg] } = await client.query(
        'SELECT id, code, name FROM packages WHERE code = $1', [code]);
      if (!pkg) return null;
      const { rows: [ruleRef] } = await client.query(
        'SELECT COUNT(*)::int AS n FROM routing_rules WHERE package_id = $1', [pkg.id]);
      const { rows: [grvRef] } = await client.query(
        'SELECT COUNT(*)::int AS n FROM grievances WHERE package_id = $1', [pkg.id]);
      if (ruleRef.n > 0 || grvRef.n > 0) {
        const parts = [];
        if (ruleRef.n > 0) parts.push(`${ruleRef.n} routing rule${ruleRef.n === 1 ? '' : 's'}`);
        if (grvRef.n > 0) parts.push(`${grvRef.n} grievance${grvRef.n === 1 ? '' : 's'}`);
        const err = new Error(
          `Package ${code} cannot be deleted — it is still used by ${parts.join(' and ')}. Remove the reference first.`);
        err.status = 400;
        throw err;
      }
      await client.query('DELETE FROM packages WHERE id = $1', [pkg.id]);
      await auditAdmin(client, req.user.id, 'admin_package_deleted', 'package',
        `${pkg.code} — ${pkg.name}`, null);
      return pkg;
    });
    if (!deleted) return res.status(404).json({ error: 'Package not found' });
    res.json({ ok: true, code: deleted.code, name: deleted.name });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

export default router;
