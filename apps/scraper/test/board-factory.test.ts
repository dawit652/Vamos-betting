import { setPissbettEvents } from '@vamos/db';
import { afterEach, describe, expect, it } from 'vitest';
import { readPissbettBoard } from '../src/tasks/pissbett';
import { createHarness, KICKOFF, SETUP_TIMEOUT, TEST_TIMEOUT, type Harness } from './helpers';

/**
 * The market factory on board-only matches (owner's request of 16 Nov 2026: about 500 options per
 * match): with SCRAPER_FACTORY_MARKETS=on a board event also gets the factory's markets, priced from
 * the expected goals that explain the board's own 1X2 and goal line. Shown on a mr-p-only match
 * (Hulusport's, where this was first tested, was removed on 11 Dec 2026). Everything is SYNTHETIC.
 */

const MRP = 'http://mrp.test:8083';
const actor = { system: 'test' };
const HOUR = 3_600_000;

let h: Harness;
afterEach(async () => {
  await h?.close();
}, SETUP_TIMEOUT);

const market = (code: string, prices: Record<string, number>, handicap = '') => ({
  key: `${code}|${handicap}|`,
  code,
  handicap,
  param: '',
  blocked: 0,
  prices: Object.entries(prices).map(([c, rate]) => ({ code: c, rate, blocked: 0 })),
});

/**
 * A fake mr-p: the menu, then one snapshot of a match in a league of its own; `snapshot` adds a new
 * one (`totals: false` leaves out its over/under), sent now.
 */
function fakeMrp(now: () => Date) {
  const messages: Array<{ seq: number; at: string; socket: string; data?: unknown }> = [];
  const push = (data: unknown) =>
    messages.push({
      seq: messages.length + 1,
      at: now().toISOString(),
      socket: 'wss://ws.test/uws-player',
      data,
    });
  push({
    menu: {},
    sports: [{ id: 50, name: 'Football' }],
    countries: [{ id: 99, name: 'Somewhereland' }],
    leagues: [{ id: 77, name: 'Somewhere League', country: { id: 99 }, sport: { id: 50 } }],
  });
  const snapshot = (opts: { totals?: boolean } = {}) =>
    push({
      action: 'subscribeToTopEvents',
      serverSentAt: now().getTime(),
      teams: [
        { id: 1, name: 'Nobody United' },
        { id: 2, name: 'Nowhere Town' },
      ],
      events: [
        {
          id: 2281710,
          isLive: 0,
          blocked: 0,
          startDate: KICKOFF.getTime() / 1000,
          sport: { id: 50 },
          country: { id: 99 },
          league: { id: 77 },
          team1: { id: 1 },
          team2: { id: 2 },
          markets: [
            market('1x2', { '1': 2.1, X: 3.3, '2': 3.4 }),
            ...(opts.totals === false ? [] : [market('OU', { Over: 1.95, Under: 1.85 }, '2.5')]),
            market('BTS', { Yes: 1.8, No: 1.95 }),
          ],
        },
      ],
    });
  snapshot();
  const fetchImpl = async (url: string) => {
    const since = Number(new URL(url).searchParams.get('since') ?? 0);
    return new Response(
      JSON.stringify({
        route: 'direct',
        sessionId: 7,
        reset: false,
        oldest: 1,
        next: messages.length + 1,
        gap: false,
        more: false,
        messages: messages.filter((m) => m.seq >= since),
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  };
  return { fetchImpl, snapshot };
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
      WHERE e.feed_provider = 'pissbett'`,
  );
  const row = rows[0]!;
  return {
    markets: Number(row.markets),
    open: Number(row.open),
    selections: Number(row.selections),
    factoryOpen: Number(row.factory_open),
  };
}

/** A harness two days before the kickoff (the factory's markets come within 72 hours of it). */
async function harness(factoryMarkets: boolean) {
  h = await createHarness({ factoryMarkets, pissbettUrl: MRP });
  h.advance(KICKOFF.getTime() - 48 * HOUR - h.now().getTime());
  await h.ctx.db.transaction((tx) => setPissbettEvents(tx, { enabled: true }, actor));
  return fakeMrp(() => h.now());
}

describe('the market factory on board-only matches', () => {
  it(
    'adds about 500 options priced from the board, and suspends them without a goal line',
    async () => {
      const mrp = await harness(true);
      const first = await readPissbettBoard(h.ctx, mrp.fetchImpl);
      expect(first.boardEvents?.created).toBe(1);
      const listed = await counts();
      expect(listed.markets).toBeGreaterThan(100);
      expect(listed.selections).toBeGreaterThanOrEqual(500);
      expect(listed.open).toBe(listed.markets);

      // Every price is a real price with our rules: above 1.00 and an integer milli.
      const { rows: bad } = await h.pool.query(
        `SELECT s.id FROM selections s JOIN markets m ON m.id = s.market_id
           JOIN events e ON e.id = m.event_id
          WHERE e.feed_provider = 'pissbett' AND (s.odds_milli <= 1000 OR s.odds_milli IS NULL)`,
      );
      expect(bad).toEqual([]);

      // Without a goal line the board's prices cannot be explained: the factory's markets close.
      h.advance(10 * 60_000);
      mrp.snapshot({ totals: false });
      await readPissbettBoard(h.ctx, mrp.fetchImpl);
      const closed = await counts();
      expect(closed.factoryOpen).toBe(0);
      expect(closed.markets).toBe(listed.markets);

      // The goal line is back: they re-open.
      h.advance(10 * 60_000);
      mrp.snapshot();
      await readPissbettBoard(h.ctx, mrp.fetchImpl);
      expect((await counts()).factoryOpen).toBe(listed.factoryOpen);
    },
    TEST_TIMEOUT,
  );

  it(
    'adds none while SCRAPER_FACTORY_MARKETS is off',
    async () => {
      const mrp = await harness(false);
      await readPissbettBoard(h.ctx, mrp.fetchImpl);
      expect(await counts()).toMatchObject({ markets: 3, open: 3 });
    },
    TEST_TIMEOUT,
  );
});
