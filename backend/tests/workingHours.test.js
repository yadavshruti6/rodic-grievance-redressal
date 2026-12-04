/**
 * Unit tests for the variant-B working-hours SLA engine (09:30–18:00 IST).
 * Pure functions — no database. Run: npm test
 *
 * Calendar used (Dec 2026): 1 Tue, 4 Fri, 5 Sat (1st — working),
 * 6 Sun, 7 Mon, 8 Tue, 9 Wed, 10 Thu, 11 Fri, 12 Sat (2nd — skipped),
 * 13 Sun, 14 Mon, 15 Tue. Holiday set: Mon 7 Dec 2026.
 * All expected timestamps below are hand-computed from that calendar,
 * NOT derived from the functions under test.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  addWorkingHours,
  computeDeadlineHours,
  computeSlaStartHours,
  workingMinutesBetween,
} from '../src/workingDays.js';

const HOLIDAYS = new Set(['2026-12-07']); // Monday 7 Dec 2026

describe('variant B working-hours SLA (09:30-18:00 IST)', () => {
  it('computeSlaStartHours: before 09:30 starts at 09:30 the same working day', () => {
    assert.equal(
      computeSlaStartHours('2026-12-04T02:30:00.000Z', HOLIDAYS).toISOString(), // Fri 08:00 IST
      '2026-12-04T04:00:00.000Z'); // Fri 09:30 IST
  });

  it('computeSlaStartHours: at 09:30 and during the window starts at submission time', () => {
    assert.equal(
      computeSlaStartHours('2026-12-04T04:00:00.000Z', HOLIDAYS).toISOString(), // Fri 09:30 IST
      '2026-12-04T04:00:00.000Z');
    assert.equal(
      computeSlaStartHours('2026-12-04T06:30:00.000Z', HOLIDAYS).toISOString(), // Fri 12:00 IST
      '2026-12-04T06:30:00.000Z');
    assert.equal(
      computeSlaStartHours('2026-12-04T11:30:00.000Z', HOLIDAYS).toISOString(), // Fri 17:00 IST
      '2026-12-04T11:30:00.000Z');
  });

  it('computeSlaStartHours: at/after 18:00 starts 09:30 on the next working day', () => {
    // Fri 18:00 -> Sat 5 Dec is the 1st Saturday (working).
    assert.equal(
      computeSlaStartHours('2026-12-04T12:30:00.000Z', HOLIDAYS).toISOString(), // Fri 18:00 IST
      '2026-12-05T04:00:00.000Z'); // Sat 09:30 IST
    assert.equal(
      computeSlaStartHours('2026-12-04T13:30:00.000Z', HOLIDAYS).toISOString(), // Fri 19:00 IST
      '2026-12-05T04:00:00.000Z');
  });

  it('computeSlaStartHours: Sunday skips to Tuesday when Monday is a holiday', () => {
    assert.equal(
      computeSlaStartHours('2026-12-06T06:30:00.000Z', HOLIDAYS).toISOString(), // Sun 12:00 IST
      '2026-12-08T04:00:00.000Z'); // Tue 09:30 IST
  });

  it('computeSlaStartHours: 2nd Saturday skips to Monday', () => {
    assert.equal(
      computeSlaStartHours('2026-12-12T04:30:00.000Z', HOLIDAYS).toISOString(), // Sat 12 Dec 10:00 IST
      '2026-12-14T04:00:00.000Z'); // Mon 14 Dec 09:30 IST
  });

  it('computeSlaStartHours: a holiday submission starts the next working day', () => {
    assert.equal(
      computeSlaStartHours('2026-12-07T04:30:00.000Z', HOLIDAYS).toISOString(), // Mon 7 Dec (holiday) 10:00 IST
      '2026-12-08T04:00:00.000Z'); // Tue 09:30 IST
  });

  it('addWorkingHours: 1 hour from Fri 17:00 ends Fri 18:00', () => {
    assert.equal(
      addWorkingHours('2026-12-04T11:30:00.000Z', 1, HOLIDAYS).toISOString(),
      '2026-12-04T12:30:00.000Z');
  });

  it('addWorkingHours: ack budget 17 h from Fri 17:00 ends Tue 17:00 (Sat working, Mon holiday)', () => {
    // Fri 17:00->18:00 = 1 h; Sat 09:30->18:00 = 8.5 h; Tue 09:30 + 7.5 h = 17:00.
    assert.equal(
      addWorkingHours('2026-12-04T11:30:00.000Z', 17, HOLIDAYS).toISOString(),
      '2026-12-08T11:30:00.000Z');
  });

  it('addWorkingHours: L1 resolve budget 59.5 h from Fri 17:00 ends Tue 15 Dec 17:00', () => {
    // Fri 1 h + Sat 8.5 h + Tue 8.5 h + Wed 8.5 h + Thu 8.5 h + Fri 11 Dec 8.5 h
    // + Mon 14 Dec 8.5 h = 52 h; Tue 15 Dec 09:30 + 7.5 h = 17:00.
    // (Sat 12 Dec is the 2nd Saturday — skipped.)
    assert.equal(
      addWorkingHours('2026-12-04T11:30:00.000Z', 59.5, HOLIDAYS).toISOString(),
      '2026-12-15T11:30:00.000Z');
  });

  it('addWorkingHours: L2/L3 resolve budget 42.5 h from Fri 17:00 ends Fri 11 Dec 17:00', () => {
    // Fri 1 h + Sat 8.5 h + Tue 8.5 h + Wed 8.5 h + Thu 8.5 h = 35 h;
    // Fri 11 Dec 09:30 + 7.5 h = 17:00.
    assert.equal(
      addWorkingHours('2026-12-04T11:30:00.000Z', 42.5, HOLIDAYS).toISOString(),
      '2026-12-11T11:30:00.000Z');
  });

  it('addWorkingHours: a start before 09:30 begins at 09:30; after 18:00 next working day', () => {
    assert.equal(
      addWorkingHours('2026-12-05T02:30:00.000Z', 1, HOLIDAYS).toISOString(), // Sat 08:00 IST
      '2026-12-05T05:00:00.000Z'); // Sat 10:30 IST
    assert.equal(
      addWorkingHours('2026-12-04T13:30:00.000Z', 1, HOLIDAYS).toISOString(), // Fri 19:00 IST
      '2026-12-05T05:00:00.000Z'); // Sat 10:30 IST
  });

  it('addWorkingHours: a start on a holiday begins the next working day', () => {
    assert.equal(
      addWorkingHours('2026-12-07T04:30:00.000Z', 2, HOLIDAYS).toISOString(), // Mon (holiday) 10:00 IST
      '2026-12-08T06:00:00.000Z'); // Tue 11:30 IST
  });

  it('addWorkingHours: crossing a 2nd Saturday skips it', () => {
    // Fri 11 Dec 17:00 + 8.5 h: Fri 1 h, Sat 12 Dec skipped, Mon 14 Dec 09:30 + 7.5 h = 17:00.
    assert.equal(
      addWorkingHours('2026-12-11T11:30:00.000Z', 8.5, HOLIDAYS).toISOString(),
      '2026-12-14T11:30:00.000Z');
  });

  it('addWorkingHours: zero hours returns the start unchanged', () => {
    assert.equal(
      addWorkingHours('2026-12-04T11:30:00.000Z', 0, HOLIDAYS).toISOString(),
      '2026-12-04T11:30:00.000Z');
  });

  it('computeDeadlineHours: 17 h from Tue 09:30 ends Wed 18:00', () => {
    assert.equal(
      computeDeadlineHours('2026-12-08T04:00:00.000Z', 17, HOLIDAYS).toISOString(),
      '2026-12-09T12:30:00.000Z');
  });

  it('workingMinutesBetween: Fri 17:00 to Tue 09:30 with Monday a holiday is 570 minutes', () => {
    // The panel pause scenario in hours: Fri 17:00->18:00 (60) + the full
    // working Saturday (510) + nothing on Sunday, the Monday holiday, or
    // Tue before 09:30 = 570 minutes (9.5 working hours).
    assert.equal(
      workingMinutesBetween('2026-12-04T11:30:00.000Z', '2026-12-08T04:00:00.000Z', HOLIDAYS),
      570);
  });

  it('workingMinutesBetween: minutes outside the window do not count', () => {
    assert.equal(
      workingMinutesBetween('2026-12-04T11:30:00.000Z', '2026-12-04T13:00:00.000Z', HOLIDAYS), // Fri 17:00->18:30
      60);
    assert.equal(
      workingMinutesBetween('2026-12-04T02:30:00.000Z', '2026-12-04T04:30:00.000Z', HOLIDAYS), // Fri 08:00->10:00
      30); // only 09:30->10:00
  });

  it('workingMinutesBetween: a 2nd Saturday contributes nothing', () => {
    assert.equal(
      workingMinutesBetween('2026-12-12T04:30:00.000Z', '2026-12-14T04:30:00.000Z', HOLIDAYS), // Sat 10:00 -> Mon 10:00
      30); // only Mon 09:30->10:00
  });

  it('workingMinutesBetween: a full working Saturday inside the range counts 510 minutes', () => {
    // Fri 17:00 -> Mon 10:00 (Mon 7 Dec a holiday): Fri 60 + Sat 510 = 570.
    assert.equal(
      workingMinutesBetween('2026-12-04T11:30:00.000Z', '2026-12-07T04:30:00.000Z', HOLIDAYS),
      570);
  });

  it('workingMinutesBetween: end before start is 0', () => {
    assert.equal(
      workingMinutesBetween('2026-12-04T11:30:00.000Z', '2026-12-04T11:00:00.000Z', HOLIDAYS),
      0);
  });
});
