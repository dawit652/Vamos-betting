import { describe, expect, it } from 'vitest';
import { API_FOOTBALL_STATUS_URL, parseApiFootballSubscription } from './apifootball-status';

/** A SYNTHETIC /status answer in API-Football v3's shape (the account fields are made up). */
const answer = (subscription: unknown): string =>
  JSON.stringify({
    get: 'status',
    parameters: [],
    errors: [],
    results: 1,
    paging: { current: 1, total: 1 },
    response: {
      account: { firstname: 'Test', lastname: 'Holder', email: 'holder@example.com' },
      subscription,
      requests: { current: 12, limit_day: 7500 },
    },
  });

describe('parseApiFootballSubscription', () => {
  it('reads the end and whether it is active, and nothing about the account', () => {
    const parsed = parseApiFootballSubscription(
      answer({ plan: 'Pro', end: '2026-12-06T10:00:00+00:00', active: true }),
    );
    expect(API_FOOTBALL_STATUS_URL).toBe('https://v3.football.api-sports.io/status');
    expect(parsed).toEqual({ end: new Date('2026-12-06T10:00:00Z'), active: true });
    expect(Object.keys(parsed ?? {})).toEqual(['end', 'active']);
    expect(JSON.stringify(parsed)).not.toMatch(/holder|example|Pro/);
  });

  it('refuses an error answer, a missing or bad field, and what is not JSON', () => {
    const refused = JSON.stringify({
      get: 'status',
      errors: { token: 'Error/Missing application key.' },
      response: [],
    });
    for (const body of [
      refused,
      answer({ end: '2026-12-06T10:00:00+00:00' }),
      answer({ end: 'soon', active: true }),
      answer({ end: 20261206, active: true }),
      answer(null),
      '{"response": {}}',
      'not json',
    ]) {
      expect(parseApiFootballSubscription(body), body).toBeNull();
    }
  });
});
