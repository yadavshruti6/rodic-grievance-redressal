/**
 * Server clock with a dev-mode test clock.
 *
 * The assignment requires a test clock: an admin screen sets the server's
 * current time, and ALL deadlines and escalations use it, so the panel can
 * jump ahead a week and watch escalation happen.
 *
 * Stored in settings: test_clock_enabled ('true'/'false') and
 * test_clock (ISO timestamp). Only honoured when NODE_ENV is not
 * 'production' — in production the real clock always wins.
 */

export async function getNow(client) {
  if (process.env.NODE_ENV === 'production') return new Date();
  try {
    const { rows } = await client.query(
      "SELECT key, value FROM settings WHERE key IN ('test_clock_enabled','test_clock')"
    );
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    if (map.test_clock_enabled === 'true' && map.test_clock) {
      const t = new Date(map.test_clock);
      if (!Number.isNaN(t.getTime())) return t;
    }
  } catch {
    // Settings table may not exist yet (first migrate run) — fall through.
  }
  return new Date();
}

export async function getTestClock(client) {
  const { rows } = await client.query(
    "SELECT key, value FROM settings WHERE key IN ('test_clock_enabled','test_clock')"
  );
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    enabled: map.test_clock_enabled === 'true',
    value: map.test_clock || null,
  };
}

export async function setTestClock(client, enabled, isoValue) {
  await client.query(
    `INSERT INTO settings (key, value) VALUES ('test_clock_enabled', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [enabled ? 'true' : 'false']
  );
  if (isoValue) {
    await client.query(
      `INSERT INTO settings (key, value) VALUES ('test_clock', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [isoValue]
    );
  }
}
