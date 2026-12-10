import { describe, expect, it } from 'vitest';
import { mrz1HealthProblem } from '../src/tasks/narobet';

/**
 * Why mr-z1 cannot serve Narobet's data (its GET /health), as Service health, the Telegram alert
 * and the agent key show it (owner, 8 Dec 2026): short, no address and no board's name.
 */
describe('mrz1HealthProblem', () => {
  it('is fine while mr-z1 is ready', () => {
    expect(mrz1HealthProblem({ status: 'ready', upstream: { circuit: 'closed' } })).toBeNull();
  });

  it('gives its circuit breaker: what failed, how often and when it asks again', () => {
    expect(
      mrz1HealthProblem({
        status: 'degraded',
        upstream: {
          circuit: 'open',
          failuresInARow: 5,
          reopensInSec: 125,
          lastError: { message: 'fetch from narobet.bet via direct failed (net::ERR_TIMED_OUT)' },
        },
      }),
    ).toBe(
      'mr-z1 is held back: the site failed (fetch from the site via direct failed (net::ERR_TIMED_OUT)), 5 times in a row; it asks again in 3 min',
    );
  });

  it('a refusal (403 or 429) and benched proxies', () => {
    expect(mrz1HealthProblem({ status: 'degraded', upstream: { circuit: 'closed' } })).toBe(
      'mr-z1 is held back: the site refused it (HTTP 403 or 429); its calls are backing off',
    );
    expect(
      mrz1HealthProblem({
        status: 'degraded',
        upstream: { circuit: 'closed' },
        proxies: { fallbackToDirect: true },
      }),
    ).toBe('mr-z1 is held back: every proxy is benched, calls go direct');
  });

  it('no session yet, or none at all, without an address', () => {
    expect(mrz1HealthProblem({ status: 'warming' })).toBe(
      'mr-z1 is still opening its session with the site',
    );
    expect(
      mrz1HealthProblem({
        status: 'down',
        session: { warmupError: 'navigation to https://narobet.bet/home timed out' },
      }),
    ).toBe('mr-z1 has no session with the site: navigation to timed out');
  });

  it('anything else is not its answer', () => {
    for (const body of [null, 'x', [], {}, { status: 5 }]) {
      expect(mrz1HealthProblem(body)).toBe('mr-z1 health: not its answer');
    }
  });
});
