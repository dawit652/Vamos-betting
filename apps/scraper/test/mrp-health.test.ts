import { describe, expect, it } from 'vitest';
import { proxyHealthProblem } from '../src/lib/board-proxy';

/**
 * Why mr-p cannot serve pissbett1's board (its GET /health), as Service health, the Telegram alert
 * and the agent key show it: besides the reasons it shares with mr-z1, its sports feed (every match,
 * one snapshot every 2 minutes; mr-p's deploy/README.md) and its page's socket can go quiet.
 */
const mrp = (body: unknown) => proxyHealthProblem('mr-p', body);
const stale = (feed: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  status: 'degraded',
  upstream: { circuit: 'closed', backoff: { state: 'open' } },
  feed: { state: 'stale', ...feed },
  ...extra,
});

describe('proxyHealthProblem for mr-p', () => {
  it('is fine while mr-p is ready, whatever its feed says', () => {
    expect(mrp({ status: 'ready', feed: { state: 'retrying' } })).toBeNull();
  });

  it('a feed with no snapshot for a while: how long, and what went wrong, without an address', () => {
    expect(mrp(stale({ lastOkSecAgo: 720, lastError: { message: 'no answer within 30s' } }))).toBe(
      'mr-p has had no snapshot of every match for 12 min (no answer within 30s)',
    );
    expect(
      mrp(
        stale({
          lastOkSecAgo: null,
          lastError: { message: 'socket wss://sp.pissbett1.com/uws-player sent no menu' },
        }),
      ),
    ).toBe('mr-p has had no snapshot of every match yet (socket sent no menu)');
    expect(mrp(stale({ lastOkSecAgo: 20 }))).toBe(
      'mr-p has had no snapshot of every match for 1 min',
    );
  });

  it("the page's socket bringing nothing", () => {
    expect(
      mrp({
        status: 'degraded',
        upstream: { circuit: 'closed' },
        feed: { state: 'ok' },
        session: { websocket: { stale: true } },
      }),
    ).toBe("mr-p is getting no data from the site's socket; it is renewing its session");
  });

  it('a refusal pause, an open circuit or benched proxies come first: they hold the feed back too', () => {
    expect(
      mrp(
        stale(
          { lastOkSecAgo: 900 },
          { upstream: { circuit: 'closed', backoff: { state: 'paused' } } },
        ),
      ),
    ).toBe('mr-p is held back: the site refused it (HTTP 403 or 429); its calls are backing off');
    expect(
      mrp(
        stale(
          { lastOkSecAgo: 900 },
          {
            upstream: {
              circuit: 'open',
              failuresInARow: 5,
              lastError: { message: 'upstream timed out' },
            },
          },
        ),
      ),
    ).toBe(
      'mr-p is held back: the site failed (upstream timed out), 5 times in a row; it asks again',
    );
    expect(mrp(stale({ lastOkSecAgo: 900 }, { proxies: { fallbackToDirect: true } }))).toBe(
      'mr-p is held back: every proxy is benched, calls go direct',
    );
  });

  it('a degraded answer with no feed or socket reason still reads as a refusal (as before)', () => {
    expect(
      mrp({ status: 'degraded', upstream: { circuit: 'closed' }, feed: { state: 'ok' } }),
    ).toBe('mr-p is held back: the site refused it (HTTP 403 or 429); its calls are backing off');
  });
});
