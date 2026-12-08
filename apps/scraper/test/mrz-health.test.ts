import { describe, expect, it } from 'vitest';
import { mrzStaleReason } from '../src/tasks/narobet';

/**
 * mr-z's own reason for not reading lately (the body of its 503 /api/health), as Service health,
 * the Telegram alert and the agent key show it (owner, 8 Dec 2026): short, no address and no
 * board's name.
 */
describe('mrzStaleReason', () => {
  it("gives mr-z's circuit breaker: why the site refused it, how often and until when", () => {
    expect(
      mrzStaleReason({
        ok: false,
        lastPoll: { at: '2026-12-07T23:32:34.283Z' },
        breaker: {
          reason:
            'HTTP 403 for /sports/fixtures?status=ALL&limit=500&page=1&date=2026-12-08&sportSlug=football',
          at: '2026-12-08T07:20:00.000Z',
          until: '2026-12-08T09:20:00.000Z',
          backoffMs: 7_200_000,
          refusals: 6,
        },
      }),
    ).toBe(
      'mr-z has not read its board lately: the site refused it (HTTP 403 for /sports/fixtures?status=ALL&limit=500&page=1&date=2026-12-08&sportSlug=football), 6 times in a row; it waits until 09:20 UTC before asking again',
    );
    expect(
      mrzStaleReason({
        breaker: {
          reason: 'HTTP 429 (Cloudflare challenge) for /x',
          until: '2026-12-08T08:31:19Z',
          refusals: 1,
        },
      }),
    ).toBe(
      'mr-z has not read its board lately: the site refused it (HTTP 429 (Cloudflare challenge) for /x); it waits until 08:31 UTC before asking again',
    );
  });

  it("gives its last cycle's error, without an address", () => {
    expect(
      mrzStaleReason({
        lastError: {
          at: '2026-12-08T00:00:00Z',
          message: 'fetch failed https://narobet.bet/api/x',
        },
      }),
    ).toBe('mr-z has not read its board lately: its last cycle failed: fetch failed');
  });

  it('else its last finished read and why it stopped early (mr-z before 8 Dec)', () => {
    expect(
      mrzStaleReason({
        ok: false,
        lastPoll: {
          at: '2026-12-07T23:32:34.283Z',
          stopped: 'Narobet refused (HTTP 429); no request until 2026-12-08T00:02:34.283Z',
        },
      }),
    ).toBe(
      'mr-z has not read its board lately (last read 23:32 UTC, stopped early: the site refused (HTTP 429); no request until 00:02 UTC)',
    );
    expect(mrzStaleReason({ lastPoll: { at: '2026-12-07T23:32:34.283Z', stopped: null } })).toBe(
      'mr-z has not read its board lately (last read 23:32 UTC)',
    );
  });

  it('falls back to the plain line for anything else', () => {
    for (const body of [null, 'x', [], {}, { lastPoll: { at: 5 } }]) {
      expect(mrzStaleReason(body)).toBe('mr-z has not read its board lately');
    }
  });
});
