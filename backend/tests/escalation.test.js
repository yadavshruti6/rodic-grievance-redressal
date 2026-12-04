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
const { setActiveVariant } = await import('../src/variants.js');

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
    // G-D: Level 2, resolve deadline passed -> must escalate to L3.
    // This is the escalation half of variant A (a high-value grievance
    // starts at L2, so its first escalation is L2->L3, with a fresh
    // 5-working-day L3 deadline and the L3 officer assigned).
    await insertGrievance(pool, {
      number: 'GRV-T-0004', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay',
      subject: 'Level 2 case past its deadline', l1: ids.l1, l2: ids.l2, l3: ids.l3,
      level: 2, current_officer_id: ids.l2, status: 'Under review',
      submitted_at: '2026-11-25T05:00:00.000Z', sla_start_date: '2026-11-25',
      ack_deadline: null, acknowledged_at: '2026-11-25T06:00:00.000Z',
      resolve_deadline: '2026-12-02T12:30:00.000Z', // past
    });
  });

  it('escalates G-A to L2, G-D to L3, breaches G-B, auto-closes G-C', async () => {
    const r = await runEscalationSweep();
    assert.equal(r.escalated.length, 2);
    assert.equal(r.escalated[0].number, 'GRV-T-0001');
    assert.equal(r.escalated[0].to, 2);
    assert.equal(r.escalated[1].number, 'GRV-T-0004');
    assert.equal(r.escalated[1].to, 3);
    assert.deepEqual(r.breached, ['GRV-T-0002']);
    assert.deepEqual(r.autoClosed, ['GRV-T-0003']);
    // Fix pass 3: the sweep reports how many grievances it examined —
    // all four fixture cases are actionable, so checked is 4.
    assert.equal(r.checked, 4);

    const { rows: [a] } = await pool.query(
      "SELECT level, current_officer_id FROM grievances WHERE number = 'GRV-T-0001'");
    assert.equal(a.level, 2);
    assert.equal(a.current_officer_id, ids.l2);

    // G-D: escalated L2->L3 with a fresh 5-working-day deadline from the
    // Fri 4 Dec sweep (Sat 5, Tue 8, Wed 9, Thu 10, Fri 11 — Mon 7 is a
    // holiday) and the L3 officer assigned.
    const { rows: [d] } = await pool.query(
      "SELECT level, current_officer_id, resolve_deadline FROM grievances WHERE number = 'GRV-T-0004'");
    assert.equal(d.level, 3);
    assert.equal(d.current_officer_id, ids.l3);
    assert.equal(new Date(d.resolve_deadline).toISOString(), '2026-12-11T12:30:00.000Z');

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
    // G-A escalated once (1->2), G-D escalated once (2->3), G-B breached
    // once (claim at level 3).
    assert.equal(rows.length, 3);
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

describe('escalation sweep under variant B (working-hours SLA)', () => {
  before(async () => {
    pool = await testPool();
    await resetDb(pool);
    ids = await seedMinimal(pool);
    await setTestClock(pool, NOW);

    // G-B1: level 1, resolve deadline already passed -> must escalate to L2.
    await insertGrievance(pool, {
      number: 'GRV-T-0001', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay',
      subject: 'Overdue bill (variant B)', l1: ids.l1, l2: ids.l2, l3: ids.l3,
      submitted_at: '2026-12-01T05:00:00.000Z', sla_start_date: '2026-12-01',
      ack_deadline: null, acknowledged_at: '2026-12-01T06:00:00.000Z',
      resolve_deadline: '2026-12-02T12:30:00.000Z', // past (now is Dec 4 11:30 UTC)
    });
  });

  it('escalates with a fresh 42.5-working-hour deadline, not a 5-day one', async () => {
    setActiveVariant('B');
    try {
      const r = await runEscalationSweep();
      assert.equal(r.escalated.length, 1);
      assert.equal(r.escalated[0].number, 'GRV-T-0001');
      assert.equal(r.escalated[0].to, 2);
      const { rows: [g] } = await pool.query(
        "SELECT level, current_officer_id, resolve_deadline FROM grievances WHERE number = 'GRV-T-0001'");
      assert.equal(g.level, 2);
      assert.equal(g.current_officer_id, ids.l2);
      // 42.5 working hours from Fri 4 Dec 17:00 IST: Fri 1 h + Sat 8.5 h
      // + Tue 8.5 h + Wed 8.5 h + Thu 8.5 h = 35 h; Fri 11 Dec 09:30 + 7.5 h
      // = 17:00 IST. (Mon 7 Dec is the seeded holiday.)
      assert.equal(new Date(g.resolve_deadline).toISOString(), '2026-12-11T11:30:00.000Z');
      // And it is NOT the working-days deadline (Fri 11 Dec 18:00 IST).
      assert.notEqual(new Date(g.resolve_deadline).toISOString(), '2026-12-11T12:30:00.000Z');
    } finally {
      setActiveVariant(null);
    }
  });
});

describe('escalation sweep under variant D (leave cover)', () => {
  before(async () => {
    pool = await testPool();
    await resetDb(pool);
    ids = await seedMinimal(pool);
    await setTestClock(pool, NOW);
    // A second L2 officer to cover the rostered L2.
    const { hashPassword } = await import('../src/auth.js');
    const { rows: [l2cover] } = await pool.query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, $2, $3, 'officer_l2') RETURNING id`,
      ['L2 Cover', 'l2cover@test.demo', await hashPassword('rodic123')]
    );
    ids.l2cover = l2cover.id;
    // Rostered L2 on leave for the whole escalation window.
    await pool.query(
      `INSERT INTO leave (officer_id, alternate_id, from_date, to_date)
       VALUES ($1, $2, '2026-12-01', '2026-12-31')`,
      [ids.l2, ids.l2cover]
    );
    // G-D1: level 1, resolve deadline passed -> must escalate to L2 (covered).
    await insertGrievance(pool, {
      number: 'GRV-T-0001', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay',
      subject: 'Overdue bill (variant D)', l1: ids.l1, l2: ids.l2, l3: ids.l3,
      status: 'Under review',
      submitted_at: '2026-12-01T05:00:00.000Z', sla_start_date: '2026-12-01',
      ack_deadline: null, acknowledged_at: '2026-12-01T06:00:00.000Z',
      resolve_deadline: '2026-12-02T12:30:00.000Z', // past (now is Dec 4 11:30 UTC)
    });
  });

  it('escalates to the named alternate when the rostered L2 is on leave', async () => {
    setActiveVariant('D');
    try {
      const r = await runEscalationSweep();
      assert.equal(r.escalated.length, 1);
      assert.equal(r.escalated[0].number, 'GRV-T-0001');
      assert.equal(r.escalated[0].to, 2);
      const { rows: [g] } = await pool.query(
        "SELECT level, level2_officer_id, current_officer_id FROM grievances WHERE number = 'GRV-T-0001'");
      assert.equal(g.level, 2);
      assert.equal(g.level2_officer_id, ids.l2, 'variant D: rostered L2 stays in the snapshot');
      assert.equal(g.current_officer_id, ids.l2cover, 'variant D: escalation goes to the alternate');
      const { rows: auditRows } = await pool.query(
        `SELECT old_value, new_value FROM audit_log a JOIN grievances g ON g.id = a.grievance_id
          WHERE g.number = 'GRV-T-0001' AND a.action = 'route_alternate'`);
      assert.equal(auditRows.length, 1);
      assert.match(auditRows[0].old_value, /L2 Officer/);
      assert.match(auditRows[0].new_value, /L2 Cover/);
    } finally {
      setActiveVariant(null);
    }
  });
});

describe('escalation sweep at the exact deadline', () => {
  before(async () => {
    pool = await testPool();
    await resetDb(pool);
    ids = await seedMinimal(pool);
    await setTestClock(pool, NOW);

    // G-E1: ack deadline exactly NOW — the sweep must NOT escalate yet.
    // The rule is strictly past (escalation.js: `if (now <= activeAt)
    // continue;`): at the exact deadline instant nothing fires.
    await insertGrievance(pool, {
      number: 'GRV-T-0001', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay',
      subject: 'Deadline exactly now', l1: ids.l1, l2: ids.l2, l3: ids.l3,
      submitted_at: '2026-12-01T05:00:00.000Z', sla_start_date: '2026-12-01',
      ack_deadline: NOW, // == now
      resolve_deadline: '2026-12-10T12:30:00.000Z',
    });
    // G-E2: ack deadline 1 second in the past — must escalate to L2.
    await insertGrievance(pool, {
      number: 'GRV-T-0002', company_id: ids.company, raised_by_id: ids.contractor,
      package_id: ids.package, category: 'payment_delay',
      subject: 'Deadline one second past', l1: ids.l1, l2: ids.l2, l3: ids.l3,
      submitted_at: '2026-12-01T05:00:00.000Z', sla_start_date: '2026-12-01',
      ack_deadline: '2026-12-04T11:29:59.000Z', // NOW minus 1s
      resolve_deadline: '2026-12-10T12:30:00.000Z',
    });
  });

  it('does not escalate at the exact deadline instant, escalates 1s past it', async () => {
    const r = await runEscalationSweep();
    assert.equal(r.escalated.length, 1);
    assert.equal(r.escalated[0].number, 'GRV-T-0002');
    assert.equal(r.escalated[0].to, 2);
    const { rows: [e1] } = await pool.query(
      "SELECT level FROM grievances WHERE number = 'GRV-T-0001'");
    assert.equal(e1.level, 1, 'grievance at the exact deadline must stay at L1');
    const { rows: [e2] } = await pool.query(
      "SELECT level, current_officer_id FROM grievances WHERE number = 'GRV-T-0002'");
    assert.equal(e2.level, 2);
    assert.equal(e2.current_officer_id, ids.l2);
  });
});
