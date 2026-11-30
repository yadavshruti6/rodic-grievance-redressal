/**
 * Seed data for the Rodic grievance portal (demo/sample data, clearly
 * labelled as such in the UI). Idempotent: truncates and re-seeds.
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
import { createHash } from 'node:crypto';
import { pool } from './db.js';
import {
  addWorkingDays,
  computeDeadline,
  istAtHour,
  istDateKey,
  nextDay,
  prevDay,
  isWorkingDay,
  loadHolidays,
} from './workingDays.js';
import { initialDeadlines } from './services/sla.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const hash = (p) => createHash('sha256').update(p).digest('hex');

function subtractWorkingDays(key, n, holidays) {
  let cur = key;
  let counted = 0;
  while (counted < n) {
    cur = prevDay(cur);
    if (isWorkingDay(cur, holidays)) counted++;
  }
  return cur;
}

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`TRUNCATE notifications, audit_log, escalations, attachments,
      notes, grievances, routing_rules, holidays, sessions, users, packages,
      companies, settings RESTART IDENTITY CASCADE`);
    await client.query("SELECT setval('grievance_seq', 8)");

    // ---- companies & users
    const companyIds = {};
    for (const name of ['Shakti Constructions Pvt Ltd', 'Narmada Infra Ltd', 'Vindhya Roadways LLP']) {
      const { rows: [r] } = await client.query(
        'INSERT INTO companies (name) VALUES ($1) RETURNING id', [name]);
      companyIds[name] = r.id;
    }
    const users = {};
    const mkUser = async (name, email, role, company = null) => {
      const { rows: [r] } = await client.query(
        `INSERT INTO users (name, email, password_hash, role, company_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [name, email, hash('rodic123'), role, company ? companyIds[company] : null]);
      users[email] = r.id;
      return r.id;
    };
    await mkUser('Anita Deshmukh', 'admin@rodic.demo', 'admin');
    await mkUser('Rajesh Kumar', 'rajesh@rodic.demo', 'officer_l1');
    await mkUser('Meera Nair', 'meera@rodic.demo', 'officer_l1');
    await mkUser('Arjun Singh', 'arjun@rodic.demo', 'officer_l1');
    await mkUser('Vikram Malhotra', 'vikram@rodic.demo', 'officer_l2');
    await mkUser('Sunita Rao', 'sunita@rodic.demo', 'officer_l2');
    await mkUser('Devendra Prasad', 'devendra@rodic.demo', 'officer_l3');
    await mkUser('Rohan Shakti', 'rohan@shakti.demo', 'contractor', 'Shakti Constructions Pvt Ltd');
    await mkUser('Kavita Narmada', 'kavita@narmada.demo', 'contractor', 'Narmada Infra Ltd');
    await mkUser('Imran Vindhya', 'imran@vindhya.demo', 'contractor', 'Vindhya Roadways LLP');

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
    const categories = ['payment_delay', 'rfi_inspection_delay', 'drawing_approval_delay',
      'land_site_hindrance', 'utility_shifting', 'extension_of_time', 'other'];
    const l1ByPkg = { 'PKG-1': users['rajesh@rodic.demo'], 'PKG-2': users['meera@rodic.demo'], 'PKG-3': users['arjun@rodic.demo'] };
    for (const code of ['PKG-1', 'PKG-2', 'PKG-3']) {
      for (const cat of categories) {
        await client.query(
          `INSERT INTO routing_rules (category, package_id, level1_officer_id, level2_officer_id, level3_officer_id, created_by)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [cat, pkgIds[code], l1ByPkg[code], users['vikram@rodic.demo'], users['devendra@rodic.demo'], users['admin@rodic.demo']]
        );
      }
    }

    const now = new Date();
    const todayKey = istDateKey(now);
    const at = (key, hour = 10) => istAtHour(key, hour);

    const insertGrievance = async (g) => {
      const { rows: [row] } = await client.query(
        `INSERT INTO grievances
           (number, company_id, raised_by_id, package_id, category, subject, description,
            amount_involved, related_reference, status, level, breached,
            level1_officer_id, level2_officer_id, level3_officer_id, current_officer_id,
            submitted_at, sla_start_date, ack_deadline, acknowledged_at,
            resolve_deadline, original_resolve_deadline, resolved_at, resolved_reply,
            closed_at, auto_closed, reopened_count, paused_at, pause_start_date,
            total_paused_working_days, linked_grievance_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31)
         RETURNING *`,
        [g.number, g.company_id, g.raised_by_id, g.package_id, g.category, g.subject,
         g.description, g.amount_involved || null, g.related_reference || null,
         g.status, g.level, g.breached || false,
         g.level1_officer_id, g.level2_officer_id, g.level3_officer_id, g.current_officer_id,
         g.submitted_at, g.sla_start_date, g.ack_deadline, g.acknowledged_at || null,
         g.resolve_deadline, g.original_resolve_deadline, g.resolved_at || null,
         g.resolved_reply || null, g.closed_at || null, g.auto_closed || false,
         g.reopened_count || 0, g.paused_at || null, g.pause_start_date || null,
         g.total_paused_working_days || 0, g.linked_grievance_id || null]
      );
      await client.query(
        `INSERT INTO audit_log (grievance_id, actor_id, action, field, old_value, new_value)
         VALUES ($1, $2, 'create', 'status', NULL, 'Submitted')`,
        [row.id, g.raised_by_id]
      );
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
    }));

    // G2 — Under review (drawing approval delay, Narmada, PKG-2)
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
    }));

    // G4 — Escalated to Level 2 (RFI delay, Shakti, PKG-1)
    const sub4 = subtractWorkingDays(todayKey, 10, holidays);
    d = initialDeadlines(at(sub4), holidays);
    const g4 = await insertGrievance(base({
      number: 'GRV-2026-0004', company_id: companyIds['Shakti Constructions Pvt Ltd'],
      raised_by_id: users['rohan@shakti.demo'], package_id: pkgIds['PKG-1'],
      category: 'rfi_inspection_delay', subject: 'RFI PKG-1/GSB/0042 not inspected for 6 days',
      description: 'RFI for GSB layer at chainage 10+000 to 10+500 was submitted 6 days ago and has not been inspected. The next layer cannot start.',
      related_reference: 'PKG-1/GSB/0042',
      status: 'Under review', level: 2, current_officer_id: users['vikram@rodic.demo'],
      submitted_at: at(sub4), sla_start_date: d.slaStart,
      ack_deadline: null, acknowledged_at: at(sub4, 11),
      resolve_deadline: computeDeadline(todayKey, 5, holidays),
      original_resolve_deadline: d.resolve,
      ...officerFor('PKG-1'),
    }));
    await client.query(
      `INSERT INTO escalations (grievance_id, from_level, to_level, reason, created_at)
       VALUES ($1, 1, 2, 'Deadline passed without action', $2)`,
      [g4.id, at(subtractWorkingDays(todayKey, 2, holidays), 18)]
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
    }));

    // G6 — Closed (extension of time, Vindhya, PKG-3)
    const sub6 = subtractWorkingDays(todayKey, 20, holidays);
    const res6 = subtractWorkingDays(todayKey, 12, holidays);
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
      closed_at: at(subtractWorkingDays(todayKey, 11, holidays), 10),
      ...officerFor('PKG-3'),
    }));

    // G7 — Breached at Level 3 (payment delay, Shakti, PKG-1)
    const sub7 = subtractWorkingDays(todayKey, 25, holidays);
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
      resolve_deadline: at(subtractWorkingDays(todayKey, 2, holidays), 18),
      original_resolve_deadline: d.resolve,
      ...officerFor('PKG-1'),
    }));
    await client.query(
      `INSERT INTO escalations (grievance_id, from_level, to_level, reason, created_at)
       VALUES ($1, 1, 2, 'Deadline passed without action', $2),
              ($1, 2, 3, 'Deadline passed without action', $3)`,
      [g7.id, at(subtractWorkingDays(todayKey, 8, holidays), 18),
       at(subtractWorkingDays(todayKey, 3, holidays), 18)]
    );

    // G8 — Reopened (drawing approval, Shakti, PKG-1)
    const sub8 = subtractWorkingDays(todayKey, 9, holidays);
    d = initialDeadlines(at(sub8), holidays);
    await insertGrievance(base({
      number: 'GRV-2026-0008', company_id: companyIds['Shakti Constructions Pvt Ltd'],
      raised_by_id: users['rohan@shakti.demo'], package_id: pkgIds['PKG-1'],
      category: 'drawing_approval_delay', subject: 'Drainage drawing approval disputed',
      description: 'The drainage drawing was approved with conditions the contractor disputes. Reopening with revised hydraulic calculations.',
      status: 'Under review', reopened_count: 1,
      submitted_at: at(sub8), sla_start_date: d.slaStart,
      ack_deadline: d.ack, acknowledged_at: at(sub8, 12),
      resolve_deadline: computeDeadline(todayKey, 7, holidays),
      original_resolve_deadline: d.resolve,
      ...officerFor('PKG-1'),
    }));

    // ---- notes (one internal — must never reach a contractor)
    await client.query(
      `INSERT INTO notes (grievance_id, author_id, body, is_internal) VALUES
       ($1, $2, 'Asked the contractor for the measurement book extract. Waiting for their reply.', false),
       ($3, $4, 'INTERNAL: check with accounts whether RB-114 was actually certified before replying. Do NOT share this with the contractor.', true),
       ($5, $6, 'Utility has confirmed the shutdown window. Reply sent to contractor.', false)`,
      [g2.id, users['meera@rodic.demo'],
       g3.id, users['arjun@rodic.demo'],
       g5.id, users['meera@rodic.demo']]
    );

    // ---- sample attachment (public) + one internal attachment row
    const upDir = path.join(__dirname, '..', 'uploads');
    fs.mkdirSync(upDir, { recursive: true });
    fs.writeFileSync(path.join(upDir, 'sample-bill-rb114.txt'),
      'SAMPLE FILE — running bill RB-114 extract (demo data).\n');
    fs.writeFileSync(path.join(upDir, 'sample-internal-note.txt'),
      'SAMPLE FILE — internal accounts note (demo data, internal only).\n');
    await client.query(
      `INSERT INTO attachments (grievance_id, uploader_id, filename, stored_name, mime_type, size_bytes, is_internal) VALUES
       ($1, $2, 'bill-RB-114-extract.txt', 'sample-bill-rb114.txt', 'text/plain', 58, false),
       ($3, $4, 'accounts-note.txt', 'sample-internal-note.txt', 'text/plain', 63, true)`,
      [g1.id, users['rohan@shakti.demo'], g3.id, users['arjun@rodic.demo']]
    );

    // ---- a couple of notifications
    await client.query(
      `INSERT INTO notifications (user_id, grievance_id, kind, channel, title, body) VALUES
       ($1, $2, 'created', 'in_app', 'New grievance GRV-2026-0001', 'Running bill RB-114 unpaid for 60 days — acknowledge within 2 working days.'),
       ($1, $2, 'created', 'email', 'New grievance GRV-2026-0001', 'Running bill RB-114 unpaid for 60 days — acknowledge within 2 working days.'),
       ($3, $4, 'escalated', 'in_app', 'Grievance GRV-2026-0004 escalated to Level 2', 'The deadline passed without action.')`,
      [users['rajesh@rodic.demo'], g1.id, users['vikram@rodic.demo'], g4.id]
    );

    await client.query('COMMIT');
    console.log('[seed] seeded: 3 companies, 10 users, 3 packages, 8 holidays, 21 routing rules, 8 grievances');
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
