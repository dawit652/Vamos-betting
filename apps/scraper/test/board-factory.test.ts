import { setHulusportPricing } from '@vamos/db';
import { afterEach, describe, expect, it } from 'vitest';
import { hulusportReadEveryMs } from '../src/tasks/hulusport';
import { createHarness, KICKOFF, SETUP_TIMEOUT, TEST_TIMEOUT, type Harness } from './helpers';
import { fakeHuluApi, fakeHuluReader, type FakeMatch } from './hulu-api';

/**
 * The market factory on Hulusport-only matches (owner's request of 16 Nov 2026: about 500 options
 * per match): with SCRAPER_FACTORY_MARKETS=on a board event also gets the factory's markets, priced
 * from the expected goals that explain the board's own 1X2 and goal line.
 */

const actor = { system: 'test' };

let h: Harness;
afterEach(async () => {
  await h?.close();
}, SETUP_TIMEOUT);

/** A board match in a league of its own; `totals: false` leaves out its over/under. */
function board(opts: { totals?: boolean } = {}): FakeMatch[] {
  return [
    {
      id: 2281710,
      home: 'Nobody United',
      away: 'Nowhere Town',
      kickoff: KICKOFF,
      league: { id: 99, name: 'Somewhere League', country: 'Somewhereland' },
      markets: [
        { type: '1x2', prices: { 1: 2.1, X: 3.3, 2: 3.4 } },
        ...(opts.totals === false
          ? []
          : [{ type: 'ou' as const, line: '2.5', prices: { over: 1.95, under: 1.85 } }]),
        { type: 'btts', prices: { yes: 1.8, no: 1.95 } },
      ],
    },
  ];
}

async function counts() {
  const { rows } = await h.pool.query<{
    markets: string;
    open: string;
    selections: string;
    factory_open: string;
  }>(
    `SELECT count(DISTINCT m.id) AS markets,
            count(DISTINCT m.id) FILTER (WHERE m.status = 'open') AS open,
            count(s.id) AS selections,
            count(DISTINCT m.id) FILTER (
              WHERE m.status = 'open' AND m.type NOT IN ('1x2', 'ou', 'btts')
            ) AS factory_open
       FROM events e JOIN markets m ON m.event_id = e.id JOIN selections s ON s.market_id = m.id
      WHERE e.feed_provider = 'hulusport'`,
  );
  const row = rows[0]!;
  return {
    markets: Number(row.markets),
    open: Number(row.open),
    selections: Number(row.selections),
    factoryOpen: Number(row.factory_open),
  };
}

describe('the market factory on Hulusport-only matches', () => {
  it(
    'adds about 500 options priced from the board, and suspends them without a goal line',
    async () => {
      h = await createHarness({ factoryMarkets: true });
      await h.ctx.db.transaction((tx) => setHulusportPricing(tx, true, actor));
      const api = fakeHuluApi(board());
      const reader = fakeHuluReader(h.ctx, api);
      const first = await reader.read();
      expect(first.boardEvents.created).toBe(1);
      const listed = await counts();
      expect(listed.markets).toBeGreaterThan(100);
      expect(listed.selections).toBeGreaterThanOrEqual(500);
      expect(listed.open).toBe(listed.markets);

      // Every price is a real price with our rules: above 1.00 and an integer milli.
      const { rows: bad } = await h.pool.query(
        `SELECT s.id FROM selections s JOIN markets m ON m.id = s.market_id
           JOIN events e ON e.id = m.event_id
          WHERE e.feed_provider = 'hulusport' AND (s.odds_milli <= 1000 OR s.odds_milli IS NULL)`,
      );
      expect(bad).toEqual([]);

      // Without a goal line the board's prices cannot be explained: the factory's markets close.
      h.advance(hulusportReadEveryMs(KICKOFF, h.now()));
      api.setMatches(board({ totals: false }));
      await reader.read();
      const closed = await counts();
      expect(closed.factoryOpen).toBe(0);
      expect(closed.markets).toBe(listed.markets);

      // The goal line is back: they re-open.
      h.advance(hulusportReadEveryMs(KICKOFF, h.now()));
      api.setMatches(board());
      await reader.read();
      expect((await counts()).factoryOpen).toBe(listed.factoryOpen);
    },
    TEST_TIMEOUT,
  );

  it(
    'adds none while SCRAPER_FACTORY_MARKETS is off',
    async () => {
      h = await createHarness({ factoryMarkets: false });
      await h.ctx.db.transaction((tx) => setHulusportPricing(tx, true, actor));
      await fakeHuluReader(h.ctx, fakeHuluApi(board())).read();
      expect(await counts()).toMatchObject({ markets: 3, open: 3 });
    },
    TEST_TIMEOUT,
  );
});
