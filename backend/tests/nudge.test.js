/**
 * Integration tests for the awaiting-contractor nudge (fix pass 7).
 *
 * A grievance that sits in "Awaiting contractor" for 3+ working days gets
 * ONE reminder notification to the contractor (via the outbox) — the SLA
 * clock is paused while it waits, so without this the case could stall
 * silently forever. The nudge is idempotent: the deterministic key
 * `nudge:<grievance id>` means a re-run sweep inserts nothing, and the
 * audit row is written only when the notification actually inserted.
 *
 * Run: npm test
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://rodic:rodic@127.0.0.1:5432/rodic_test_nudge';

const { testPool, resetDb, seedMinimal, insertGrievance, setTestClock } = await import('./helpers.js');
const { runEscalationSweep } = await import('../src/services/escalation.js');

const NOW = '2026-12-04T11:30:00.000Z'; // Fri 17:00 IST
let pool;
let ids;

describe('awaiting-contractor nudge', () => {
  before(async () => {
    pool = await testPool();
    await resetDb(pool);
    ids = await seedMinimal(pool);
    await setTestClock(pool, NOW);

    // G-D: paused since Tue 1 Dec — working days waited by Fri 4 Dec are
    // Wed 2, Thu 3, Fri 4 = 3 -> must be nudged.
    await insertGrievance(pool, {
      number: 'GRV-T-0004', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay',
      subject: 'Waiting on contractor for three days', l1: ids.l1, l2: ids.l2, l3: ids.l3,
      status: 'Awaiting contractor',
      submitted_at: '2026-11-25T05:00:00.000Z', sla_start_date: '2026-11-25',
      ack_deadline: '2026-11-27T12:30:00.000Z', acknowledged_at: '2026-11-26T06:00:00.000Z',
      resolve_deadline: '2026-12-10T12:30:00.000Z',
      paused_at: '2026-12-01T06:00:00.000Z', pause_start_date: '2026-12-01',
    });
    // G-E: paused since Wed 2 Dec — working days waited are Thu 3, Fri 4
    // = 2 -> must NOT be nudged yet.
    await insertGrievance(pool, {
      number: 'GRV-T-0005', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay',
      subject: 'Waiting on contractor for two days', l1: ids.l1, l2: ids.l2, l3: ids.l3,
      status: 'Awaiting contractor',
      submitted_at: '2026-11-26T05:00:00.000Z', sla_start_date: '2026-11-26',
      ack_deadline: '2026-11-30T12:30:00.000Z', acknowledged_at: '2026-11-27T06:00:00.000Z',
      resolve_deadline: '2026-12-11T12:30:00.000Z',
      paused_at: '2026-12-02T06:00:00.000Z', pause_start_date: '2026-12-02',
    });
  });

  it('nudges the 3-day waiter, not the 2-day waiter', async () => {
    const r = await runEscalationSweep();
    assert.deepEqual(r.nudged, ['GRV-T-0004']);
    assert.equal(r.checked, 2, 'both paused grievances are examined');

    const { rows: n } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM notifications n JOIN grievances g ON g.id = n.grievance_id
        WHERE g.number = 'GRV-T-0004' AND n.kind = 'awaiting_contractor_nudge'`);
    // Contractor (in_app + email) and the admin (in_app + email).
    assert.equal(n[0].n, 4);

    const { rows: e } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM notifications n JOIN grievances g ON g.id = n.grievance_id
        WHERE g.number = 'GRV-T-0005' AND n.kind = 'awaiting_contractor_nudge'`);
    assert.equal(e[0].n, 0, '2 working days is below the 3-day threshold');
  });

  it('is exactly-once: repeated sweeps never re-nudge', async () => {
    await runEscalationSweep();
    await runEscalationSweep();
    await Promise.all([runEscalationSweep(), runEscalationSweep()]);

    const { rows: n } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM notifications n JOIN grievances g ON g.id = n.grievance_id
        WHERE g.number = 'GRV-T-0004' AND n.kind = 'awaiting_contractor_nudge'`);
    assert.equal(n[0].n, 4, 'still exactly the first nudge, no duplicates');

    const { rows: a } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM audit_log a JOIN grievances g ON g.id = a.grievance_id
        WHERE g.number = 'GRV-T-0004' AND a.action = 'contractor_nudge'`);
    assert.equal(a[0].n, 1, 'exactly one audit row for the nudge');
  });
});
