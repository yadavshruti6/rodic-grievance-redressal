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
 */
router.get('/', async (req, res, next) => {
  try {
    const params = [];
    let scope = '';
    if (req.user.role === 'contractor') {
      params.push(req.user.company_id);
      scope = ` AND g.company_id = $${params.length}`;
    } else if (req.user.role !== 'admin') {
      params.push(req.user.id);
      scope = ` AND g.current_officer_id = $${params.length}`;
    }
    const now = await getNow(pool);
    const holidays = await loadHolidays(pool);
    const nowKey = istDateKey(now);

    const { rows: all } = await pool.query(
      `SELECT g.*, u.name AS current_officer_name
         FROM grievances g
         LEFT JOIN users u ON u.id = g.current_officer_id
        WHERE 1=1 ${scope}`,
      params
    );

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
      test_clock_note: 'All figures use the server clock (test clock if enabled).',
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
