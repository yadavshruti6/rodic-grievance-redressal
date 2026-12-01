/**
 * Integration tests for the escalation sweep (exactly-once semantics,
 * restart safety, breach, auto-close).
 * Run: npm test
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://rodic:rodic@127.0.0.1:5432/rodic_test_esc';

const { testPool, resetDb, seedMinimal, insertGrievance, setTestClock } = await import('./helpers.js');
const { runEscalationSweep } = await import('../src/services/escalation.js');

const NOW = '2026-12-04T11:30:00.000Z'; // Fri 17:00 IST
let pool;
let ids;

describe('escalation sweep', () => {
  before(async () => {
    pool = await testPool();
    await resetDb(pool);
    ids = await seedMinimal(pool);
    await setTestClock(pool, NOW);

    // G-A: ack deadline already passed, level 1 -> must escalate to L2.
    await insertGrievance(pool, {
      number: 'GRV-T-0001', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay',
      subject: 'Overdue bill', l1: ids.l1, l2: ids.l2, l3: ids.l3,
      submitted_at: '2026-12-01T05:00:00.000Z', sla_start_date: '2026-12-01',
      ack_deadline: '2026-12-02T12:30:00.000Z', // past (now is Dec 4 11:30 UTC)
      resolve_deadline: '2026-12-10T12:30:00.000Z',
    });
    // G-B: level 3, resolve deadline passed -> must breach.
    await insertGrievance(pool, {
      number: 'GRV-T-0002', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay',
      subject: 'Breaching case', l1: ids.l1, l2: ids.l2, l3: ids.l3,
      level: 3, current_officer_id: ids.l3, status: 'Under review',
      submitted_at: '2026-11-20T05:00:00.000Z', sla_start_date: '2026-11-20',
      ack_deadline: null, acknowledged_at: '2026-11-20T06:00:00.000Z',
      resolve_deadline: '2026-12-02T12:30:00.000Z', // past
    });
    // G-C: resolved 15 working days ago -> must auto-close.
    await insertGrievance(pool, {
      number: 'GRV-T-0003', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay',
      subject: 'Old resolved case', l1: ids.l1, l2: ids.l2, l3: ids.l3,
      status: 'Resolved',
      submitted_at: '2026-11-10T05:00:00.000Z', sla_start_date: '2026-11-10',
      ack_deadline: '2026-11-12T12:30:00.000Z', acknowledged_at: '2026-11-11T06:00:00.000Z',
      resolve_deadline: '2026-11-19T12:30:00.000Z',
      resolved_at: '2026-11-13T10:00:00.000Z',
    });
  });

  it('escalates G-A to L2, breaches G-B, auto-closes G-C', async () => {
    const r = await runEscalationSweep();
    assert.equal(r.escalated.length, 1);
    assert.equal(r.escalated[0].number, 'GRV-T-0001');
    assert.equal(r.escalated[0].to, 2);
    assert.deepEqual(r.breached, ['GRV-T-0002']);
    assert.deepEqual(r.autoClosed, ['GRV-T-0003']);
    // Fix pass 3: the sweep reports how many grievances it examined —
    // all three fixture cases are actionable, so checked is 3.
    assert.equal(r.checked, 3);

    const { rows: [a] } = await pool.query(
      "SELECT level, current_officer_id FROM grievances WHERE number = 'GRV-T-0001'");
    assert.equal(a.level, 2);
    assert.equal(a.current_officer_id, ids.l2);

    const { rows: [b] } = await pool.query(
      "SELECT breached FROM grievances WHERE number = 'GRV-T-0002'");
    assert.equal(b.breached, true);

    const { rows: [c] } = await pool.query(
      "SELECT status, auto_closed FROM grievances WHERE number = 'GRV-T-0003'");
    assert.equal(c.status, 'Closed');
    assert.equal(c.auto_closed, true);
  });

  it('is exactly-once: repeated sweeps and concurrent sweeps do not duplicate', async () => {
    // Repeat the sweep twice more (simulates restarts).
    await runEscalationSweep();
    await runEscalationSweep();
    // And three concurrent sweeps (simulates two server copies).
    await Promise.all([runEscalationSweep(), runEscalationSweep(), runEscalationSweep()]);

    const { rows } = await pool.query(
      `SELECT grievance_id, from_level, COUNT(*) AS n FROM escalations
        GROUP BY grievance_id, from_level ORDER BY grievance_id`);
    // G-A escalated once (1->2), G-B breached once (claim at level 3).
    assert.equal(rows.length, 2);
    for (const r of rows) assert.equal(r.n, '1');
  });

  it('writes audit + notifications for the escalation', async () => {
    const { rows: audit } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM audit_log a JOIN grievances g ON g.id = a.grievance_id
        WHERE g.number = 'GRV-T-0001' AND a.action = 'escalate'`);
    assert.ok(audit[0].n >= 1);
    const { rows: notes } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM notifications n JOIN grievances g ON g.id = n.grievance_id
        WHERE g.number = 'GRV-T-0001' AND n.kind = 'escalated'`);
    assert.ok(notes[0].n >= 2); // in_app + email
  });
});
