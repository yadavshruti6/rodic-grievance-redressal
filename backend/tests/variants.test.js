/**
 * Variant configuration tests (DB-free): all four Assignment 2 variants
 * (PDF definitions) are configurable via a single switch and INACTIVE by
 * default — the app runs the core rules until Rodic confirms one.
 * Run: npm test
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getActiveVariant,
  setActiveVariant,
  initialLevelFor,
  reopenPolicy,
  resolveOfficer,
  resolveOfficerOn,
  slaMode,
  HIGH_VALUE_THRESHOLD,
  VARIANT_DEFINITIONS,
} from '../src/variants.js';

describe('variant configuration (all inactive by default)', () => {
  afterEach(() => setActiveVariant(null));

  it('defaults to core rules: no variant active', () => {
    assert.equal(getActiveVariant(), null);
    assert.equal(slaMode(), 'working-days');
    assert.equal(initialLevelFor(99999999), 1);
    assert.deepEqual(reopenPolicy({ reopened_count: 5 }), { allowed: true, redirectToLevel3: false, deadlineDays: null });
    assert.deepEqual(resolveOfficer(42), { officerId: 42, rosteredOfficerId: 42, alternateOfficerId: null });
  });

  it('defines exactly the four PDF variants', () => {
    assert.deepEqual(Object.keys(VARIANT_DEFINITIONS).sort(), ['A', 'B', 'C', 'D']);
    assert.match(VARIANT_DEFINITIONS.A, /Rs 25 lakh.*Level 2/);
    assert.match(VARIANT_DEFINITIONS.B, /working hours.*09:30/);
    assert.match(VARIANT_DEFINITIONS.C, /reopen only once.*Level 3.*3-working-day/);
    assert.match(VARIANT_DEFINITIONS.D, /leave table.*alternates/);
    assert.equal(HIGH_VALUE_THRESHOLD, 2500000);
  });

  it('variant A: amounts over Rs 25 lakh start at Level 2', () => {
    setActiveVariant('A');
    assert.equal(initialLevelFor(2500001), 2);
    assert.equal(initialLevelFor(2500000), 1, 'exactly Rs 25 lakh stays at Level 1');
    assert.equal(initialLevelFor(100000), 1);
    assert.equal(initialLevelFor(null), 1);
    assert.equal(initialLevelFor(undefined), 1);
  });

  it('variant B: slaMode switches to working-hours only when B is active', () => {
    assert.equal(slaMode(), 'working-days');
    setActiveVariant('B');
    assert.equal(slaMode(), 'working-hours');
    setActiveVariant('A');
    assert.equal(slaMode(), 'working-days');
  });

  it('variant C: first dispute reopens, second goes to Level 3 with a 3-day deadline', () => {
    setActiveVariant('C');
    assert.deepEqual(reopenPolicy({ reopened_count: 0 }), { allowed: true, redirectToLevel3: false, deadlineDays: null });
    assert.deepEqual(reopenPolicy({ reopened_count: 1 }), { allowed: false, redirectToLevel3: true, deadlineDays: 3 });
    assert.deepEqual(reopenPolicy({ reopened_count: 2 }), { allowed: false, redirectToLevel3: true, deadlineDays: 3 });
    assert.deepEqual(reopenPolicy({}), { allowed: true, redirectToLevel3: false, deadlineDays: null });
  });

  it('variant D: resolveOfficer returns the rostered officer until a leave table exists', () => {
    setActiveVariant('D');
    assert.deepEqual(resolveOfficer(7), { officerId: 7, rosteredOfficerId: 7, alternateOfficerId: null });
  });

  it('variant D: resolveOfficerOn returns the rostered officer without a DB lookup while D is inactive', async () => {
    const throwingClient = {
      query: () => { throw new Error('leave table must not be queried while D is inactive'); },
    };
    assert.deepEqual(
      await resolveOfficerOn(throwingClient, 42, '2026-12-04'),
      { officerId: 42, rosteredOfficerId: 42, alternateOfficerId: null });
  });

  it('rejects unknown variant codes', () => {
    assert.throws(() => setActiveVariant('E'), /Unknown Rodic variant/);
    assert.throws(() => setActiveVariant('a'), /Unknown Rodic variant/);
    assert.equal(getActiveVariant(), null, 'a rejected code must not change the active variant');
  });
});
