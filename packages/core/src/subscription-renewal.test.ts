import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { businessDateOf, businessDaysBetween } from './businessday';
import { RENEWAL_ENDED_DAYS, RENEWAL_WARNING_DAYS, renewalReminder } from './subscription-renewal';

const DAY = 86_400_000;
const at = (iso: string) => new Date(iso);

describe('renewalReminder (owner, 1 Dec 2026)', () => {
  it('starts 5 days before the end, by Addis Ababa dates', () => {
    const end = at('2026-12-06T10:00:00Z');
    expect(RENEWAL_WARNING_DAYS).toBe(5);
    // 30 Nov in Addis: 6 days left, nothing yet.
    expect(renewalReminder({ end, active: true }, at('2026-11-30T20:00:00Z'))).toBeNull();
    // 21:00 UTC on 30 Nov is already 1 Dec in Addis (UTC+3): 5 days left.
    expect(renewalReminder({ end, active: true }, at('2026-11-30T21:00:00Z'))).toEqual({
      endDate: '2026-12-06',
      daysLeft: 5,
      ended: false,
    });
    expect(renewalReminder({ end, active: true }, at('2026-12-06T09:00:00Z'))).toEqual({
      endDate: '2026-12-06',
      daysLeft: 0,
      ended: false,
    });
  });

  it('says ended once the end has passed or the subscription is not active, then stops', () => {
    const end = at('2026-12-06T10:00:00Z');
    expect(renewalReminder({ end, active: true }, at('2026-12-06T11:00:00Z'))).toEqual({
      endDate: '2026-12-06',
      daysLeft: 0,
      ended: true,
    });
    expect(renewalReminder({ end, active: true }, at('2026-12-09T12:00:00Z'))).toMatchObject({
      daysLeft: -3,
      ended: true,
    });
    expect(renewalReminder({ end, active: true }, at('2026-12-10T12:00:00Z'))).toBeNull();
    expect(renewalReminder({ end, active: false }, at('2026-11-20T12:00:00Z'))).toMatchObject({
      daysLeft: 16,
      ended: true,
    });
  });

  it('refuses a date that is not one', () => {
    expect(renewalReminder({ end: new Date('nonsense'), active: true }, new Date())).toBeNull();
  });

  it('comes exactly in its window, with the Addis Ababa days left', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2030, 0, 1) }),
        fc.integer({ min: -10 * DAY, max: 10 * DAY }),
        fc.boolean(),
        (nowMs, offset, active) => {
          const now = new Date(nowMs);
          const end = new Date(nowMs + offset);
          const reminder = renewalReminder({ end, active }, now);
          const daysLeft = businessDaysBetween(businessDateOf(now), businessDateOf(end));
          const ended = !active || offset <= 0;
          const due = ended ? daysLeft >= -RENEWAL_ENDED_DAYS : daysLeft <= RENEWAL_WARNING_DAYS;
          expect(reminder).toEqual(due ? { endDate: businessDateOf(end), daysLeft, ended } : null);
          // A running subscription never has days below zero left.
          if (!ended) expect(daysLeft).toBeGreaterThanOrEqual(0);
        },
      ),
    );
  });
});
