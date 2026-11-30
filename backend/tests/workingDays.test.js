/**
 * Unit tests for the working-day calculator (pure functions).
 * Run: npm test
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addWorkingDays,
  computeDeadline,
  computeSlaStart,
  istAtHour,
  istDateKey,
  istHour,
  isNthSaturday,
  isWorkingDay,
  nextWorkingDay,
  workingDaysBetween,
} from '../src/workingDays.js';

// Holidays used across tests: Mon 2026-12-07 is a holiday.
const HOL = new Set(['2026-12-07', '2026-12-25']);

describe('IST date helpers', () => {
  it('istDateKey/istHour use Asia/Kolkata', () => {
    // 2026-12-04T11:30:00Z = 17:00 IST, same day.
    assert.equal(istDateKey('2026-12-04T11:30:00Z'), '2026-12-04');
    assert.equal(istHour('2026-12-04T11:30:00Z'), 17);
    // 2026-12-04T19:00:00Z = 2026-12-05 00:30 IST, next day.
    assert.equal(istDateKey('2026-12-04T19:00:00Z'), '2026-12-05');
    assert.equal(istHour('2026-12-04T19:00:00Z'), 0);
  });

  it('istAtHour(18:00 IST) is 12:30 UTC', () => {
    assert.equal(istAtHour('2026-12-08', 18).toISOString(), '2026-12-08T12:30:00.000Z');
  });
});

describe('isWorkingDay', () => {
  it('Sunday is not a working day', () => {
    assert.equal(isWorkingDay('2026-12-06', HOL), false); // Sunday
  });
  it('2nd and 4th Saturdays are not working days; 1st and 3rd are', () => {
    // Dec 2026 Saturdays: 5 (1st), 12 (2nd), 19 (3rd), 26 (4th)
    assert.equal(isNthSaturday('2026-12-12', 2), true);
    assert.equal(isNthSaturday('2026-12-26', 4), true);
    assert.equal(isWorkingDay('2026-12-05', HOL), true);  // 1st Sat: works
    assert.equal(isWorkingDay('2026-12-12', HOL), false); // 2nd Sat: off
    assert.equal(isWorkingDay('2026-12-19', HOL), true);  // 3rd Sat: works
    assert.equal(isWorkingDay('2026-12-26', HOL), false); // 4th Sat: off
  });
  it('holidays are not working days', () => {
    assert.equal(isWorkingDay('2026-12-07', HOL), false); // Monday holiday
    assert.equal(isWorkingDay('2026-12-08', HOL), true);
  });
  it('nextWorkingDay skips weekend + holiday', () => {
    assert.equal(nextWorkingDay('2026-12-06', HOL), '2026-12-08'); // Sun -> Tue (Mon holiday)
    assert.equal(nextWorkingDay('2026-12-07', HOL), '2026-12-08');
  });
});

describe('addWorkingDays', () => {
  it('Fri + 2 working days = Tue when Monday is a holiday', () => {
    // Fri 4 Dec -> Sat 5 (1st Sat works, day 1) -> Tue 8 (day 2)
    assert.equal(addWorkingDays('2026-12-04', 2, HOL), '2026-12-08');
  });
  it('Fri + 7 working days skips 2nd Saturday and Sunday', () => {
    // 5(1) 8(2) 9(3) 10(4) 11(5) 14(6) 15(7)
    assert.equal(addWorkingDays('2026-12-04', 7, HOL), '2026-12-15');
  });
  it('0 days returns the same working day', () => {
    assert.equal(addWorkingDays('2026-12-04', 0, HOL), '2026-12-04');
  });
  it('starting on a non-working day moves forward first', () => {
    assert.equal(addWorkingDays('2026-12-06', 1, HOL), '2026-12-08');
  });
});

describe('workingDaysBetween', () => {
  it('counts working days in (start, end]', () => {
    assert.equal(workingDaysBetween('2026-12-04', '2026-12-08', HOL), 2); // Sat 5, Tue 8
    assert.equal(workingDaysBetween('2026-12-04', '2026-12-09', HOL), 3);
    assert.equal(workingDaysBetween('2026-12-08', '2026-12-08', HOL), 0);
    assert.equal(workingDaysBetween('2026-12-09', '2026-12-08', HOL), 0);
  });
});

describe('computeSlaStart (after-18:00 rule)', () => {
  it('raised Fri 17:00 IST starts the same day', () => {
    assert.equal(computeSlaStart('2026-12-04T11:30:00Z', HOL), '2026-12-04');
  });
  it('raised Fri 18:00 IST starts the next working day (Sat)', () => {
    assert.equal(computeSlaStart('2026-12-04T12:30:00Z', HOL), '2026-12-05');
  });
  it('raised Fri 18:30 IST starts the next working day', () => {
    assert.equal(computeSlaStart('2026-12-04T13:00:00Z', HOL), '2026-12-05');
  });
  it('raised on a Sunday starts Tuesday when Monday is a holiday', () => {
    assert.equal(computeSlaStart('2026-12-06T05:00:00Z', HOL), '2026-12-08');
  });
});

describe('computeDeadline', () => {
  it('panel scenario: Fri 17:00, Monday holiday -> ack Tue 18:00 IST', () => {
    const d = computeDeadline('2026-12-04', 2, HOL);
    assert.equal(d.toISOString(), '2026-12-08T12:30:00.000Z');
  });
  it('resolve deadline is 7 working days out', () => {
    const d = computeDeadline('2026-12-04', 7, HOL);
    assert.equal(d.toISOString(), '2026-12-15T12:30:00.000Z');
  });
});
