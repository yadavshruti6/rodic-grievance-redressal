import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pool, withTx } from '../db.js';
import { getNow } from '../clock.js';
import { requireAuth, publicUser } from '../auth.js';
import { findDuplicates, DUPLICATE_WINDOW_DAYS } from '../services/duplicates.js';
import {
  AUTO_CLOSE_DAYS,
  REOPEN_WINDOW_DAYS,
  ageWorkingDays,
  allowedTargets,
  canTransition,
  initialDeadlines,
  shiftDeadline,
} from '../services/sla.js';
import {
  istDateKey,
  loadHolidays,
  toKey,
  workingDaysBetween,
} from '../workingDays.js';

const router = express.Router();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Canonical upload dir: backend/uploads (same dir the seed writes sample
// files to, and the Docker VOLUME). routes/ is two levels below backend/.
const UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const upload = multer({
  dest: UPLOAD_DIR,
  limits: { fileSize: 25 * 1024 * 1024 },
});

/** Next grievance number, e.g. GRV-2026-0001. */
async function nextNumber(client, submittedAt) {
  const year = new Date(submittedAt).getFullYear();
  const { rows } = await client.query("SELECT nextval('grievance_seq') AS n");
  return `GRV-${year}-${String(rows[0].n).padStart(4, '0')}`;
}

async function audit(client, grievanceId, actorId, action, field, oldValue, newValue) {
  await client.query(
    `INSERT INTO audit_log (grievance_id, actor_id, action, field, old_value, new_value)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [grievanceId, actorId, action, field, oldValue ?? null, newValue ?? null]
  );
}

async function notify(client, userIds, grievanceId, kind, title, body) {
  for (const userId of [...new Set(userIds.filter(Boolean))]) {
    for (const channel of ['in_app', 'email']) {
      await client.query(
        `INSERT INTO notifications (user_id, grievance_id, kind, channel, title, body)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [userId, grievanceId, kind, channel, title, body]
      );
    }
  }
}

/** Scope filter for list/detail: contractors see only their company. */
function scopeClause(user, params) {
  if (user.role === 'contractor') {
    params.push(user.company_id);
    return ` AND g.company_id = $${params.length}`;
  }
  if (user.role === 'admin') return '';
  // Officers see grievances currently assigned to them AND ones they
  // handled at an earlier level (snapshot officer fields), so history
  // stays visible after an escalation. Only the CURRENT officer may
  // change the status (enforced separately in the status route).
  params.push(user.id, user.id, user.id, user.id);
  const n = params.length;
  return ` AND (g.current_officer_id = $${n - 3} OR g.level1_officer_id = $${n - 2} OR g.level2_officer_id = $${n - 1} OR g.level3_officer_id = $${n})`;
}

/** All admin user ids — admins are notified of creates, status changes,
 * escalations, breaches and auto-closes (defect 3: they previously got none). */
async function adminIds(client) {
  const { rows } = await client.query("SELECT id FROM users WHERE role = 'admin'");
  return rows.map((r) => r.id);
}

/** Strip internal material for contractor viewers — enforced server-side. */
function visibleNotes(notes, viewer) {
  if (viewer.role === 'contractor') return notes.filter((n) => !n.is_internal);
  return notes;
}
/** Audit rows a contractor may see: internal-note entries are removed
 * ENTIRELY (defect 2) — existence, author and time must never leak.
 * The audit row for an internal note is written with field='internal note'
 * (see the notes route); officers/admins still see the full trail. */
function visibleAudit(rows, viewer) {
  if (viewer.role !== 'contractor') return rows;
  return rows.filter(
    (a) => !(a.action === 'note_added' && a.field && a.field.toLowerCase().includes('internal'))
  );
}
function visibleAttachments(atts, viewer) {
  if (viewer.role === 'contractor') return atts.filter((a) => !a.is_internal);
  return atts;
}

async function loadGrievance(client, id) {
  const { rows } = await client.query(
    `SELECT g.*, p.code AS package_code, p.name AS package_name,
            c.name AS company_name,
            u.name AS raised_by_name,
            o.name AS current_officer_name
       FROM grievances g
       JOIN packages p ON p.id = g.package_id
       JOIN companies c ON c.id = g.company_id
       JOIN users u ON u.id = g.raised_by_id
       LEFT JOIN users o ON o.id = g.current_officer_id
      WHERE g.id = $1`,
    [id]
  );
  return rows[0] || null;
}

function serialize(g, viewer, now, holidays, notes = [], atts = []) {
  const age = g.status === 'Resolved' || g.status === 'Closed'
    ? null
    : ageWorkingDays(g, now, holidays);
  // Defect 5: the old panel derived "moved by paused days" from ANY
  // difference between resolve_deadline and original_resolve_deadline,
  // but deadlines also move on escalation (fresh 5-day window per level)
  // and on reopen (fresh 7-day window) with zero paused days — e.g.
  // GRV-2026-0007: original 2026-11-06 (L1 deadline) vs current
  // 2026-11-26 (L3 deadline after two escalations), total_paused = 0.
  // Expose the pause-specific truth explicitly so the panel can say
  // "moved by paused days" only when a pause actually moved it.
  const deadlineChanged = Boolean(
    g.resolve_deadline && g.original_resolve_deadline
    && new Date(g.resolve_deadline).getTime() !== new Date(g.original_resolve_deadline).getTime()
  );
  return {
    ...g,
    resolve_deadline_changed: deadlineChanged,
    resolve_deadline_moved_by_pause:
      deadlineChanged && (g.total_paused_working_days || 0) > 0,
    sla_start_date: g.sla_start_date ? toKey(g.sla_start_date) : null,
    pause_start_date: g.pause_start_date ? toKey(g.pause_start_date) : null,
    age_working_days: age,
    allowed_transitions: allowedTargets(g.status, viewer.role),
    notes: visibleNotes(notes, viewer).map((n) => ({
      id: n.id, author_id: n.author_id, author_name: n.author_name,
      body: n.body, is_internal: n.is_internal, created_at: n.created_at,
    })),
    attachments: visibleAttachments(atts, viewer).map((a) => ({
      id: a.id, filename: a.filename, mime_type: a.mime_type,
      size_bytes: a.size_bytes, is_internal: a.is_internal, created_at: a.created_at,
    })),
  };
}

// ------------------------------------------------------------ list
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const params = [];
    let where = 'WHERE 1=1' + scopeClause(req.user, params);
    if (req.query.status) { params.push(req.query.status); where += ` AND g.status = $${params.length}`; }
    if (req.query.level) { params.push(Number(req.query.level)); where += ` AND g.level = $${params.length}`; }
    if (req.query.category) { params.push(req.query.category); where += ` AND g.category = $${params.length}`; }
    if (req.query.package_id) { params.push(Number(req.query.package_id)); where += ` AND g.package_id = $${params.length}`; }
    if (req.query.q) {
      params.push(`%${req.query.q}%`);
      where += ` AND (g.subject ILIKE $${params.length} OR g.number ILIKE $${params.length})`;
    }
    const { rows } = await pool.query(
      `SELECT g.*, p.code AS package_code, c.name AS company_name,
              u.name AS raised_by_name
         FROM grievances g
         JOIN packages p ON p.id = g.package_id
         JOIN companies c ON c.id = g.company_id
         JOIN users u ON u.id = g.raised_by_id
         ${where}
        ORDER BY g.created_at DESC
        LIMIT 200`,
      params
    );
    const now = await getNow(pool);
    const holidays = await loadHolidays(pool);
    res.json(rows.map((g) => serialize(g, req.user, now, holidays)));
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ duplicate check (live, while typing)
// Defect 1: previously duplicates were only computed inside POST / and
// only surfaced AFTER the grievance was already created (and the form
// navigated away, so the warning was never seen). This endpoint lets
// the raise-grievance form show earlier grievances live while typing.
router.get('/duplicates', requireAuth, async (req, res, next) => {
  try {
    const packageId = Number(req.query.package_id ?? req.query.packageId);
    const category = req.query.category;
    const subject = req.query.subject;
    if (!packageId || !category || !subject) {
      return res.status(400).json({ error: 'package_id, category and subject are required' });
    }
    // Contractors may only check their own company. Admins/officers must
    // name the company (contractorId -> that contractor's company, or
    // company_id directly); a contractorId that does not resolve is a 400.
    let companyId;
    if (req.user.role === 'contractor') {
      companyId = req.user.company_id;
    } else if (req.query.contractorId) {
      const { rows } = await pool.query(
        'SELECT company_id FROM users WHERE id = $1', [Number(req.query.contractorId)]);
      if (!rows[0]?.company_id) {
        return res.status(400).json({ error: 'contractorId does not belong to a contractor with a company' });
      }
      companyId = rows[0].company_id;
    } else if (req.query.company_id) {
      companyId = Number(req.query.company_id);
    } else {
      return res.status(400).json({ error: 'company_id or contractorId is required' });
    }
    const now = await getNow(pool);
    const since = new Date(now.getTime() - DUPLICATE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const duplicates = await findDuplicates(pool, {
      companyId, packageId, category, subject, since,
    });
    res.json({ duplicates, window_days: DUPLICATE_WINDOW_DAYS });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ create
router.post('/', requireAuth, async (req, res, next) => {
  try {
    if (req.user.role !== 'contractor') {
      return res.status(403).json({ error: 'Only contractors can raise grievances' });
    }
    const { package_id, category, subject, description, amount_involved, related_reference, link_to, confirm_duplicate } = req.body;
    if (!package_id || !category || !subject || !description) {
      return res.status(400).json({ error: 'package_id, category, subject and description are required' });
    }
    // Defect 1: warn/block BEFORE creating. If a duplicate exists and
    // the caller has not confirmed (confirm_duplicate) or linked to it
    // (link_to), do NOT create anything — return 409 with the matches
    // so the client can show them and let the contractor confirm or
    // link. A confirmed re-raise is a legitimate new grievance and is
    // created (201) with duplicate_warning attached.
    if (!confirm_duplicate && !link_to) {
      const now = await getNow(pool);
      const since = new Date(now.getTime() - DUPLICATE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
      const duplicates = await findDuplicates(pool, {
        companyId: req.user.company_id, packageId: package_id,
        category, subject, since,
      });
      if (duplicates.length) {
        return res.status(409).json({
          error: 'A similar grievance was raised recently. Confirm this is a new issue, or link it to the earlier grievance.',
          duplicates,
          duplicate_warning: {
            message: 'A similar grievance was raised recently.',
            matches: duplicates,
          },
        });
      }
    }
    const created = await withTx(async (client) => {
      const now = await getNow(client);
      const holidays = await loadHolidays(client);

      // Duplicate check: same company + package + category, similar subject, 30 days.
      const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      const duplicates = await findDuplicates(client, {
        companyId: req.user.company_id, packageId: package_id,
        category, subject, since,
      });

      // Routing snapshot: latest rule effective now for (category, package).
      const { rows: rules } = await client.query(
        `SELECT * FROM routing_rules
          WHERE category = $1 AND package_id = $2 AND effective_from <= $3
          ORDER BY effective_from DESC LIMIT 1`,
        [category, package_id, now]
      );
      const rule = rules[0];
      if (!rule || !rule.level1_officer_id) {
        return res.status(400).json({
          error: 'No routing rule for this category + package. Ask the admin to add one.',
        }) && null;
      }
      const { slaStart, ack, resolve } = initialDeadlines(now, holidays);
      const number = await nextNumber(client, now);
      const { rows: [g] } = await client.query(
        `INSERT INTO grievances
           (number, company_id, raised_by_id, package_id, category, subject,
            description, amount_involved, related_reference, status, level,
            level1_officer_id, level2_officer_id, level3_officer_id, current_officer_id,
            submitted_at, sla_start_date, ack_deadline, resolve_deadline,
            original_resolve_deadline, linked_grievance_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Submitted',1,
                 $10,$11,$12,$10,$13,$14,$15,$16,$16,$17)
         RETURNING *`,
        [number, req.user.company_id, req.user.id, package_id, category, subject,
         description, amount_involved || null, related_reference || null,
         rule.level1_officer_id, rule.level2_officer_id, rule.level3_officer_id,
         now, slaStart, ack, resolve, link_to || null]
      );
      await audit(client, g.id, req.user.id, 'create', 'status', null, 'Submitted');
      // Defect 3: previously only the L1 officer was notified. Admins
      // are notified of every new grievance as well.
      await notify(client, [rule.level1_officer_id, ...(await adminIds(client))], g.id, 'created',
        `New grievance ${number}`, `${subject} — acknowledge within 2 working days.`);
      return { grievance: g, duplicates };
    });
    if (!created) return; // error response already sent inside tx
    const full = await loadGrievance(pool, created.grievance.id);
    const now = await getNow(pool);
    const holidays = await loadHolidays(pool);
    res.status(201).json({
      ...serialize(full, req.user, now, holidays),
      duplicate_warning: created.duplicates.length
        ? { message: 'A similar grievance was raised recently.', matches: created.duplicates }
        : null,
    });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ detail
router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const params = [Number(req.params.id)];
    const where = scopeClause(req.user, params);
    const { rows } = await pool.query(
      `SELECT g.*, p.code AS package_code, p.name AS package_name,
              c.name AS company_name, u.name AS raised_by_name,
              o.name AS current_officer_name
         FROM grievances g
         JOIN packages p ON p.id = g.package_id
         JOIN companies c ON c.id = g.company_id
         JOIN users u ON u.id = g.raised_by_id
         LEFT JOIN users o ON o.id = g.current_officer_id
        WHERE g.id = $1 ${where}`,
      params
    );
    const g = rows[0];
    if (!g) return res.status(404).json({ error: 'Grievance not found' });
    const notes = await pool.query(
      `SELECT n.*, u.name AS author_name FROM notes n
        JOIN users u ON u.id = n.author_id
        WHERE n.grievance_id = $1 ORDER BY n.created_at`,
      [g.id]
    );
    const atts = await pool.query(
      'SELECT * FROM attachments WHERE grievance_id = $1 ORDER BY created_at',
      [g.id]
    );
    const now = await getNow(pool);
    const holidays = await loadHolidays(pool);
    res.json(serialize(g, req.user, now, holidays, notes.rows, atts.rows));
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ status transitions
router.post('/:id/status', requireAuth, async (req, res, next) => {
  try {
    const { to, reply, reason } = req.body;
    if (!to) return res.status(400).json({ error: 'Target status `to` is required' });
    const updated = await withTx(async (client) => {
      const now = await getNow(client);
      const holidays = await loadHolidays(client);
      const { rows } = await client.query(
        'SELECT * FROM grievances WHERE id = $1 FOR UPDATE', [Number(req.params.id)]
      );
      const g = rows[0];
      if (!g) { res.status(404).json({ error: 'Grievance not found' }); return null; }

      // Scope: contractors only their own company; officers only their cases.
      if (req.user.role === 'contractor' && g.company_id !== req.user.company_id) {
        res.status(403).json({ error: 'Not your grievance' }); return null;
      }
      if (req.user.role !== 'contractor' && req.user.role !== 'admin'
          && g.current_officer_id !== req.user.id) {
        res.status(403).json({ error: 'This grievance is not assigned to you' }); return null;
      }
      if (!canTransition(g.status, to, req.user.role)) {
        res.status(400).json({
          error: `Cannot move from ${g.status} to ${to} as ${req.user.role}`,
        });
        return null;
      }

      const from = g.status;
      const sets = ['status = $2', 'updated_at = $3'];
      const params = [g.id, to, now];
      let p = 4;

      if (to === 'Acknowledged') {
        sets.push(`acknowledged_at = $${p++}`); params.push(now);
      }
      if (to === 'Awaiting contractor') {
        // Clock pauses now.
        sets.push(`paused_at = $${p++}`, `pause_start_date = $${p++}`);
        params.push(now, istDateKey(now));
      }
      if (from === 'Awaiting contractor' && to === 'Under review') {
        // Clock resumes: shift deadlines by the working days paused.
        const pausedDays = workingDaysBetween(g.pause_start_date, istDateKey(now), holidays);
        if (pausedDays > 0) {
          const newResolve = shiftDeadline(g.resolve_deadline, pausedDays, holidays);
          const newAck = g.ack_deadline && !g.acknowledged_at
            ? shiftDeadline(g.ack_deadline, pausedDays, holidays) : g.ack_deadline;
          sets.push(`resolve_deadline = $${p++}`, `ack_deadline = $${p++}`,
            `total_paused_working_days = total_paused_working_days + $${p++}`,
            'paused_at = NULL', 'pause_start_date = NULL');
          params.push(newResolve, newAck, pausedDays);
          await audit(client, g.id, req.user.id, 'clock_resume', 'total_paused_working_days',
            String(g.total_paused_working_days), String(g.total_paused_working_days + pausedDays));
        } else {
          sets.push('paused_at = NULL', 'pause_start_date = NULL');
        }
      }
      if (to === 'Resolved') {
        sets.push(`resolved_at = $${p++}`, `resolved_reply = $${p++}`);
        params.push(now, reply || null);
      }
      if (to === 'Closed' && from === 'Resolved') {
        sets.push(`closed_at = $${p++}`); params.push(now);
      }
      if (to === 'Under review' && from === 'Resolved') {
        // Contractor disputes within 10 working days -> reopen.
        const daysSince = workingDaysBetween(istDateKey(new Date(g.resolved_at)), istDateKey(now), holidays);
        if (daysSince > REOPEN_WINDOW_DAYS) {
          res.status(400).json({
            error: `Reopen window of ${REOPEN_WINDOW_DAYS} working days has passed`,
          });
          return null;
        }
        sets.push('resolved_at = NULL', 'resolved_reply = NULL',
          'reopened_count = reopened_count + 1',
          `resolve_deadline = $${p++}`);
        // Fresh 7-working-day resolve window from the reopen date.
        const { resolve } = initialDeadlines(now, holidays);
        params.push(resolve);
        await audit(client, g.id, req.user.id, 'reopen', 'status', 'Resolved', 'Under review');
      }

      await client.query(
        `UPDATE grievances SET ${sets.join(', ')} WHERE id = $1`, params
      );
      await audit(client, g.id, req.user.id, 'status_change', 'status', from, to);
      const recipients = req.user.role === 'contractor'
        ? [g.current_officer_id]
        : [g.raised_by_id, g.current_officer_id];
      // Defect 3: admins are notified of every status change too (the
      // Notifications page promises this). The assigned officer is
      // already in `recipients` via current_officer_id.
      await notify(client, [...recipients, ...(await adminIds(client))], g.id, 'status_change',
        `Grievance ${g.number}: ${from} → ${to}`,
        `${req.user.name} moved ${g.number} from ${from} to ${to}.` +
        (reason ? ` Reason: ${reason}` : '') + (reply ? ` Reply: ${reply}` : ''));
      const fresh = await loadGrievance(client, g.id);
      return fresh;
    });
    if (!updated) return;
    const now = await getNow(pool);
    const holidays = await loadHolidays(pool);
    res.json(serialize(updated, req.user, now, holidays));
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ notes
router.post('/:id/notes', requireAuth, async (req, res, next) => {
  try {
    const { body, is_internal } = req.body;
    if (!body) return res.status(400).json({ error: 'Note body is required' });
    if (is_internal && req.user.role === 'contractor') {
      return res.status(403).json({ error: 'Contractors cannot add internal notes' });
    }
    const { rows } = await pool.query(
      `SELECT * FROM grievances WHERE id = $1`, [Number(req.params.id)]
    );
    const g = rows[0];
    if (!g) return res.status(404).json({ error: 'Grievance not found' });
    if (req.user.role === 'contractor' && g.company_id !== req.user.company_id) {
      return res.status(403).json({ error: 'Not your grievance' });
    }
    const { rows: [note] } = await pool.query(
      `INSERT INTO notes (grievance_id, author_id, body, is_internal)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [g.id, req.user.id, body, !!is_internal]
    );
    await pool.query(
      `INSERT INTO audit_log (grievance_id, actor_id, action, field, old_value, new_value)
       VALUES ($1, $2, 'note_added', $3, NULL, NULL)`,
      [g.id, req.user.id, is_internal ? 'internal note' : 'note']
    );
    res.status(201).json(note);
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ attachments
router.post('/:id/attachments', requireAuth, upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const isInternal = req.body.is_internal === 'true' || req.body.is_internal === true;
    if (isInternal && req.user.role === 'contractor') {
      fs.unlinkSync(req.file.path);
      return res.status(403).json({ error: 'Contractors cannot add internal attachments' });
    }
    const { rows } = await pool.query('SELECT * FROM grievances WHERE id = $1', [Number(req.params.id)]);
    const g = rows[0];
    if (!g) { fs.unlinkSync(req.file.path); return res.status(404).json({ error: 'Grievance not found' }); }
    if (req.user.role === 'contractor' && g.company_id !== req.user.company_id) {
      fs.unlinkSync(req.file.path);
      return res.status(403).json({ error: 'Not your grievance' });
    }
    const { rows: [att] } = await pool.query(
      `INSERT INTO attachments (grievance_id, uploader_id, filename, stored_name, mime_type, size_bytes, is_internal)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [g.id, req.user.id, req.file.originalname, req.file.filename, req.file.mimetype, req.file.size, isInternal]
    );
    res.status(201).json(att);
  } catch (err) { next(err); }
});

router.get('/attachments/:attId/download', requireAuth, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT a.*, g.company_id FROM attachments a
        JOIN grievances g ON g.id = a.grievance_id WHERE a.id = $1`,
      [Number(req.params.attId)]
    );
    const att = rows[0];
    if (!att) return res.status(404).json({ error: 'Attachment not found' });
    // Server-side visibility: contractors can never fetch internal files,
    // even with the direct URL, and never another company's files.
    if (req.user.role === 'contractor' &&
        (att.is_internal || att.company_id !== req.user.company_id)) {
      return res.status(403).json({ error: 'Not allowed' });
    }
    const filePath = path.join(UPLOAD_DIR, att.stored_name);
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File missing on disk' });
    res.download(filePath, att.filename);
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ audit trail
router.get('/:id/audit', requireAuth, async (req, res, next) => {
  try {
    // Scope first, exactly like the detail route: contractors only their
    // own company's grievances (404 otherwise — no existence leak),
    // officers only cases they handle/handled, admin all.
    const params = [Number(req.params.id)];
    const where = scopeClause(req.user, params);
    const { rows: scoped } = await pool.query(
      'SELECT g.id, g.company_id FROM grievances g WHERE g.id = $1' + where,
      params
    );
    if (!scoped[0]) return res.status(404).json({ error: 'Grievance not found' });
    const { rows } = await pool.query(
      `SELECT a.*, u.name AS actor_name FROM audit_log a
        LEFT JOIN users u ON u.id = a.actor_id
        WHERE a.grievance_id = $1 ORDER BY a.created_at, a.id`,
      [Number(req.params.id)]
    );
    // Defect 2: contractors NEVER receive internal-note audit entries.
    res.json(visibleAudit(rows, req.user));
  } catch (err) { next(err); }
});

export default router;
