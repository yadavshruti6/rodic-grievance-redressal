import express from 'express';
import { pool } from '../db.js';
import { getNow } from '../clock.js';
import { requireAuth } from '../auth.js';
import { ageWorkingDays } from '../services/sla.js';
import { istDateKey, loadHolidays } from '../workingDays.js';

const router = express.Router();
router.use(requireAuth);

/**
 * Dashboard aggregates (requirement 9):
 *  - open grievances by level and by category
 *  - ageing buckets in working days: 0–7, 8–15, 16–30, 30+
 *  - breach rate per officer
 *  - average resolution time in working days
 * Contractors see only their company; officers only their cases; admin all.
 *
 * Filters (gap b, closed 1 Dec 2026) — every aggregate above is computed
 * over the FILTERED set:
 *  - `officer_id` — grievances currently assigned to that officer (the
 *    same attribution the breach-rate table uses).
 *  - `from` / `to` — submitted-date range, YYYY-MM-DD, compared in IST
 *    (submitted_at is a timestamp; the date is taken in Asia/Kolkata).
 * The response echoes the applied filters and lists the officers present
 * in the (role- and date-) scoped set, so the UI can offer the dropdown
 * without a second request. Invalid values are 400.
 */
router.get('/', async (req, res, next) => {
  try {
    const officerId = req.query.officer_id ? Number(req.query.officer_id) : null;
    if (req.query.officer_id && !Number.isInteger(officerId)) {
      return res.status(400).json({ error: 'officer_id must be an integer' });
    }
    const from = req.query.from || null;
    const to = req.query.to || null;
    const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s)
      && !Number.isNaN(new Date(`${s}T00:00:00Z`).getTime());
    if ((from && !isDate(from)) || (to && !isDate(to))) {
      return res.status(400).json({ error: 'from and to must be YYYY-MM-DD dates' });
    }
    if (from && to && from > to) {
      return res.status(400).json({ error: 'from must not be after to' });
    }

    const params = [];
    let scope = '';
    if (req.user.role === 'contractor') {
      params.push(req.user.company_id);
      scope = ` AND g.company_id = $${params.length}`;
    } else if (req.user.role !== 'admin') {
      params.push(req.user.id);
      scope = ` AND g.current_officer_id = $${params.length}`;
    }
    // Date range applies to every role's scoped set. Officer filtering
    // is layered on top, so the officers list below is computed from
    // the date-filtered set WITHOUT the officer filter (otherwise the
    // dropdown would collapse to the one selected officer).
    let dateScope = '';
    if (from) { params.push(from); dateScope += ` AND (g.submitted_at AT TIME ZONE 'Asia/Kolkata')::date >= $${params.length}`; }
    if (to) { params.push(to); dateScope += ` AND (g.submitted_at AT TIME ZONE 'Asia/Kolkata')::date <= $${params.length}`; }
    const baseScope = scope + dateScope;
    let fullScope = baseScope;
    if (officerId) { params.push(officerId); fullScope += ` AND g.current_officer_id = $${params.length}`; }
    const now = await getNow(pool);
    const holidays = await loadHolidays(pool);
    const nowKey = istDateKey(now);

    // Officers present in the scoped set (for the filter dropdown).
    // The officer parameter is NOT part of this query's params, so it
    // reuses the first params.length entries (role + date only).
    const officerParams = params.slice(0, params.length - (officerId ? 1 : 0));
    const { rows: officers } = await pool.query(
      `SELECT DISTINCT u.id, u.name FROM grievances g
        JOIN users u ON u.id = g.current_officer_id
       WHERE 1=1 ${baseScope} AND g.current_officer_id IS NOT NULL
       ORDER BY u.name`,
      officerParams
    );

    // L-2: select only the columns the aggregates below actually use
    // (never g.* — descriptions included) and cap the fetch at 5001 rows
    // so the dashboard cannot load an unbounded table into memory. The
    // `truncated` flag in the response says whether the cap was hit.
    const { rows: fetched } = await pool.query(
      `SELECT g.id, g.number, g.subject, g.status, g.level, g.category,
              g.breached, g.sla_start_date, g.total_paused_working_days,
              g.total_paused_working_hours, g.resolved_at, g.submitted_at,
              u.name AS current_officer_name
         FROM grievances g
         LEFT JOIN users u ON u.id = g.current_officer_id
        WHERE 1=1 ${fullScope}
        LIMIT 5001`,
      params
    );
    const truncated = fetched.length > 5000;
    const all = truncated ? fetched.slice(0, 5000) : fetched;

    const open = all.filter((g) => !['Resolved', 'Closed'].includes(g.status));
    const byLevel = { 1: 0, 2: 0, 3: 0 };
    const byCategory = {};
    const buckets = { '0-7': 0, '8-15': 0, '16-30': 0, '30+': 0 };
    for (const g of open) {
      byLevel[g.level] = (byLevel[g.level] || 0) + 1;
      byCategory[g.category] = (byCategory[g.category] || 0) + 1;
      const age = ageWorkingDays(g, now, holidays);
      if (age <= 7) buckets['0-7']++;
      else if (age <= 15) buckets['8-15']++;
      else if (age <= 30) buckets['16-30']++;
      else buckets['30+']++;
    }

    // Breach rate per officer: breached / handled.
    // Defect 6 — what is actually counted (now stated in the response
    // itself, see breach_rate_definition below): "handled" is EVERY
    // grievance currently assigned to the officer — open, resolved and
    // closed, all levels, all time — and "breached" counts grievances
    // with breached=true, attributed ONCE to their CURRENT officer.
    // That is why a single breached grievance can give a small-denominator
    // officer 50% or 100%: e.g. 1 breached of 2 handled = 50%, 1 of 1 =
    // 100%. It is not a second breach. The breached counts across
    // officers always sum to totals.breached (same snapshot, single
    // attribution), and the per-officer breakdown below makes that
    // auditable. A breach that happened at an earlier level stays with
    // the current officer after escalation — the label says so.
    const perOfficer = {};
    for (const g of all) {
      const key = g.current_officer_name || 'Unassigned';
      perOfficer[key] = perOfficer[key] || { handled: 0, breached: 0, handled_open: 0, handled_resolved_closed: 0 };
      perOfficer[key].handled++;
      if (['Resolved', 'Closed'].includes(g.status)) perOfficer[key].handled_resolved_closed++;
      else perOfficer[key].handled_open++;
      if (g.breached) perOfficer[key].breached++;
    }
    const breachRate = Object.entries(perOfficer).map(([officer, v]) => ({
      officer,
      handled: v.handled,
      handled_open: v.handled_open,
      handled_resolved_closed: v.handled_resolved_closed,
      breached: v.breached,
      rate: v.handled ? +(100 * v.breached / v.handled).toFixed(1) : 0,
    }));

    // Average resolution time (working days, pause-adjusted).
    const resolved = all.filter((g) => g.resolved_at);
    let avgResolutionDays = null;
    if (resolved.length) {
      const sum = resolved.reduce((acc, g) => {
        const days = ageWorkingDays(
          { ...g, sla_start_date: g.sla_start_date },
          new Date(g.resolved_at), holidays
        );
        return acc + days;
      }, 0);
      avgResolutionDays = +(sum / resolved.length).toFixed(1);
    }

    res.json({
      as_of: now.toISOString(),
      truncated,
      test_clock_note: 'All figures use the server clock (test clock if enabled).',
      filters: { officer_id: officerId, from, to },
      officers,
      totals: {
        total: all.length,
        open: open.length,
        resolved: all.filter((g) => g.status === 'Resolved').length,
        closed: all.filter((g) => g.status === 'Closed').length,
        breached: all.filter((g) => g.breached).length,
        awaiting_contractor: open.filter((g) => g.status === 'Awaiting contractor').length,
      },
      open_by_level: byLevel,
      open_by_category: byCategory,
      ageing_buckets_working_days: buckets,
      breach_rate_per_officer: breachRate,
      breach_rate_definition: 'Breached ÷ handled, per officer. Handled = every grievance currently assigned to that officer (open, resolved and closed, all levels, all time). Breached counts grievances flagged breached, attributed once to their current officer, so the breached counts across officers sum to totals.breached. A breach that occurred at an earlier level stays with the current officer after escalation.',
      avg_resolution_time_working_days: avgResolutionDays,
      oldest_open: open
        .sort((a, b) => new Date(a.submitted_at) - new Date(b.submitted_at))
        .slice(0, 5)
        .map((g) => ({ id: g.id, number: g.number, subject: g.subject, level: g.level, status: g.status })),
    });
  } catch (err) { next(err); }
});

export default router;
