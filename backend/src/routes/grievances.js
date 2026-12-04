import express from 'express';
import crypto from 'node:crypto';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pool, withTx } from '../db.js';
import { getNow } from '../clock.js';
import { requireAuth, publicUser } from '../auth.js';
import { notify } from '../services/notifications.js';
import { findDuplicates, DUPLICATE_WINDOW_DAYS } from '../services/duplicates.js';
import { isIntString, isNonEmptyString, maxLength } from '../validate.js';
import {
  MAX_ATTACHMENTS_PER_GRIEVANCE,
  MAX_ATTACHMENT_BYTES_PER_GRIEVANCE,
  attachmentFileFilter,
  sanitizeFilename,
  validateAttachmentFile,
} from '../attachments.js';
import {
  AUTO_CLOSE_DAYS,
  REOPEN_WINDOW_DAYS,
  ageWorkingDays,
  allowedTargets,
  canTransition,
  initialDeadlines,
  pausedWorkingHours,
  shiftDeadline,
  shiftDeadlineHours,
} from '../services/sla.js';
import { initialLevelFor, reopenPolicy, resolveOfficerOn, slaMode } from '../variants.js';
import {
  computeDeadline,
  formatIST,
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
  // M-4: extension + declared MIME are checked before anything reaches
  // disk; content (magic bytes) is verified by validateAttachmentFile
  // after the upload, before the row is written.
  fileFilter: attachmentFileFilter,
});

/**
 * M-6: multer errors must not reach the generic 500 handler. A file over
 * the 25 MB limit is a 413; other upload errors (e.g. a truncated
 * multipart body) are a 400. A partial file left on disk by a failed
 * upload is removed.
 */
function uploadSingle(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (req.file?.path) {
      try { fs.unlinkSync(req.file.path); } catch { /* already gone */ }
    }
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'File is too large (maximum 25 MB)' });
    }
    // M-4: the fileFilter rejects disallowed types with status 400.
    if (err.status === 400) {
      return res.status(400).json({ error: err.message });
    }
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: err.message });
    }
    return next(err);
  });
}

/** M-5: remove an uploaded file without ever turning a failure into a 500. */
function removeUpload(file) {
  if (!file?.path) return;
  try { fs.unlinkSync(file.path); } catch { /* already gone */ }
}

/**
 * M-5: authorization BEFORE any file reaches disk. Loads the grievance
 * and enforces the same scope rules as the handler (contractors: own
 * company; officers: assigned cases; admin: all) — so an unauthorized
 * upload is refused with 403/404 and nothing is written. The handler
 * re-checks the same rules after the upload (defence in depth) and
 * attaches the loaded grievance to the request for reuse.
 */
async function requireAttachmentAccess(req, res, next) {
  try {
    const id = await resolveGrievanceId(pool, req.params.id);
    if (id === null) return res.status(404).json({ error: 'Grievance not found' });
    const { rows } = await pool.query('SELECT * FROM grievances WHERE id = $1', [id]);
    const g = rows[0];
    if (!g) return res.status(404).json({ error: 'Grievance not found' });
    if (req.user.role === 'contractor' && g.company_id !== req.user.company_id) {
      return res.status(403).json({ error: 'Not your grievance' });
    }
    if (!officerCanAccess(g, req.user) && req.user.role !== 'contractor') {
      return res.status(403).json({ error: 'This grievance is not assigned to you' });
    }
    req.grievance = g;
    next();
  } catch (err) { next(err); }
}

/** Next grievance number, e.g. GRV-2026-0001. */
async function nextNumber(client, submittedAt) {
  const year = new Date(submittedAt).getFullYear();
  const { rows } = await client.query("SELECT nextval('grievance_seq') AS n");
  return `GRV-${year}-${String(rows[0].n).padStart(4, '0')}`;
}

/**
 * Resolve a grievance identifier from the URL: a numeric id, or a grievance
 * number such as GRV-2026-0007. Anything else resolves to null (→ 404).
 * Previously Number(param) turned "GRV-2026-0007" into NaN and pg threw
 * "invalid input syntax for type integer" — an HTTP 500 on a public route.
 * `db` is the pool or a transaction client (both expose .query).
 */
async function resolveGrievanceId(db, param) {
  if (/^\d+$/.test(param)) return Number(param);
  if (/^GRV-\d{4}-\d{4}$/.test(param)) {
    const { rows } = await db.query('SELECT id FROM grievances WHERE number = $1', [param]);
    return rows[0] ? rows[0].id : null;
  }
  return null;
}

/** Notify helper lives in services/notifications.js (gap c): it takes an
 * idempotency key, so a retried call with the same key cannot
 * double-notify. See the status route for the `Idempotency-Key` header. */
async function audit(client, grievanceId, actorId, action, field, oldValue, newValue) {
  await client.query(
    `INSERT INTO audit_log (grievance_id, actor_id, action, field, old_value, new_value)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [grievanceId, actorId, action, field, oldValue ?? null, newValue ?? null]
  );
}

/** Scope filter for list/detail: contractors see only their company. */
/** Categories from the assignment PDF (schema.sql CHECK mirrors this list). */
const CATEGORIES = [
  'payment_delay', 'rfi_inspection_delay', 'drawing_approval_delay',
  'land_site_hindrance', 'utility_shifting', 'extension_of_time', 'other',
];

/**
 * May this officer touch a grievance's notes/attachments? Officers may
 * only act on grievances currently assigned to them or handled by them
 * at an earlier level (same rule as scopeClause for reads); admins may
 * act on any. Contractors are checked separately (company scope).
 */
function officerCanAccess(g, user) {
  if (user.role === 'admin') return true;
  if (user.role !== 'officer_l1' && user.role !== 'officer_l2' && user.role !== 'officer_l3') return false;
  return g.current_officer_id === user.id
    || g.level1_officer_id === user.id
    || g.level2_officer_id === user.id
    || g.level3_officer_id === user.id;
}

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
/** Audit rows a contractor may see: internal-note AND internal-attachment
 * entries are removed ENTIRELY (defect 2) — existence, author and time
 * must never leak. The audit row for an internal note is written with
 * field='internal note' (see the notes route) and for an internal
 * attachment with field='internal attachment' (see the attachments
 * route); officers/admins still see the full trail. */
function visibleAudit(rows, viewer) {
  if (viewer.role !== 'contractor') return rows;
  return rows
    .filter(
      (a) => !(a.field && a.field.toLowerCase().includes('internal'))
    )
    // Defect 7 (1 Dec 2026): internal DB column names (resolve_deadline,
    // breached, level, …) used to reach the contractor's screen AND the
    // API response verbatim. Contractors now get friendly labels, and
    // true/false becomes Yes/No — mapped here, server-side, so no client
    // can ever see the raw names.
    .map((a) => {
      const label = CONTRACTOR_FIELD_LABELS[a.field] || a.field;
      const bool = (v) => (v === 'true' ? 'Yes' : v === 'false' ? 'No' : v);
      return {
        ...a,
        field: label,
        old_value: a.field === 'breached' ? bool(a.old_value) : a.old_value,
        new_value: a.field === 'breached' ? bool(a.new_value) : a.new_value,
      };
    });
}

/** Friendly labels for audit fields shown to contractors. */
const CONTRACTOR_FIELD_LABELS = {
  status: 'Status',
  level: 'Escalation level',
  current_officer_id: 'Assigned officer',
  resolve_deadline: 'Resolve deadline',
  ack_deadline: 'Acknowledge deadline',
  breached: 'SLA breach',
  total_paused_working_days: 'Paused working days',
  total_paused_working_hours: 'Paused working hours',
  note: 'Note',
  'internal note': 'Note',
  attachment: 'Attachment',
  'internal attachment': 'Attachment',
  paused_working_days: 'Paused working days',
  reminder: 'Reminder',
};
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
      deadlineChanged && ((g.total_paused_working_days || 0) > 0
        || (g.total_paused_working_hours || 0) > 0),
    sla_start_date: g.sla_start_date ? toKey(g.sla_start_date) : null,
    pause_start_date: g.pause_start_date ? toKey(g.pause_start_date) : null,
    age_working_days: age,
    // Redesign, 3 Dec 2026: display-only working days left to the
    // resolve deadline (same working-day calendar as the deadline
    // itself — holidays + weekends skipped). Not a rule change: the
    // deadline still comes from the SLA service. 0 = due today;
    // negative = overdue (breached is the authoritative overdue flag).
    // Null for Resolved/Closed, which have no live deadline.
    sla_working_days_remaining:
      g.status === 'Resolved' || g.status === 'Closed' || !g.resolve_deadline
        ? null
        : workingDaysBetween(istDateKey(now), toKey(g.resolve_deadline), holidays),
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
    if (req.query.level) {
      if (!/^\d+$/.test(req.query.level)) return res.status(400).json({ error: 'level must be an integer' });
      params.push(Number(req.query.level)); where += ` AND g.level = $${params.length}`;
    }
    if (req.query.category) { params.push(req.query.category); where += ` AND g.category = $${params.length}`; }
    if (req.query.package_id) {
      if (!/^\d+$/.test(req.query.package_id)) return res.status(400).json({ error: 'package_id must be an integer' });
      params.push(Number(req.query.package_id)); where += ` AND g.package_id = $${params.length}`;
    }
    if (req.query.q) {
      // M-3: escape LIKE wildcards in the search term — without this, a
      // search for '%' matches every grievance and '_' matches any single
      // character. Backslash is the escape character (ESCAPE '\').
      const escaped = String(req.query.q)
        .replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
      params.push(`%${escaped}%`);
      where += ` AND (g.subject ILIKE $${params.length} ESCAPE '\\' OR g.number ILIKE $${params.length} ESCAPE '\\')`;
    }
    // Fix pass 7: breach is a first-class filter — `?breached=true` lists
    // only breached grievances (the list page has a "Breached only"
    // checkbox for it). Anything other than 'true'/'false' is a 400.
    if (req.query.breached !== undefined) {
      if (req.query.breached !== 'true' && req.query.breached !== 'false') {
        return res.status(400).json({ error: "breached must be 'true' or 'false'" });
      }
      params.push(req.query.breached === 'true');
      where += ` AND g.breached = $${params.length}`;
    }
    // Fix pass 7: pagination. When `page` or `page_size` is given, the
    // response is a page envelope { rows, total, page, page_size,
    // total_pages }; without them the response stays a bare array (capped
    // at 200 rows) so existing callers — the deep-link resolver in the
    // detail page, the export, the tests — keep working unchanged.
    const paginated = req.query.page !== undefined || req.query.page_size !== undefined;
    let page = 1;
    let pageSize = 50;
    if (paginated) {
      if (req.query.page !== undefined) {
        if (!/^\d+$/.test(req.query.page) || Number(req.query.page) < 1) {
          return res.status(400).json({ error: 'page must be an integer >= 1' });
        }
        page = Number(req.query.page);
      }
      if (req.query.page_size !== undefined) {
        if (!/^\d+$/.test(req.query.page_size)
            || Number(req.query.page_size) < 1 || Number(req.query.page_size) > 100) {
          return res.status(400).json({ error: 'page_size must be an integer between 1 and 100' });
        }
        pageSize = Number(req.query.page_size);
      }
    }
    const baseQuery = `SELECT g.*, p.code AS package_code, c.name AS company_name,
              u.name AS raised_by_name
         FROM grievances g
         JOIN packages p ON p.id = g.package_id
         JOIN companies c ON c.id = g.company_id
         JOIN users u ON u.id = g.raised_by_id
         ${where}
        ORDER BY g.created_at DESC`;
    const now = await getNow(pool);
    const holidays = await loadHolidays(pool);
    if (!paginated) {
      const { rows } = await pool.query(`${baseQuery} LIMIT 200`, params);
      return res.json(rows.map((g) => serialize(g, req.user, now, holidays)));
    }
    const { rows: [{ total }] } = await pool.query(
      `SELECT COUNT(*)::int AS total FROM grievances g ${where}`, params
    );
    const offset = (page - 1) * pageSize;
    const { rows } = await pool.query(
      `${baseQuery} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, offset]
    );
    res.json({
      rows: rows.map((g) => serialize(g, req.user, now, holidays)),
      total,
      page,
      page_size: pageSize,
      total_pages: Math.max(1, Math.ceil(total / pageSize)),
    });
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
      if (!/^\d+$/.test(req.query.company_id)) {
        return res.status(400).json({ error: 'company_id must be an integer' });
      }
      companyId = Number(req.query.company_id);
    } else {
      return res.status(400).json({ error: 'company_id or contractorId is required' });
    }
    // H-7: an officer may only probe companies they are actually assigned
    // to (at least one grievance where they are the L1/L2/L3 or current
    // officer). Without this, any officer could pass any company_id and
    // read duplicate subjects/numbers for a company they never serve.
    // Admins may query any company; contractors are pinned above.
    if (req.user.role.startsWith('officer_')) {
      const { rows: assigned } = await pool.query(
        `SELECT 1 FROM grievances WHERE company_id = $1
            AND (level1_officer_id = $2 OR level2_officer_id = $2
              OR level3_officer_id = $2 OR current_officer_id = $2)
           LIMIT 1`,
        [companyId, req.user.id]
      );
      if (!assigned[0]) {
        return res.status(403).json({ error: 'Not assigned to this company' });
      }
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
    // M-7: validate inputs here (400) instead of letting the DB reject
    // them with a 500. package_id/link_to must be integers; subject and
    // description are length-capped.
    if (!isIntString(package_id)) {
      return res.status(400).json({ error: 'package_id must be an integer' });
    }
    if (!isNonEmptyString(subject) || !maxLength(subject, 500)) {
      return res.status(400).json({ error: 'subject must be a non-empty string of at most 500 characters' });
    }
    if (!isNonEmptyString(description) || !maxLength(description, 20000)) {
      return res.status(400).json({ error: 'description must be a non-empty string of at most 20000 characters' });
    }
    if (link_to !== undefined && link_to !== null && link_to !== '' && !isIntString(link_to)) {
      return res.status(400).json({ error: 'link_to must be an integer grievance id' });
    }
    // Validate inputs here (400) instead of letting the DB reject them
    // with a 500: unknown category, unknown package, a non-numeric
    // amount, or a bogus link_to used to surface as a bare 500.
    if (!CATEGORIES.includes(category)) {
      return res.status(400).json({ error: `Unknown category: ${category}` });
    }
    const { rows: [pkg] } = await pool.query('SELECT id FROM packages WHERE id = $1', [Number(package_id)]);
    if (!pkg) return res.status(400).json({ error: 'Package not found' });
    if (amount_involved !== undefined && amount_involved !== null && amount_involved !== ''
        && (!Number.isFinite(Number(amount_involved)) || Number(amount_involved) < 0)) {
      return res.status(400).json({ error: 'amount_involved must be a number of 0 or more' });
    }
    if (link_to !== undefined && link_to !== null && link_to !== '') {
      const { rows: [linked] } = await pool.query(
        'SELECT id, company_id, category FROM grievances WHERE id = $1', [Number(link_to)]);
      if (!linked) return res.status(400).json({ error: 'Linked grievance not found' });
      if (linked.company_id !== req.user.company_id || linked.category !== category) {
        return res.status(400).json({ error: 'Linked grievance must be from your company and the same category' });
      }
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
      // VARIANT-DEPENDENT (variant A) — inactive until Rodic confirms
      // A/B/C/D: a grievance over Rs 25 lakh starts at Level 2.
      // initialLevelFor() returns 1 unless variant A is active, so the
      // core path below is unchanged: level 1, L1 officer, ack deadline.
      // The start level is computed BEFORE the deadlines, so an L2 start
      // gets the L2 resolve SLA — 5 working days, not L1's 7.
      const startLevel = initialLevelFor(amount_involved);
      const { slaStart, ack, resolve } = initialDeadlines(now, holidays, startLevel);
      const startOfficerId = startLevel === 2
        ? (rule.level2_officer_id || rule.level1_officer_id)
        : rule.level1_officer_id;
      // VARIANT-DEPENDENT (variant D) — inactive until Rodic confirms
      // A/B/C/D: when D is active and the rostered officer is on leave
      // today, the grievance goes to their named alternate; the rostered
      // ids stay in the levelN_officer_id snapshot so the history shows
      // both names. Core: resolved.officerId === startOfficerId.
      const resolved = await resolveOfficerOn(client, startOfficerId, istDateKey(now));
      const ackDeadline = startLevel === 2 ? null : ack;
      const number = await nextNumber(client, now);
      const { rows: [g] } = await client.query(
        `INSERT INTO grievances
           (number, company_id, raised_by_id, package_id, category, subject,
            description, amount_involved, related_reference, status, level,
            level1_officer_id, level2_officer_id, level3_officer_id, current_officer_id,
            submitted_at, sla_start_date, ack_deadline, resolve_deadline,
            original_resolve_deadline, linked_grievance_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Submitted',$18,
                 $10,$11,$12,$19,$13,$14,$15,$16,$16,$17)
         RETURNING *`,
        [number, req.user.company_id, req.user.id, package_id, category, subject,
         description, amount_involved || null, related_reference || null,
         rule.level1_officer_id, rule.level2_officer_id, rule.level3_officer_id,
         now, slaStart, ackDeadline, resolve, link_to || null,
         startLevel, resolved.officerId]
      );
      await audit(client, g.id, req.user.id, 'create', 'status', null, 'Submitted');
      // Variant D: when the case went to a named alternate, the history
      // must show both names (rostered officer -> alternate).
      if (resolved.alternateOfficerId) {
        const { rows: names } = await client.query(
          'SELECT id, name FROM users WHERE id = ANY($1::int[])',
          [[resolved.rosteredOfficerId, resolved.alternateOfficerId]]
        );
        const rosteredName = names.find((u) => u.id === resolved.rosteredOfficerId)?.name
          ?? `officer #${resolved.rosteredOfficerId}`;
        const alternateName = names.find((u) => u.id === resolved.alternateOfficerId)?.name
          ?? `officer #${resolved.alternateOfficerId}`;
        await audit(client, g.id, req.user.id, 'route_alternate', 'current_officer_id',
          `${rosteredName} (rostered)`, `${alternateName} (alternate, on leave cover)`);
      }
      // Defect 3: previously only the L1 officer was notified. Admins
      // are notified of every new grievance as well. Key is deterministic
      // (gap c): a grievance is created once, so a replayed create can
      // never double-notify.
      await notify(client, [resolved.officerId, ...(await adminIds(client))], g.id, 'created',
        `New grievance ${number}`,
        startLevel === 2
          ? `${subject} — resolve within 5 working days (Level 2).`
          : `${subject} — acknowledge within 2 working days.`,
        `created:${g.id}`);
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

// ------------------------------------------------------------ Excel register export (stretch, 1 Dec 2026)
// GET /api/grievances/export.xlsx — the grievance register as a real .xlsx
// file. Same scoping as the list (contractors: own company only; officers:
// cases they handle; admin: everything). PUBLIC fields only — internal
// notes and attachments are never columns here and are never read for
// this export, so they cannot leak through it.
// NOTE: defined BEFORE the /:id route — Express matches in order, and
// /:id would otherwise swallow "export.xlsx" as an id.
router.get('/export.xlsx', requireAuth, async (req, res, next) => {
  try {
    const params = [];
    const where = 'WHERE 1=1' + scopeClause(req.user, params);
    const { rows } = await pool.query(
      `SELECT g.number, g.status, g.level, g.category, g.subject,
              g.amount_involved, p.code AS package_code, c.name AS company_name,
              o.name AS current_officer_name, g.submitted_at, g.sla_start_date,
              g.ack_deadline, g.resolve_deadline, g.original_resolve_deadline,
              g.breached, g.total_paused_working_days, g.satisfaction_rating
         FROM grievances g
         JOIN packages p ON p.id = g.package_id
         JOIN companies c ON c.id = g.company_id
         LEFT JOIN users o ON o.id = g.current_officer_id
        ${where}
        ORDER BY g.id`,
      params
    );
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Rodic Grievance Redressal Portal';
    const ws = wb.addWorksheet('Grievance register');
    ws.columns = [
      { header: 'Grievance no.', key: 'number', width: 16 },
      { header: 'Status', key: 'status', width: 18 },
      { header: 'Level', key: 'level', width: 7 },
      { header: 'Package', key: 'package_code', width: 10 },
      { header: 'Category', key: 'category', width: 22 },
      { header: 'Subject', key: 'subject', width: 46 },
      { header: 'Company', key: 'company_name', width: 26 },
      { header: 'Current officer', key: 'current_officer_name', width: 20 },
      { header: 'Amount involved (Rs)', key: 'amount_involved', width: 19 },
      { header: 'Submitted (IST)', key: 'submitted_at', width: 22 },
      { header: 'SLA start', key: 'sla_start_date', width: 12 },
      { header: 'Ack deadline (IST)', key: 'ack_deadline', width: 22 },
      { header: 'Resolve deadline (IST)', key: 'resolve_deadline', width: 22 },
      { header: 'Original resolve deadline (IST)', key: 'original_resolve_deadline', width: 26 },
      { header: 'Breached', key: 'breached', width: 10 },
      { header: 'Paused working days', key: 'total_paused_working_days', width: 19 },
      { header: 'Satisfaction (1-5)', key: 'satisfaction_rating', width: 17 },
    ];
    for (const r of rows) {
      ws.addRow({
        ...r,
        submitted_at: r.submitted_at ? formatIST(r.submitted_at) : '',
        ack_deadline: r.ack_deadline ? formatIST(r.ack_deadline) : '',
        resolve_deadline: r.resolve_deadline ? formatIST(r.resolve_deadline) : '',
        original_resolve_deadline: r.original_resolve_deadline ? formatIST(r.original_resolve_deadline) : '',
        breached: r.breached ? 'Yes' : 'No',
      });
    }
    ws.getRow(1).font = { bold: true };
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="grievance-register.xlsx"');
    await wb.xlsx.write(res);
    // M-2: audit the export (scope 'admin': a data-access event, no
    // single grievance; new_value carries the row count). Best-effort —
    // a logging failure must not break the download itself.
    try {
      await pool.query(
        `INSERT INTO audit_log (grievance_id, scope, actor_id, action, field, old_value, new_value)
         VALUES (NULL, 'admin', $1, 'export', 'grievance_register', NULL, $2)`,
        [req.user.id, String(rows.length)]
      );
    } catch (auditErr) { console.error('[api] export audit failed:', auditErr.message); }
    res.end();
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ detail
router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const id = await resolveGrievanceId(pool, req.params.id);
    if (id === null) return res.status(404).json({ error: 'Grievance not found' });
    const params = [id];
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

// ------------------------------------------------------------ PDF acknowledgement letter (stretch, 1 Dec 2026)
// GET /api/grievances/:id/acknowledgement.pdf — a one-page letter the
// contractor can download as proof the grievance was registered: grievance
// number, dates, package/category, current status and officer. PUBLIC
// fields only — no internal notes, no attachments, no internal deadlines.
// `compress: false` keeps the text findable in the file (and testable).
router.get('/:id/acknowledgement.pdf', requireAuth, async (req, res, next) => {
  try {
    const id = await resolveGrievanceId(pool, req.params.id);
    if (id === null) return res.status(404).json({ error: 'Grievance not found' });
    const params = [id];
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
    const PDFDocument = (await import('pdfkit')).default;
    const doc = new PDFDocument({ compress: false, margin: 56 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${g.number}-acknowledgement.pdf"`);
    doc.pipe(res);
    doc.fontSize(16).fillColor('#0f2a44').text('Rodic Consultants', { align: 'left' });
    doc.fontSize(11).fillColor('#555555').text('Contractor Grievance Redressal Portal');
    doc.moveDown();
    doc.fontSize(14).fillColor('#0f2a44').text('Acknowledgement of Grievance');
    doc.moveDown(0.5);
    doc.fontSize(11).fillColor('#000000');
    const line = (label, value) => doc.text(`${label}: `, { continued: true }).font('Helvetica-Bold').text(String(value ?? '—')).font('Helvetica');
    line('Grievance number', g.number);
    line('Raised by', `${g.raised_by_name} (${g.company_name})`);
    line('Package', `${g.package_code} — ${g.package_name}`);
    line('Category', g.category);
    line('Subject', g.subject);
    line('Submitted (IST)', formatIST(g.submitted_at));
    line('SLA start date', toKey(g.sla_start_date));
    line('Acknowledge by (IST)', g.ack_deadline ? formatIST(g.ack_deadline) : '—');
    line('Resolve by (IST)', formatIST(g.resolve_deadline));
    line('Current status', `${g.status} (Level ${g.level})`);
    line('Current officer', g.current_officer_name || '—');
    doc.moveDown();
    doc.fontSize(10).fillColor('#555555').text(
      'This letter acknowledges receipt of the grievance above. Deadlines are counted in working days (IST) ' +
      'as per the Rodic grievance redressal process. Please quote the grievance number in all correspondence.'
    );
    doc.end();
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ status transitions
router.post('/:id/status', requireAuth, async (req, res, next) => {
  try {
    const { to, reply, reason } = req.body;
    if (!to) return res.status(400).json({ error: 'Target status `to` is required' });
    // M-7: bound the free-text fields that land in notifications.
    if (!maxLength(reply, 5000) || !maxLength(reason, 5000)) {
      return res.status(400).json({ error: 'reply and reason must each be at most 5000 characters' });
    }
    let replayed = false; // set when an Idempotency-Key replay is served
    const updated = await withTx(async (client) => {
      const now = await getNow(client);
      const holidays = await loadHolidays(client);
      const id = await resolveGrievanceId(client, req.params.id);
      if (id === null) { res.status(404).json({ error: 'Grievance not found' }); return null; }
      const { rows } = await client.query(
        'SELECT * FROM grievances WHERE id = $1 FOR UPDATE', [id]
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
      // Gap (c): request-level idempotency. A client that retries a
      // status change sends the same `Idempotency-Key` header; if this
      // exact transition was already applied under that key, return the
      // current grievance WITHOUT re-executing it (no new audit row, no
      // new notifications). Without a header each request gets a fresh
      // random key, so a repeated transition still notifies — correct,
      // the same transition can legitimately happen twice over a
      // grievance's life. The check runs BEFORE canTransition: after a
      // successful first attempt the status is already `to`, so a
      // replay would otherwise be rejected as an invalid transition.
      const idemHeader = typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key'].trim().slice(0, 128) : '';
      const idemKey = idemHeader
        ? `status:${g.id}:${g.status}:${to}:${idemHeader}`
        : `status:${g.id}:${g.status}:${to}:${crypto.randomUUID()}`;
      if (idemHeader) {
        // Match ANY `from`: a replay arrives after the first attempt
        // already moved the status to `to`, so the key built from the
        // CURRENT status would never match the stored one. The key's
        // `from` segment is informational; the match is on
        // grievance + target + header. (LIKE wildcards in `to`/header
        // are escaped — both come from the request.)
        const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
        const { rows: seen } = await client.query(
          `SELECT 1 FROM notifications
            WHERE idempotency_key LIKE $1 ESCAPE '\\' LIMIT 1`,
          [`${esc(`status:${g.id}`)}:%:${esc(to)}:${esc(idemHeader)}:%`]
        );
        if (seen.length) {
          replayed = true;
          return loadGrievance(client, g.id);
        }
      }
      if (!canTransition(g.status, to, req.user.role)) {
        res.status(400).json({
          error: `Cannot move from ${g.status} to ${to} as ${req.user.role}`,
        });
        return null;
      }
      // The assignment says L1 "resolves with a written reply": a
      // resolution without one is rejected. Checked AFTER canTransition
      // so an invalid transition still reports "Cannot move".
      if (to === 'Resolved' && (!reply || !String(reply).trim())) {
        res.status(400).json({ error: 'A written reply is required to resolve a grievance' });
        return null;
      }

      const from = g.status;
      // A dispute lands the grievance in the 'Reopened' state (PDF status
      // flow) instead of jumping straight back to 'Under review'; the
      // officer then moves Reopened → Under review (TRANSITIONS in
      // services/sla.js). `actualTo` is the status actually written.
      let actualTo = to;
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
        // Clock resumes: shift deadlines by the working time paused.
        // VARIANT-DEPENDENT (variant B): when B is active the pause is
        // measured in working hours from the exact pause instant and the
        // deadlines shift by those hours; otherwise (core) it is
        // measured in whole working days. Inactive by default.
        if (slaMode() === 'working-hours') {
          const pausedHours = pausedWorkingHours(g, now, holidays);
          if (pausedHours > 0) {
            const newResolve = shiftDeadlineHours(g.resolve_deadline, pausedHours, holidays);
            const newAck = g.ack_deadline && !g.acknowledged_at
              ? shiftDeadlineHours(g.ack_deadline, pausedHours, holidays) : g.ack_deadline;
            sets.push(`resolve_deadline = $${p++}`, `ack_deadline = $${p++}`,
              `total_paused_working_hours = total_paused_working_hours + $${p++}`,
              'paused_at = NULL', 'pause_start_date = NULL');
            params.push(newResolve, newAck, pausedHours);
            await audit(client, g.id, req.user.id, 'clock_resume', 'total_paused_working_hours',
              String(g.total_paused_working_hours || 0), String((g.total_paused_working_hours || 0) + pausedHours));
          } else {
            sets.push('paused_at = NULL', 'pause_start_date = NULL');
          }
        } else {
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
        actualTo = 'Reopened';
        params[1] = 'Reopened';
        // VARIANT-DEPENDENT (variant C) — inactive until Rodic confirms
        // A/B/C/D: a second dispute goes straight to Level 3 with a
        // 3-working-day deadline instead of reopening. reopenPolicy()
        // returns the core behaviour unless variant C is active and this
        // grievance has already been reopened once.
        const policy = reopenPolicy(g);
        if (policy.redirectToLevel3) {
          // Fresh handling at Level 3: the old L1 acknowledgement no
          // longer applies (ack_deadline / acknowledged_at are cleared,
          // exactly as a variant-A grievance starts at L2 with no ack
          // step); the L3 officer picks the case up from Reopened.
          sets.push('resolved_at = NULL', 'resolved_reply = NULL',
            'ack_deadline = NULL', 'acknowledged_at = NULL',
            'reopened_count = reopened_count + 1',
            'level = 3', `current_officer_id = $${p++}`, `resolve_deadline = $${p++}`);
          params.push(g.level3_officer_id,
            computeDeadline(istDateKey(now), policy.deadlineDays, holidays));
          await audit(client, g.id, req.user.id, 'reopen', 'status', 'Resolved', 'Reopened');
          await audit(client, g.id, req.user.id, 'reopen', 'level', String(g.level), '3');
        } else {
          sets.push('resolved_at = NULL', 'resolved_reply = NULL',
            'reopened_count = reopened_count + 1',
            `resolve_deadline = $${p++}`);
          // Fresh resolve window from the reopen date, per the SLA table
          // for the grievance's current level (7 wd at L1, 5 wd at L2/L3).
          const { resolve } = initialDeadlines(now, holidays, g.level);
          params.push(resolve);
          await audit(client, g.id, req.user.id, 'reopen', 'status', 'Resolved', 'Reopened');
        }
      }

      await client.query(
        `UPDATE grievances SET ${sets.join(', ')} WHERE id = $1`, params
      );
      await audit(client, g.id, req.user.id, 'status_change', 'status', from, actualTo);
      // The officer's free-text `reason` is internal: it is NOT stored on
      // the grievance, so it must never reach the contractor through a
      // notification. Two bodies: the contractor gets the move + the
      // (contractor-facing) reply only; officers/admins get the reason too.
      // `reply` is the resolution text the contractor already sees in the
      // detail view, so it is safe in both bodies.
      const title = `Grievance ${g.number}: ${from} → ${actualTo}`;
      const staffBody = `${req.user.name} moved ${g.number} from ${from} to ${actualTo}.` +
        (reason ? ` Reason: ${reason}` : '') + (reply ? ` Reply: ${reply}` : '');
      const contractorBody = `${req.user.name} moved ${g.number} from ${from} to ${actualTo}.` +
        (reply ? ` Reply: ${reply}` : '');
      const staffIds = [g.current_officer_id];
      const contractorIds = req.user.role === 'contractor' ? [] : [g.raised_by_id];
      const adminIdsList = await adminIds(client);
      // Audience-suffixed keys keep the request-level Idempotency-Key
      // replay check working (it matches on grievance + target + header).
      if (contractorIds.length) {
        await notify(client, contractorIds, g.id, 'status_change', title, contractorBody, `${idemKey}:contractor`);
      }
      await notify(client, [...staffIds, ...adminIdsList], g.id, 'status_change', title, staffBody, `${idemKey}:staff`);
      const fresh = await loadGrievance(client, g.id);
      return fresh;
    });
    if (!updated) return;
    const now = await getNow(pool);
    const holidays = await loadHolidays(pool);
    res.json({
      ...serialize(updated, req.user, now, holidays),
      ...(replayed ? { duplicate: true } : {}),
    });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ notes
// ------------------------------------------------------------ satisfaction rating (stretch, 1 Dec 2026)
// POST /api/grievances/:id/satisfaction — the contractor who raised the
// grievance rates it once it is Closed: 1–5 stars + an optional comment
// (max 500 chars). One rating only; the rating is the contractor's own
// feedback, so it is visible to all roles in the detail payload.
router.post('/:id/satisfaction', requireAuth, async (req, res, next) => {
  try {
    const { rating, comment } = req.body || {};
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return res.status(400).json({ error: 'rating must be an integer from 1 to 5' });
    }
    if (comment !== undefined && comment !== null && (typeof comment !== 'string' || comment.length > 500)) {
      return res.status(400).json({ error: 'comment must be at most 500 characters' });
    }
    const updated = await withTx(async (client) => {
      const id = await resolveGrievanceId(client, req.params.id);
      if (id === null) { res.status(404).json({ error: 'Grievance not found' }); return null; }
      const { rows } = await client.query('SELECT * FROM grievances WHERE id = $1', [id]);
      const g = rows[0];
      if (!g) { res.status(404).json({ error: 'Grievance not found' }); return null; }
      if (req.user.role !== 'contractor' || g.raised_by_id !== req.user.id) {
        res.status(403).json({ error: 'Only the contractor who raised this grievance can rate it' });
        return null;
      }
      if (g.status !== 'Closed') {
        res.status(400).json({ error: 'Satisfaction can only be rated once a grievance is Closed' });
        return null;
      }
      if (g.satisfaction_rating !== null && g.satisfaction_rating !== undefined) {
        res.status(409).json({ error: 'This grievance has already been rated' });
        return null;
      }
      const now = await getNow(client);
      const { rows: [u] } = await client.query(
        `UPDATE grievances
            SET satisfaction_rating = $2, satisfaction_comment = $3, satisfaction_rated_at = $4
          WHERE id = $1 RETURNING *`,
        [g.id, rating, comment || null, now]
      );
      await audit(client, g.id, req.user.id, 'satisfaction', 'satisfaction_rating', null, String(rating));
      return u;
    });
    if (!updated) return;
    res.json(updated);
  } catch (err) { next(err); }
});

router.post('/:id/notes', requireAuth, async (req, res, next) => {
  try {
    const { body, is_internal } = req.body;
    // M-7: a note body must be a string of at most 10,000 characters.
    if (!isNonEmptyString(body) || !maxLength(body, 10000)) {
      return res.status(400).json({ error: 'Note body must be a non-empty string of at most 10000 characters' });
    }
    if (is_internal && req.user.role === 'contractor') {
      return res.status(403).json({ error: 'Contractors cannot add internal notes' });
    }
    const id = await resolveGrievanceId(pool, req.params.id);
    if (id === null) return res.status(404).json({ error: 'Grievance not found' });
    const { rows } = await pool.query(
      `SELECT * FROM grievances WHERE id = $1`, [id]
    );
    const g = rows[0];
    if (!g) return res.status(404).json({ error: 'Grievance not found' });
    if (req.user.role === 'contractor' && g.company_id !== req.user.company_id) {
      return res.status(403).json({ error: 'Not your grievance' });
    }
    // Officers may only add notes to grievances assigned to them or
    // handled by them at an earlier level (same rule as reads).
    if (!officerCanAccess(g, req.user) && req.user.role !== 'contractor') {
      return res.status(403).json({ error: 'This grievance is not assigned to you' });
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
router.post('/:id/attachments', requireAuth, requireAttachmentAccess, uploadSingle, async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const isInternal = req.body.is_internal === 'true' || req.body.is_internal === true;
    if (isInternal && req.user.role === 'contractor') {
      removeUpload(req.file);
      return res.status(403).json({ error: 'Contractors cannot add internal attachments' });
    }
    // L-7: reject an over-long filename outright (400); sanitizeFilename
    // below still strips control characters from names that pass.
    if (req.file.originalname.length > 255) {
      removeUpload(req.file);
      return res.status(400).json({ error: 'Filename must be at most 255 characters' });
    }
    const filename = sanitizeFilename(req.file.originalname);
    if (!filename) {
      removeUpload(req.file);
      return res.status(400).json({ error: 'Invalid filename' });
    }
    // M-4: verify the bytes match the claimed type (extension + MIME were
    // already checked by the fileFilter before the file reached disk).
    const contentError = validateAttachmentFile(req.file.path, req.file.originalname, req.file.mimetype);
    if (contentError) {
      removeUpload(req.file);
      return res.status(400).json({ error: contentError });
    }
    // M-5: per-grievance quota — at most 10 files and 100 MB total, so
    // one grievance cannot fill the disk.
    const { rows: [quota] } = await pool.query(
      `SELECT COUNT(*)::int AS n, COALESCE(SUM(size_bytes), 0)::int AS total
         FROM attachments WHERE grievance_id = $1`,
      [req.grievance.id]
    );
    if (quota.n >= MAX_ATTACHMENTS_PER_GRIEVANCE) {
      removeUpload(req.file);
      return res.status(400).json({ error: `At most ${MAX_ATTACHMENTS_PER_GRIEVANCE} attachments per grievance` });
    }
    if (quota.total + req.file.size > MAX_ATTACHMENT_BYTES_PER_GRIEVANCE) {
      removeUpload(req.file);
      return res.status(400).json({ error: 'Total attachments per grievance must not exceed 100 MB' });
    }
    const g = req.grievance;
    const { rows: [att] } = await pool.query(
      `INSERT INTO attachments (grievance_id, uploader_id, filename, stored_name, mime_type, size_bytes, is_internal)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [g.id, req.user.id, filename, req.file.filename, req.file.mimetype, req.file.size, isInternal]
    );
    // Fix pass 7: attachment uploads are audit rows now (previously an
    // upload left no trace in the trail). The field names the visibility
    // — 'internal attachment' for internal files — so visibleAudit()
    // below can strip internal-upload entries from the contractor's view
    // entirely, exactly like internal notes.
    await audit(pool, g.id, req.user.id, 'attachment_uploaded',
      isInternal ? 'internal attachment' : 'attachment', null, filename);
    res.status(201).json(att);
  } catch (err) { next(err); }
});

router.get('/attachments/:attId/download', requireAuth, async (req, res, next) => {
  try {
    if (!/^\d+$/.test(req.params.attId)) return res.status(404).json({ error: 'Attachment not found' });
    const { rows } = await pool.query(
      `SELECT a.*, g.company_id, g.current_officer_id, g.level1_officer_id,
              g.level2_officer_id, g.level3_officer_id FROM attachments a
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
    // Officers may only download files from grievances assigned to them
    // or handled by them at an earlier level (same rule as reads).
    if (!officerCanAccess(att, req.user) && req.user.role !== 'contractor') {
      return res.status(403).json({ error: 'Not allowed' });
    }
    const filePath = path.join(UPLOAD_DIR, att.stored_name);
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File missing on disk' });
    // M-2: audit the download (scope 'admin' so it shows in the admin
    // trail, grievance_id so it also shows on the grievance's history).
    // Best-effort — a logging failure must not break the download.
    // The field names the visibility — 'internal attachment' for
    // internal files — so visibleAudit() strips internal-download
    // entries from the contractor's view entirely, exactly like
    // internal uploads. (Fix 5 Dec 2026: the row used to say
    // 'attachment' for every file, so a contractor reading the audit
    // trail learned an internal file's name, who downloaded it and
    // when.)
    try {
      const auditField = att.is_internal ? 'internal attachment' : 'attachment';
      await pool.query(
        `INSERT INTO audit_log (grievance_id, scope, actor_id, action, field, old_value, new_value)
         VALUES ($1, 'admin', $2, 'attachment_downloaded', $3, NULL, $4)`,
        [att.grievance_id, req.user.id, auditField, att.filename]
      );
    } catch (auditErr) { console.error('[api] download audit failed:', auditErr.message); }
    res.download(filePath, att.filename);
  } catch (err) { next(err); }
});

// ------------------------------------------------------------ audit trail
router.get('/:id/audit', requireAuth, async (req, res, next) => {
  try {
    // Scope first, exactly like the detail route: contractors only their
    // own company's grievances (404 otherwise — no existence leak),
    // officers only cases they handle/handled, admin all.
    const id = await resolveGrievanceId(pool, req.params.id);
    if (id === null) return res.status(404).json({ error: 'Grievance not found' });
    const params = [id];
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
      [id]
    );
    // Defect 2: contractors NEVER receive internal-note audit entries.
    res.json(visibleAudit(rows, req.user));
  } catch (err) { next(err); }
});

export default router;
