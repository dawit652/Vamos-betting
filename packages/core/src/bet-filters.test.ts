import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  BET_LIST_FILTERS,
  BET_STATUS_NAMES,
  betInFilter,
  betStatusesOf,
  isBetListFilter,
} from './bet-filters';

describe('bet history filters', () => {
  it('lists what the owner asked for', () => {
    expect(betStatusesOf('open')).toEqual(['pending_acceptance', 'open']);
    expect(betStatusesOf('won')).toEqual(['won', 'cashed_out']);
    expect(betStatusesOf('lost')).toEqual(['lost']);
    expect(betStatusesOf('refund')).toEqual(['void', 'rejected', 'cancelled']);
    expect([...betStatusesOf('all')].sort()).toEqual([...BET_STATUS_NAMES].sort());
  });

  it('puts every bet in All and in exactly one of Pending, Won, Lost and Refund', () => {
    fc.assert(
      fc.property(fc.constantFrom(...BET_STATUS_NAMES), (status) => {
        const homes = (['open', 'won', 'lost', 'refund'] as const).filter((f) =>
          betInFilter(status, f),
        );
        return betInFilter(status, 'all') && homes.length === 1;
      }),
    );
  });

  it('keeps Settled as every closed bet', () => {
    for (const status of BET_STATUS_NAMES) {
      expect(betInFilter(status, 'settled')).toBe(!betInFilter(status, 'open'));
    }
  });

  it('recognises its filters only', () => {
    for (const filter of BET_LIST_FILTERS) expect(isBetListFilter(filter)).toBe(true);
    expect(isBetListFilter('jackpot')).toBe(false);
    expect(isBetListFilter(undefined)).toBe(false);
  });
});
