/**
 * Seed data for the Rodic grievance portal (demo/sample data, clearly
 * labelled as such in the UI). Idempotent: truncates and re-seeds.
 *
 * TIMESTAMPS: every timestamp in the seed is derived from each
 * grievance's own submitted date (working-day offsets from it), never
 * from the wall clock at seed time. Audit entries, notifications,
 * notes and attachments carry the time of the event they describe, so
 * re-seeding on any date produces the same coherent history — e.g.
 * GRV-2026-0007 submitted 29/10/2026 has its "created" audit stamped
 * 29/10/2026, not the date the seed happened to run. (Defect 7 fix:
 * audit_log / notifications used to omit created_at, so PostgreSQL
 * stamped every row with now() at seed time.)
 *
 * Demo logins (password for all: rodic123):
 *  admin@rodic.demo            — Admin (Anita Deshmukh)
 *  rajesh@rodic.demo           — L1 Package Engineer, PKG-1
 *  meera@rodic.demo            — L1 Package Engineer, PKG-2
 *  arjun@rodic.demo            — L1 Package Engineer, PKG-3
 *  vikram@rodic.demo           — L2 Project Director
 *  sunita@rodic.demo           — L2 Project Director
 *  devendra@rodic.demo         — L3 Chief Engineer (Head Office)
 *  rohan@shakti.demo           — Contractor, Shakti Constructions
 *  kavita@narmada.demo         — Contractor, Narmada Infra
 *  imran@vindhya.demo          — Contractor, Vindhya Roadways
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from './auth.js';
import { pool } from './db.js';
import {
  addWorkingDays,
  computeDeadline,
  formatIST,
  istAtHour,
  istDateKey,
  nextDay,
  prevDay,
  isWorkingDay,
  loadHolidays,
} from './workingDays.js';
import { initialDeadlines } from './services/sla.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Fix pass 7: demo passwords are bcrypt-hashed (see src/auth.js).

function subtractWorkingDays(key, n, holidays) {
  let cur = key;
  let counted = 0;
  while (counted < n) {
    cur = prevDay(cur);
    if (isWorkingDay(cur, holidays)) counted++;
  }
  return cur;
}

/**
 * One audit entry in a grievance's history (after the initial "created"
 * entry, which insertGrievance writes at the submitted time).
 * { actor, action, field, old, new, when } — `when` is a Date derived
 * from the grievance's submitted date; actor is null for system events
 * (escalation sweep / breach), matching the live escalation service.
 */
function auditEntry(actor, action, field, oldValue, newValue, when) {
  return { actor, action, field, old: oldValue ?? null, new: newValue ?? null, when };
}
/** Shorthand: a status_change audit entry. */
const statusChange = (actor, from, to, when) =>
  auditEntry(actor, 'status_change', 'status', from, to, when);
/**
 * The two audit rows the live escalation sweep writes for one
 * escalation (level + resolve_deadline), both at the escalation time.
 */
function escalationEntries(fromLevel, toLevel, when, oldDeadline, newDeadline) {
  return [
    auditEntry(null, 'escalate', 'level', String(fromLevel), String(toLevel), when),
    auditEntry(null, 'escalate', 'resolve_deadline',
      oldDeadline.toISOString(), newDeadline.toISOString(), when),
  ];
}

/**
 * One notification in a grievance's history.
 * { users: [...ids], kind, title, body, when } — written to both the
 * in_app and email channels, like the live notify() helper.
 */
function notification(users, kind, title, body, when) {
  return { users, kind, title, body, when };
}

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`TRUNCATE notifications, audit_log, escalations, attachments,
      notes, grievances, routing_rules, holidays, sessions, users, packages,
      companies, settings, leave RESTART IDENTITY CASCADE`);
    await client.query("SELECT setval('grievance_seq', 8)");

    // ---- companies & users
    // Fix pass 3 (1 Dec 2026): the Rodic staff used to have no company at
    // all (company_id NULL), so the demo-user list and the Admin Users tab
    // fell back to the bare word "Rodic" while contractors showed their
    // full company names. "Rodic Consultants" is the organisation name
    // the assignment itself uses (README title, portal header) — it is
    // now a real company row, like the three contractor companies.
    const companyIds = {};
    for (const name of ['Rodic Consultants', 'Shakti Constructions Pvt Ltd', 'Narmada Infra Ltd', 'Vindhya Roadways LLP']) {
      const { rows: [r] } = await client.query(
        'INSERT INTO companies (name) VALUES ($1) RETURNING id', [name]);
      companyIds[name] = r.id;
    }
    const users = {};
    const mkUser = async (name, email, role, company = null) => {
      const { rows: [r] } = await client.query(
        `INSERT INTO users (name, email, password_hash, role, company_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [name, email, await hashPassword('rodic123'), role, company ? companyIds[company] : null]);
      users[email] = r.id;
      return r.id;
    };
    await mkUser('Anita Deshmukh', 'admin@rodic.demo', 'admin', 'Rodic Consultants');
    await mkUser('Rajesh Kumar', 'rajesh@rodic.demo', 'officer_l1', 'Rodic Consultants');
    await mkUser('Meera Nair', 'meera@rodic.demo', 'officer_l1', 'Rodic Consultants');
    await mkUser('Arjun Singh', 'arjun@rodic.demo', 'officer_l1', 'Rodic Consultants');
    await mkUser('Vikram Malhotra', 'vikram@rodic.demo', 'officer_l2', 'Rodic Consultants');
    await mkUser('Sunita Rao', 'sunita@rodic.demo', 'officer_l2', 'Rodic Consultants');
    await mkUser('Devendra Prasad', 'devendra@rodic.demo', 'officer_l3', 'Rodic Consultants');
    await mkUser('Rohan Shakti', 'rohan@shakti.demo', 'contractor', 'Shakti Constructions Pvt Ltd');
    await mkUser('Kavita Narmada', 'kavita@narmada.demo', 'contractor', 'Narmada Infra Ltd');
    await mkUser('Imran Vindhya', 'imran@vindhya.demo', 'contractor', 'Vindhya Roadways LLP');

    // Variant D sample (inactive by default — only applies when D is on):
    // Rajesh Kumar (L1) on leave 2026-12-14 -> 2026-12-18, alternate Meera Nair (L1).
    await client.query(
      `INSERT INTO leave (officer_id, alternate_id, from_date, to_date, created_by)
       VALUES ($1, $2, '2026-12-14', '2026-12-18', $3)`,
      [users['rajesh@rodic.demo'], users['meera@rodic.demo'], users['admin@rodic.demo']]
    );

    // ---- packages
    const pkgIds = {};
    for (const [code, name] of [
      ['PKG-1', 'NH-44 Section A'], ['PKG-2', 'NH-52 Section B'], ['PKG-3', 'SH-19 Section C'],
    ]) {
      const { rows: [r] } = await client.query(
        'INSERT INTO packages (code, name) VALUES ($1, $2) RETURNING id', [code, name]);
      pkgIds[code] = r.id;
    }

    // ---- holidays (IST dates). 2026-12-07 is a Monday — used by the
    // panel test scenario in the README (raise Fri 17:00, Monday holiday).
    for (const [day, label] of [
      ['2026-12-07', 'State holiday (sample)'],
      ['2026-12-25', 'Christmas Day'],
      ['2027-01-01', "New Year's Day"],
      ['2027-01-26', 'Republic Day'],
      ['2027-03-29', 'Holi'],
      ['2027-05-01', 'Labour Day'],
      ['2027-08-15', 'Independence Day'],
      ['2027-10-02', 'Gandhi Jayanti'],
    ]) {
      await client.query('INSERT INTO holidays (day, label) VALUES ($1, $2)', [day, label]);
    }
    const holidays = await loadHolidays(client);

    // ---- routing rules: every category x package
    // NOTE (5 Dec 2026): effective_from is set explicitly to 1 Nov 2026,
    // NOT the now() default. The seed represents the STANDING routing
    // table, not a rule change made at seed time — and the create handler
    // only honours rules with effective_from <= <test clock>. With the
    // now() default, any fresh seed after Fri 4 Dec 17:00 IST made the
    // panel scenario's first step fail: the panel sets the test clock
    // back to that Friday, the seeded rules were not yet effective at
    // that time, and every create failed with 400 "No routing rule".
    // (The test helper seedMinimal already carried this fix since 4 Dec,
    // when the same defect broke 28 api tests; the production seed never
    // got it. tests/seed.test.js pins this behaviour on the real seed.)
    // Rules the admin adds later still default to now(), so "routing
    // changes apply only to new grievances" is unaffected.
    const categories = ['payment_delay', 'rfi_inspection_delay', 'drawing_approval_delay',
      'land_site_hindrance', 'utility_shifting', 'extension_of_time', 'other'];
    const l1ByPkg = { 'PKG-1': users['rajesh@rodic.demo'], 'PKG-2': users['meera@rodic.demo'], 'PKG-3': users['arjun@rodic.demo'] };
    for (const code of ['PKG-1', 'PKG-2', 'PKG-3']) {
      for (const cat of categories) {
        await client.query(
          `INSERT INTO routing_rules (category, package_id, level1_officer_id, level2_officer_id, level3_officer_id, effective_from, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [cat, pkgIds[code], l1ByPkg[code], users['vikram@rodic.demo'], users['devendra@rodic.demo'], '2026-11-01T00:00:00Z', users['admin@rodic.demo']]
        );
      }
    }

    const now = new Date();
    const todayKey = istDateKey(now);
    const at = (key, hour = 10) => istAtHour(key, hour);

    /**
     * Insert one grievance plus its full history. `g.history` is the
     * chronological audit trail after creation (status changes,
     * escalations, notes, breach, reopen); `g.notifications` is the
     * matching notification outbox. Every timestamp comes from the
     * grievance's submitted date — nothing here uses the seed-run time.
     * The row's created_at is the submitted time and updated_at is the
     * time of its latest history event.
     */
    const insertGrievance = async (g) => {
      const history = g.history || [];
      const lastAt = history.length ? history[history.length - 1].when : g.submitted_at;
      const { rows: [row] } = await client.query(
        `INSERT INTO grievances
           (number, company_id, raised_by_id, package_id, category, subject, description,
            amount_involved, related_reference, status, level, breached,
            level1_officer_id, level2_officer_id, level3_officer_id, current_officer_id,
            submitted_at, sla_start_date, ack_deadline, acknowledged_at,
            resolve_deadline, original_resolve_deadline, resolved_at, resolved_reply,
            closed_at, auto_closed, reopened_count, paused_at, pause_start_date,
            total_paused_working_days, linked_grievance_id, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33)
         RETURNING *`,
        [g.number, g.company_id, g.raised_by_id, g.package_id, g.category, g.subject,
         g.description, g.amount_involved || null, g.related_reference || null,
         g.status, g.level, g.breached || false,
         g.level1_officer_id, g.level2_officer_id, g.level3_officer_id, g.current_officer_id,
         g.submitted_at, g.sla_start_date, g.ack_deadline, g.acknowledged_at || null,
         g.resolve_deadline, g.original_resolve_deadline, g.resolved_at || null,
         g.resolved_reply || null, g.closed_at || null, g.auto_closed || false,
         g.reopened_count || 0, g.paused_at || null, g.pause_start_date || null,
         g.total_paused_working_days || 0, g.linked_grievance_id || null,
         g.submitted_at, lastAt]
      );
      // "created" audit, stamped at the submitted time — not seed time.
      await client.query(
        `INSERT INTO audit_log (grievance_id, actor_id, action, field, old_value, new_value, created_at)
         VALUES ($1, $2, 'create', 'status', NULL, 'Submitted', $3)`,
        [row.id, g.raised_by_id, g.submitted_at]
      );
      for (const e of history) {
        await client.query(
          `INSERT INTO audit_log (grievance_id, actor_id, action, field, old_value, new_value, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [row.id, e.actor, e.action, e.field, e.old, e.new, e.when]
        );
      }
      for (const n of (g.notifications || [])) {
        // Defect 3: the live notify() helper notifies admins of every
        // create / status change / escalation / breach, so seeded
        // notifications mirror it — the admin is a recipient of every
        // seeded event (otherwise a fresh seed leaves the admin's
        // Notifications page at All 0 / Unread 0 despite breached and
        // escalated grievances).
        const recipients = [...new Set([...n.users, users['admin@rodic.demo']].filter(Boolean))];
        for (const userId of recipients) {
          for (const channel of ['in_app', 'email']) {
            await client.query(
              `INSERT INTO notifications (user_id, grievance_id, kind, channel, title, body, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [userId, row.id, n.kind, channel, n.title, n.body, n.when]
            );
          }
        }
      }
      return row;
    };

    const officerFor = (code) => ({
      l1: l1ByPkg[code], l2: users['vikram@rodic.demo'], l3: users['devendra@rodic.demo'],
    });
    const base = (over) => ({
      level: 1, breached: false, status: 'Submitted',
      level1_officer_id: over.l1, level2_officer_id: over.l2, level3_officer_id: over.l3,
      current_officer_id: over.l1,
      ...over,
    });

    // G1 — Submitted today (payment delay, Shakti, PKG-1)
    let d = initialDeadlines(at(todayKey), holidays);
    const g1 = await insertGrievance(base({
      number: 'GRV-2026-0001', company_id: companyIds['Shakti Constructions Pvt Ltd'],
      raised_by_id: users['rohan@shakti.demo'], package_id: pkgIds['PKG-1'],
      category: 'payment_delay', subject: 'Running bill RB-114 unpaid for 60 days',
      description: 'Running account bill RB-114 for Rs 42,00,000 submitted 60 days ago has not been paid. Request release of payment with interest as per contract clause 14.6.',
      amount_involved: 4200000, related_reference: 'RB-114',
      submitted_at: at(todayKey), sla_start_date: d.slaStart,
      ack_deadline: d.ack, resolve_deadline: d.resolve, original_resolve_deadline: d.resolve,
      ...officerFor('PKG-1'),
      history: [],
      notifications: [
        notification([users['rajesh@rodic.demo']], 'created',
          'New grievance GRV-2026-0001',
          'Running bill RB-114 unpaid for 60 days — acknowledge within 2 working days.',
          at(todayKey)),
      ],
    }));

    // G2 — Under review (drawing approval delay, Narmada, PKG-2).
    // Submitted 3 working days ago; acknowledged + moved under review
    // the same day (the "Acknowledged by 27/11/2026" the UI shows).
    const sub2 = subtractWorkingDays(todayKey, 3, holidays);
    d = initialDeadlines(at(sub2), holidays);
    const g2 = await insertGrievance(base({
      number: 'GRV-2026-0002', company_id: companyIds['Narmada Infra Ltd'],
      raised_by_id: users['kavita@narmada.demo'], package_id: pkgIds['PKG-2'],
      category: 'drawing_approval_delay', subject: 'GAD drawing for culvert at 8+200 pending approval',
      description: 'General arrangement drawing for the culvert at chainage 8+200 was submitted 12 days ago and is still pending approval. Work on the approach road is held up.',
      related_reference: 'DRG-88',
      status: 'Under review',
      submitted_at: at(sub2), sla_start_date: d.slaStart,
      ack_deadline: d.ack, acknowledged_at: at(sub2, 12),
      resolve_deadline: d.resolve, original_resolve_deadline: d.resolve,
      ...officerFor('PKG-2'),
      history: [
        statusChange(users['meera@rodic.demo'], 'Submitted', 'Acknowledged', at(sub2, 12)),
        statusChange(users['meera@rodic.demo'], 'Acknowledged', 'Under review', at(sub2, 14)),
        auditEntry(users['meera@rodic.demo'], 'note_added', 'note', null, null, at(sub2, 15)),
      ],
      notifications: [
        notification([users['meera@rodic.demo']], 'created',
          'New grievance GRV-2026-0002',
          'GAD drawing for culvert at 8+200 pending approval — acknowledge within 2 working days.',
          at(sub2)),
        notification([users['kavita@narmada.demo'], users['meera@rodic.demo']], 'status_change',
          'Grievance GRV-2026-0002: Submitted → Acknowledged',
          'Meera Nair moved GRV-2026-0002 from Submitted to Acknowledged.',
          at(sub2, 12)),
      ],
    }));

    // G3 — Awaiting contractor, clock paused 2 working days ago
    const sub3 = subtractWorkingDays(todayKey, 5, holidays);
    const pauseStart = subtractWorkingDays(todayKey, 2, holidays);
    d = initialDeadlines(at(sub3), holidays);
    const g3 = await insertGrievance(base({
      number: 'GRV-2026-0003', company_id: companyIds['Vindhya Roadways LLP'],
      raised_by_id: users['imran@vindhya.demo'], package_id: pkgIds['PKG-3'],
      category: 'land_site_hindrance', subject: 'Land at 14+600 to 15+100 not handed over',
      description: 'A 500 m stretch at chainage 14+600 to 15+100 has not been handed over. Request the client to expedite land acquisition so embankment work can start.',
      status: 'Awaiting contractor',
      submitted_at: at(sub3), sla_start_date: d.slaStart,
      ack_deadline: d.ack, acknowledged_at: at(sub3, 12),
      resolve_deadline: d.resolve, original_resolve_deadline: d.resolve,
      paused_at: at(pauseStart, 15), pause_start_date: pauseStart,
      ...officerFor('PKG-3'),
      history: [
        statusChange(users['arjun@rodic.demo'], 'Submitted', 'Acknowledged', at(sub3, 12)),
        statusChange(users['arjun@rodic.demo'], 'Acknowledged', 'Under review', at(sub3, 14)),
        statusChange(users['arjun@rodic.demo'], 'Under review', 'Awaiting contractor', at(pauseStart, 15)),
        auditEntry(users['arjun@rodic.demo'], 'note_added', 'internal note', null, null, at(pauseStart, 15)),
      ],
      notifications: [
        notification([users['arjun@rodic.demo']], 'created',
          'New grievance GRV-2026-0003',
          'Land at 14+600 to 15+100 not handed over — acknowledge within 2 working days.',
          at(sub3)),
        notification([users['imran@vindhya.demo'], users['arjun@rodic.demo']], 'status_change',
          'Grievance GRV-2026-0003: Submitted → Acknowledged',
          'Arjun Singh moved GRV-2026-0003 from Submitted to Acknowledged.',
          at(sub3, 12)),
        notification([users['imran@vindhya.demo'], users['arjun@rodic.demo']], 'status_change',
          'Grievance GRV-2026-0003: Under review → Awaiting contractor',
          'Arjun Singh moved GRV-2026-0003 from Under review to Awaiting contractor. Reason: measurement book extract requested.',
          at(pauseStart, 15)),
      ],
    }));

    // G4 — Escalated to Level 2 (RFI delay, Shakti, PKG-1).
    // Submitted 10 working days ago; the L1 resolve deadline passed and
    // the sweep escalated it 2 working days ago at 18:00 (the
    // escalations row already carried that time — the audit trail and
    // notification now match it).
    const sub4 = subtractWorkingDays(todayKey, 10, holidays);
    const esc4Key = subtractWorkingDays(todayKey, 2, holidays);
    const esc4At = at(esc4Key, 18);
    d = initialDeadlines(at(sub4), holidays);
    // (5 Dec 2026 fix: the L2 deadline is 5 working days from the
    // escalation moment esc4Key, not from today — the old code used
    // todayKey, making the seeded deadline 2 working days more
    // generous than the live sweep would set. G7 already did this
    // correctly.)
    const res4 = computeDeadline(esc4Key, 5, holidays);
    const g4 = await insertGrievance(base({
      number: 'GRV-2026-0004', company_id: companyIds['Shakti Constructions Pvt Ltd'],
      raised_by_id: users['rohan@shakti.demo'], package_id: pkgIds['PKG-1'],
      category: 'rfi_inspection_delay', subject: 'RFI PKG-1/GSB/0042 not inspected for 6 days',
      description: 'RFI for GSB layer at chainage 10+000 to 10+500 was submitted 6 days ago and has not been inspected. The next layer cannot start.',
      related_reference: 'PKG-1/GSB/0042',
      status: 'Under review', level: 2, current_officer_id: users['vikram@rodic.demo'],
      submitted_at: at(sub4), sla_start_date: d.slaStart,
      ack_deadline: null, acknowledged_at: at(sub4, 11),
      resolve_deadline: res4,
      original_resolve_deadline: d.resolve,
      ...officerFor('PKG-1'),
      history: [
        statusChange(users['rajesh@rodic.demo'], 'Submitted', 'Acknowledged', at(sub4, 11)),
        statusChange(users['rajesh@rodic.demo'], 'Acknowledged', 'Under review', at(sub4, 14)),
        ...escalationEntries(1, 2, esc4At, d.resolve, res4),
      ],
      notifications: [
        notification([users['rajesh@rodic.demo']], 'created',
          'New grievance GRV-2026-0004',
          'RFI PKG-1/GSB/0042 not inspected for 6 days — acknowledge within 2 working days.',
          at(sub4)),
        notification([users['rohan@shakti.demo'], users['vikram@rodic.demo'], users['rajesh@rodic.demo']], 'escalated',
          'Grievance GRV-2026-0004 escalated to Level 2',
          `The deadline passed without action, so the grievance moved from Level 1 to Level 2. New deadline: ${formatIST(res4)} IST.`,
          esc4At),
      ],
    }));
    await client.query(
      `INSERT INTO escalations (grievance_id, from_level, to_level, reason, created_at)
       VALUES ($1, 1, 2, 'Deadline passed without action', $2)`,
      [g4.id, esc4At]
    );

    // G5 — Resolved 2 working days ago (utility shifting, Narmada, PKG-2)
    const sub5 = subtractWorkingDays(todayKey, 8, holidays);
    const res5 = subtractWorkingDays(todayKey, 2, holidays);
    d = initialDeadlines(at(sub5), holidays);
    const g5 = await insertGrievance(base({
      number: 'GRV-2026-0005', company_id: companyIds['Narmada Infra Ltd'],
      raised_by_id: users['kavita@narmada.demo'], package_id: pkgIds['PKG-2'],
      category: 'utility_shifting', subject: 'HT line shifting at 5+400 delayed',
      description: 'Shifting of the 11 kV line at chainage 5+400 is pending with the utility. Request the client to follow up so DBM work can proceed.',
      status: 'Resolved',
      submitted_at: at(sub5), sla_start_date: d.slaStart,
      ack_deadline: d.ack, acknowledged_at: at(sub5, 12),
      resolve_deadline: d.resolve, original_resolve_deadline: d.resolve,
      resolved_at: at(res5, 16), resolved_reply: 'Utility contacted; shifting scheduled within 7 days. Work front will be released by 10 Dec 2026.',
      ...officerFor('PKG-2'),
      history: [
        statusChange(users['meera@rodic.demo'], 'Submitted', 'Acknowledged', at(sub5, 12)),
        statusChange(users['meera@rodic.demo'], 'Acknowledged', 'Under review', at(sub5, 14)),
        statusChange(users['meera@rodic.demo'], 'Under review', 'Resolved', at(res5, 16)),
        auditEntry(users['meera@rodic.demo'], 'note_added', 'note', null, null, at(res5, 16)),
      ],
      notifications: [
        notification([users['meera@rodic.demo']], 'created',
          'New grievance GRV-2026-0005',
          'HT line shifting at 5+400 delayed — acknowledge within 2 working days.',
          at(sub5)),
        notification([users['kavita@narmada.demo'], users['meera@rodic.demo']], 'status_change',
          'Grievance GRV-2026-0005: Under review → Resolved',
          'Meera Nair moved GRV-2026-0005 from Under review to Resolved. Reply: Utility contacted; shifting scheduled within 7 days. Work front will be released by 10 Dec 2026.',
          at(res5, 16)),
      ],
    }));

    // G6 — Closed (extension of time, Vindhya, PKG-3).
    // Submitted 20 working days ago, resolved 12 ago, contractor
    // accepted and closed it 11 working days ago.
    const sub6 = subtractWorkingDays(todayKey, 20, holidays);
    const res6 = subtractWorkingDays(todayKey, 12, holidays);
    const closed6At = at(subtractWorkingDays(todayKey, 11, holidays), 10);
    d = initialDeadlines(at(sub6), holidays);
    await insertGrievance(base({
      number: 'GRV-2026-0006', company_id: companyIds['Vindhya Roadways LLP'],
      raised_by_id: users['imran@vindhya.demo'], package_id: pkgIds['PKG-3'],
      category: 'extension_of_time', subject: 'EOT request for monsoon disruption in July',
      description: 'Request extension of time of 21 days for monsoon disruption in July 2026, with hindrance register entries attached.',
      status: 'Closed',
      submitted_at: at(sub6), sla_start_date: d.slaStart,
      ack_deadline: d.ack, acknowledged_at: at(sub6, 12),
      resolve_deadline: d.resolve, original_resolve_deadline: d.resolve,
      resolved_at: at(res6, 16), resolved_reply: 'EOT of 14 days granted.',
      closed_at: closed6At,
      ...officerFor('PKG-3'),
      history: [
        statusChange(users['arjun@rodic.demo'], 'Submitted', 'Acknowledged', at(sub6, 12)),
        statusChange(users['arjun@rodic.demo'], 'Acknowledged', 'Under review', at(sub6, 14)),
        statusChange(users['arjun@rodic.demo'], 'Under review', 'Resolved', at(res6, 16)),
        statusChange(users['imran@vindhya.demo'], 'Resolved', 'Closed', closed6At),
      ],
      notifications: [
        notification([users['arjun@rodic.demo']], 'created',
          'New grievance GRV-2026-0006',
          'EOT request for monsoon disruption in July — acknowledge within 2 working days.',
          at(sub6)),
        notification([users['imran@vindhya.demo'], users['arjun@rodic.demo']], 'status_change',
          'Grievance GRV-2026-0006: Under review → Resolved',
          'Arjun Singh moved GRV-2026-0006 from Under review to Resolved. Reply: EOT of 14 days granted.',
          at(res6, 16)),
        notification([users['arjun@rodic.demo'], users['imran@vindhya.demo']], 'status_change',
          'Grievance GRV-2026-0006: Resolved → Closed',
          'Imran Vindhya moved GRV-2026-0006 from Resolved to Closed.',
          closed6At),
      ],
    }));

    // G7 — Breached at Level 3 (payment delay, Shakti, PKG-1).
    // Submitted 25 working days ago; escalated L1→L2 13 working days
    // ago and L2→L3 7 working days ago, both at 18:00; the L3 deadline
    // passed 2 working days ago and the sweep marked it breached the
    // next working morning at 09:00.
    //
    // ONE AUTHORITATIVE DEADLINE (defect 1, fixed 1 Dec 2026): the L3
    // deadline the audit trail + notifications quote MUST equal the
    // grievance row's resolve_deadline. It is derived, not picked twice:
    //   esc7bDl = 5 working days after the L2→L3 escalation, and the row
    //   stores exactly esc7bDl. Previously the escalation dates were 8
    //   and 3 working days back, which made the audit claim 3/12 while
    //   the row said 27/11 — the detail page contradicted its own audit
    //   trail. The dates below are chosen so the chain is coherent:
    //   L1 deadline 7/11 → L1→L2 on 13/11 (L2 deadline 20/11) → L2→L3
    //   on 21/11 (L3 deadline 27/11) → breached 30/11 09:00.
    const sub7 = subtractWorkingDays(todayKey, 25, holidays);
    const esc7aKey = subtractWorkingDays(todayKey, 13, holidays);
    const esc7bKey = subtractWorkingDays(todayKey, 7, holidays);
    const esc7aAt = at(esc7aKey, 18);
    const esc7bAt = at(esc7bKey, 18);
    const esc7aDl = computeDeadline(esc7aKey, 5, holidays);
    const esc7bDl = computeDeadline(esc7bKey, 5, holidays);
    const breach7At = at(addWorkingDays(subtractWorkingDays(todayKey, 2, holidays), 1, holidays), 9);
    d = initialDeadlines(at(sub7), holidays);
    const g7 = await insertGrievance(base({
      number: 'GRV-2026-0007', company_id: companyIds['Shakti Constructions Pvt Ltd'],
      raised_by_id: users['rohan@shakti.demo'], package_id: pkgIds['PKG-1'],
      category: 'payment_delay', subject: 'Final bill FB-09 unpaid for 90 days',
      description: 'Final bill FB-09 for Rs 1,10,00,000 is unpaid for 90 days despite repeated reminders.',
      amount_involved: 11000000, related_reference: 'FB-09',
      status: 'Under review', level: 3, breached: true,
      current_officer_id: users['devendra@rodic.demo'],
      submitted_at: at(sub7), sla_start_date: d.slaStart,
      ack_deadline: null, acknowledged_at: at(sub7, 11),
      // Single source of truth: the row's current deadline IS the L3
      // deadline from the escalation chain (esc7bDl), not a separately
      // computed date — that is what defect 1 was about.
      resolve_deadline: esc7bDl,
      original_resolve_deadline: d.resolve,
      ...officerFor('PKG-1'),
      history: [
        statusChange(users['rajesh@rodic.demo'], 'Submitted', 'Acknowledged', at(sub7, 11)),
        statusChange(users['rajesh@rodic.demo'], 'Acknowledged', 'Under review', at(sub7, 14)),
        ...escalationEntries(1, 2, esc7aAt, d.resolve, esc7aDl),
        ...escalationEntries(2, 3, esc7bAt, esc7aDl, esc7bDl),
        auditEntry(null, 'breach', 'breached', 'false', 'true', breach7At),
      ],
      notifications: [
        notification([users['rajesh@rodic.demo']], 'created',
          'New grievance GRV-2026-0007',
          'Final bill FB-09 unpaid for 90 days — acknowledge within 2 working days.',
          at(sub7)),
        notification([users['rohan@shakti.demo'], users['vikram@rodic.demo'], users['rajesh@rodic.demo']], 'escalated',
          'Grievance GRV-2026-0007 escalated to Level 2',
          `The deadline passed without action, so the grievance moved from Level 1 to Level 2. New deadline: ${formatIST(esc7aDl)} IST.`,
          esc7aAt),
        notification([users['rohan@shakti.demo'], users['devendra@rodic.demo'], users['vikram@rodic.demo']], 'escalated',
          'Grievance GRV-2026-0007 escalated to Level 3',
          `The deadline passed without action, so the grievance moved from Level 2 to Level 3. New deadline: ${formatIST(esc7bDl)} IST.`,
          esc7bAt),
        notification([users['rohan@shakti.demo'], users['devendra@rodic.demo']], 'breached',
          'Grievance GRV-2026-0007 breached',
          'The Level 3 deadline passed without resolution. The grievance is marked Breached.',
          breach7At),
      ],
    }));
    // The escalations claim rows mirror the audit trail — including the
    // level-3 claim for the breach. Without it, the live sweep sees a
    // breached grievance with no claim row and records the breach a
    // second time (defect 5: GRV-2026-0007 was breached twice in
    // production — once by the seed, once by the first sweep after the
    // 1 Dec re-seed). The sweep's conditional UPDATE is the runtime
    // guard; this row is the seed-side half of the same rule.
    await client.query(
      `INSERT INTO escalations (grievance_id, from_level, to_level, reason, created_at)
       VALUES ($1, 1, 2, 'Deadline passed without action', $2),
              ($1, 2, 3, 'Deadline passed without action', $3),
              ($1, 3, NULL, 'Deadline passed at final level', $4)`,
      [g7.id, esc7aAt, esc7bAt, breach7At]
    );

    // G8 — Reopened (drawing approval, Shakti, PKG-1).
    // Submitted 9 working days ago; resolved 3 working days ago, then
    // the contractor disputed it and reopened it 2 working days ago —
    // the live route writes both a 'reopen' audit row and the
    // status_change row, and both are seeded here.
    //
    // The reopened deadline follows the LIVE reopen rule (defect 1,
    // same root cause as G7): a fresh 7-working-day resolve window from
    // the REOPEN date — not 7 working days from the seed day. Previously
    // the seed used computeDeadline(todayKey, 7), which put the deadline
    // 2 working days later than the live route would have.
    const sub8 = subtractWorkingDays(todayKey, 9, holidays);
    const res8At = at(subtractWorkingDays(todayKey, 3, holidays), 16);
    const reopen8At = at(subtractWorkingDays(todayKey, 2, holidays), 11);
    const reopen8Key = subtractWorkingDays(todayKey, 2, holidays);
    d = initialDeadlines(at(sub8), holidays);
    await insertGrievance(base({
      number: 'GRV-2026-0008', company_id: companyIds['Shakti Constructions Pvt Ltd'],
      raised_by_id: users['rohan@shakti.demo'], package_id: pkgIds['PKG-1'],
      category: 'drawing_approval_delay', subject: 'Drainage drawing approval disputed',
      description: 'The drainage drawing was approved with conditions the contractor disputes. Reopening with revised hydraulic calculations.',
      status: 'Under review', reopened_count: 1,
      submitted_at: at(sub8), sla_start_date: d.slaStart,
      ack_deadline: d.ack, acknowledged_at: at(sub8, 12),
      resolve_deadline: computeDeadline(reopen8Key, 7, holidays),
      original_resolve_deadline: d.resolve,
      ...officerFor('PKG-1'),
      history: [
        statusChange(users['rajesh@rodic.demo'], 'Submitted', 'Acknowledged', at(sub8, 12)),
        statusChange(users['rajesh@rodic.demo'], 'Acknowledged', 'Under review', at(sub8, 14)),
        statusChange(users['rajesh@rodic.demo'], 'Under review', 'Resolved', res8At),
        auditEntry(users['rohan@shakti.demo'], 'reopen', 'status', 'Resolved', 'Under review', reopen8At),
        statusChange(users['rohan@shakti.demo'], 'Resolved', 'Under review', reopen8At),
      ],
      notifications: [
        notification([users['rajesh@rodic.demo']], 'created',
          'New grievance GRV-2026-0008',
          'Drainage drawing approval disputed — acknowledge within 2 working days.',
          at(sub8)),
        notification([users['rohan@shakti.demo'], users['rajesh@rodic.demo']], 'status_change',
          'Grievance GRV-2026-0008: Under review → Resolved',
          'Rajesh Kumar moved GRV-2026-0008 from Under review to Resolved.',
          res8At),
        notification([users['rajesh@rodic.demo'], users['rohan@shakti.demo']], 'status_change',
          'Grievance GRV-2026-0008: Resolved → Under review',
          'Rohan Shakti moved GRV-2026-0008 from Resolved to Under review.',
          reopen8At),
      ],
    }));

    // ---- notes (one internal — must never reach a contractor).
    // Stamped at the time each note was written, not at seed time.
    await client.query(
      `INSERT INTO notes (grievance_id, author_id, body, is_internal, created_at) VALUES
       ($1, $2, 'Asked the contractor for the measurement book extract. Waiting for their reply.', false, $7),
       ($3, $4, 'INTERNAL: check with accounts whether RB-114 was actually certified before replying. Do NOT share this with the contractor.', true, $8),
       ($5, $6, 'Utility has confirmed the shutdown window. Reply sent to contractor.', false, $9)`,
      [g2.id, users['meera@rodic.demo'],
       g3.id, users['arjun@rodic.demo'],
       g5.id, users['meera@rodic.demo'],
       at(sub2, 15), at(pauseStart, 15), at(res5, 16)]
    );

    // ---- sample attachment (public) + one internal attachment row.
    // Stamped at upload time (G1 submission / G3 pause), not seed time.
    const upDir = path.join(__dirname, '..', 'uploads');
    fs.mkdirSync(upDir, { recursive: true });
    fs.writeFileSync(path.join(upDir, 'sample-bill-rb114.txt'),
      'SAMPLE FILE — running bill RB-114 extract (demo data).\n');
    fs.writeFileSync(path.join(upDir, 'sample-internal-note.txt'),
      'SAMPLE FILE — internal accounts note (demo data, internal only).\n');
    await client.query(
      `INSERT INTO attachments (grievance_id, uploader_id, filename, stored_name, mime_type, size_bytes, is_internal, created_at) VALUES
       ($1, $2, 'bill-RB-114-extract.txt', 'sample-bill-rb114.txt', 'text/plain', 58, false, $5),
       ($3, $4, 'accounts-note.txt', 'sample-internal-note.txt', 'text/plain', 63, true, $6)`,
      [g1.id, users['rohan@shakti.demo'], g3.id, users['arjun@rodic.demo'],
       at(todayKey), at(pauseStart, 15)]
    );

    // ---- notifications are seeded per grievance above (insertGrievance),
    // at the time of each event — created, status change, escalation,
    // breach — in both the in_app and email channels, like the live
    // notify() helper. Nothing in this seed uses the seed-run time.

    await client.query('COMMIT');
    console.log('[seed] seeded: 4 companies, 10 users, 3 packages, 8 holidays, 21 routing rules, 8 grievances');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

main()
  .then(() => pool.end())
  .catch((err) => { console.error('[seed] failed:', err.message); process.exit(1); });
