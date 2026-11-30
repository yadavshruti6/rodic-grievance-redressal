/**
 * DB-free unit tests for duplicate detection (defect 1).
 * Run without Postgres: node --test tests/duplicates.test.js
 * The API integration tests in api.test.js cover the 409 / GET endpoint
 * behaviour against a real database.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  findDuplicates,
  isExactSubject,
  isSimilarSubject,
  subjectSimilarity,
} from '../src/services/duplicates.js';

/** Fake pg client: returns `rows` for any query (the SQL filtering is
 * exercised by the integration tests; here we test the JS similarity
 * gate and the exact-match contract). */
const stubClient = (rows) => ({
  async query() { return { rows }; },
});

describe('duplicate detection (pure)', () => {
  it('exact subjects match regardless of case/whitespace', () => {
    assert.equal(isExactSubject('Final bill FB-09 unpaid for 90 days', 'final bill fb-09 unpaid for 90 days'), true);
    assert.equal(isExactSubject('  Final bill FB-09 unpaid for 90 days ', 'Final bill FB-09 unpaid for 90 days'), true);
    assert.equal(isExactSubject('Final bill FB-09 unpaid', 'Final bill FB-10 unpaid'), false);
  });

  it('re-worded similar subjects match; unrelated subjects do not', () => {
    assert.equal(isSimilarSubject('Running bill RB-1 unpaid for 60 days', 'Running bill RB-1 unpaid 60 days — reminder'), true);
    assert.equal(isSimilarSubject('Running bill RB-1 unpaid for 60 days', 'Refund for cancelled cement order'), false);
    assert.ok(subjectSimilarity('Running bill RB-1 unpaid for 60 days', 'Running bill RB-1 unpaid 60 days — reminder') > 0.45);
  });

  it('findDuplicates returns an exact old match (the GRV-2026-0007 case)', async () => {
    // Submitted 2026-10-29 — 33 days before the 2026-12-01 re-raise, so
    // outside the 30-day window. The old code's SQL excluded it; the
    // exact-match arm must still surface it.
    const rows = await findDuplicates(stubClient([{
      id: 7, number: 'GRV-2026-0007', subject: 'Final bill FB-09 unpaid for 90 days',
      status: 'Under review', level: 3, submitted_at: '2026-10-29T04:30:00.000Z',
    }]), {
      companyId: 1, packageId: 1, category: 'payment_delay',
      subject: 'Final bill FB-09 unpaid for 90 days',
      since: new Date('2026-11-01T00:00:00.000Z'),
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].number, 'GRV-2026-0007');
  });

  it('findDuplicates filters out dissimilar candidates in the same category', async () => {
    const rows = await findDuplicates(stubClient([{
      id: 9, number: 'GRV-2026-0009', subject: 'Refund for cancelled cement order',
      status: 'Submitted', level: 1, submitted_at: '2026-11-30T04:30:00.000Z',
    }]), {
      companyId: 1, packageId: 1, category: 'payment_delay',
      subject: 'Final bill FB-09 unpaid for 90 days',
      since: new Date('2026-11-01T00:00:00.000Z'),
    });
    assert.equal(rows.length, 0);
  });
});
