import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  COUPON_LEG_RESULTS,
  couponLegResult,
  couponResult,
  type CouponLegInput,
  type CouponLegResult,
} from './coupon-result';

const NOW = new Date('2026-12-02T12:00:00Z');
const leg = (over: Partial<CouponLegInput> = {}): CouponLegInput => ({
  legState: null,
  selectionResult: null,
  eventStatus: 'scheduled',
  startTime: new Date('2026-12-02T19:30:00Z'),
  ...over,
});

describe('couponLegResult (owner, 2 Dec 2026)', () => {
  it('shows a match not started as pending, and one under way as live', () => {
    expect(couponLegResult(leg(), NOW)).toBe('pending');
    expect(couponLegResult(leg({ eventStatus: 'postponed' }), NOW)).toBe('pending');
    expect(couponLegResult(leg({ eventStatus: 'live' }), NOW)).toBe('live');
    // Past its kick-off, the feed not yet saying live.
    expect(couponLegResult(leg({ startTime: new Date('2026-12-02T11:00:00Z') }), NOW)).toBe('live');
  });

  it('marks the settled results: the ticket leg first, else the selection', () => {
    expect(couponLegResult(leg({ legState: 'won', selectionResult: 'lost' }), NOW)).toBe('won');
    expect(couponLegResult(leg({ legState: 'open', selectionResult: 'lost' }), NOW)).toBe('lost');
    expect(couponLegResult(leg({ selectionResult: 'void', eventStatus: 'cancelled' }), NOW)).toBe(
      'void',
    );
    expect(couponLegResult(leg({ legState: 'open', eventStatus: 'finished' }), NOW)).toBe(
      'awaiting',
    );
    expect(couponLegResult(leg({ eventStatus: 'abandoned' }), NOW)).toBe('awaiting');
  });

  it('a settled state always wins, and the answer is always one of the six', () => {
    const state = fc.constantFrom<CouponLegInput['legState']>(null, 'open', 'won', 'lost', 'void');
    const result = fc.constantFrom<CouponLegInput['selectionResult']>(null, 'won', 'lost', 'void');
    const status = fc.constantFrom<CouponLegInput['eventStatus']>(
      'scheduled',
      'live',
      'finished',
      'cancelled',
      'postponed',
      'abandoned',
    );
    fc.assert(
      fc.property(state, result, status, fc.integer({ min: -3, max: 3 }), (s, r, e, hours) => {
        const input = leg({
          legState: s,
          selectionResult: r,
          eventStatus: e,
          startTime: new Date(NOW.getTime() + hours * 3_600_000),
        });
        const out = couponLegResult(input, NOW);
        expect(COUPON_LEG_RESULTS).toContain(out);
        if (s === 'won' || s === 'lost' || s === 'void') expect(out).toBe(s);
        else if (r !== null) expect(out).toBe(r);
        else expect(['live', 'pending', 'awaiting']).toContain(out);
      }),
    );
  });
});

describe('couponResult', () => {
  it('loses with one lost pick, wins when all are won or voided, else waits', () => {
    const r = (...legs: CouponLegResult[]) => couponResult(legs);
    expect(r('won', 'lost', 'pending')).toBe('lost');
    expect(r('won', 'void', 'won')).toBe('won');
    expect(r('void', 'void')).toBe('void');
    expect(r('won', 'pending')).toBe('pending');
    expect(r('won', 'live')).toBe('pending');
    expect(r()).toBe('pending');
  });
});
