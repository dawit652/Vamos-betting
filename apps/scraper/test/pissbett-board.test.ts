import { latestBoardOdds, setBoardPricing, setPissbettEvents, upsertBoardOdds } from '@vamos/db';
import { afterEach, describe, expect, it } from 'vitest';
import { sweepPissbettEvents } from '../src/pipeline/board-events';
import { betterBoard, priceEvent } from '../src/pipeline/event-pricing';
import { promoteFixtures } from '../src/pipeline/promote-fixtures';
import { pissbettReadWanted, readPissbettBoard } from '../src/tasks/pissbett';
import {
  ARSENAL_CHELSEA_JSON,
  ARSENAL_CHELSEA_OF,
  createHarness,
  jsonDoc,
  KICKOFF,
  MINUTE,
  ofDoc,
  SETUP_TIMEOUT,
  TEST_TIMEOUT,
  URL_A,
  URL_B,
  type Harness,
} from './helpers';

/**
 * pissbett1's prices through the owner's mr-p proxy (docs/plans/mr-p-board.md): the latest snapshot
 * of the site's top events is read from mr-p's /api/ws/messages and linked to our events by their
 * teams, as board `pissbett`; the pricing step uses it only while `pissbett_pricing` is on. Everything
 * is SYNTHETIC.
 */

const MRP = 'http://mrp.test:8083';
const actor = { system: 'test' };

let h: Harness;
afterEach(async () => {
  await h?.close();
}, SETUP_TIMEOUT);

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await h.pool.query<T>(sql, params)).rows;

async function createdEvent(): Promise<string> {
  h = await createHarness({ pissbettUrl: MRP });
  h.serve(URL_A, ofDoc([ARSENAL_CHELSEA_OF]));
  h.serve(URL_B, jsonDoc([ARSENAL_CHELSEA_JSON]));
  await h.run('src-a');
  await h.run('src-b');
  expect((await promoteFixtures(h.ctx)).created).toBe(1);
  const [event] = await rows<{ id: string }>(
    `SELECT id FROM events WHERE feed_provider = 'scraped'`,
  );
  return event!.id;
}

const market = (code: string, prices: Record<string, number>, handicap = '') => ({
  key: `${code}|${handicap}|`,
  code,
  handicap,
  param: '',
  blocked: 0,
  prices: Object.entries(prices).map(([c, rate]) => ({ code: c, rate, blocked: 0 })),
});

/** mr-p's messages: the menu, then a snapshot of two top events (ours, and an unknown one). */
function serveMrp(sentAt: Date) {
  const seen: string[] = [];
  const event = (id: number, team1: number, team2: number, league = 52, country = 47) => ({
    id,
    isLive: 0,
    blocked: 0,
    startDate: KICKOFF.getTime() / 1000,
    sport: { id: 50 },
    country: { id: country },
    league: { id: league },
    team1: { id: team1 },
    team2: { id: team2 },
    markets: [
      market('1x2', { '1': 1.95, X: 3.4, '2': 4.0 }),
      market('OU', { Over: 1.85, Under: 1.95 }, '2.5'),
      market('BTS', { Yes: 1.7, No: 2.05 }),
    ],
  });
  const messages = [
    { seq: 1, at: sentAt.toISOString(), socket: 'wss://ws.test/uws-player', event: 'opened' },
    {
      seq: 2,
      at: sentAt.toISOString(),
      socket: 'wss://ws.test/uws-player',
      data: {
        menu: {},
        sports: [{ id: 50, name: 'Football' }],
        countries: [
          { id: 47, name: 'England' },
          { id: 99, name: 'Kenya' },
        ],
        leagues: [
          { id: 52, name: 'Premier League', country: { id: 47 }, sport: { id: 50 } },
          { id: 53, name: 'Super League', country: { id: 99 }, sport: { id: 50 } },
        ],
      },
    },
    {
      seq: 3,
      at: sentAt.toISOString(),
      socket: 'wss://ws.test/uws-player',
      data: {
        action: 'subscribeToTopEvents',
        serverSentAt: sentAt.getTime(),
        teams: [
          { id: 1, name: 'Arsenal' },
          { id: 2, name: 'Chelsea' },
          { id: 3, name: 'Nobody United' },
          { id: 4, name: 'Nowhere Town' },
        ],
        events: [event(8001, 1, 2), event(8002, 3, 4, 53, 99)],
      },
    },
  ];
  const fetchImpl = async (url: string) => {
    seen.push(url);
    const since = Number(new URL(url).searchParams.get('since') ?? 0);
    const fresh = messages.filter((m) => m.seq > since);
    return new Response(
      JSON.stringify({
        route: 'direct',
        sessionId: 7,
        reset: false,
        oldest: 1,
        next: 4,
        gap: false,
        more: false,
        messages: fresh,
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  };
  return { fetchImpl, seen };
}

describe('pissbett1 odds through mr-p', () => {
  it(
    'stores the snapshot as board pissbett, linked to our event by its teams; the next read asks for what is new',
    async () => {
      const eventId = await createdEvent();
      const { fetchImpl, seen } = serveMrp(new Date(h.now().getTime() - 2 * MINUTE));
      const summary = await readPissbettBoard(h.ctx, fetchImpl);
      expect(summary).toMatchObject({
        matches: 2,
        linked: 1,
        unresolved: 1,
        skipped: 0,
        unnamed: 0,
        pages: 1,
      });
      const board = await latestBoardOdds(h.ctx.db, {
        eventId,
        now: h.now(),
        maxAgeMs: 30 * MINUTE,
        board: 'pissbett',
      });
      expect(board?.sourceKey).toBe('pissbett:8001');
      // In pissbett1's own order (the pricing step matches markets by type and line).
      expect(board?.markets.map((m) => `${m.type}:${m.line ?? ''}`)).toEqual([
        '1x2:',
        'ou:2.5',
        'btts:',
      ]);
      const stored = await rows<{ source_key: string; board: string; event_id: string | null }>(
        `SELECT source_key, board, event_id FROM scrape_board_odds ORDER BY source_key`,
      );
      expect(stored).toEqual([
        { source_key: 'pissbett:8001', board: 'pissbett', event_id: eventId },
        { source_key: 'pissbett:8002', board: 'pissbett', event_id: null },
      ]);
      await readPissbettBoard(h.ctx, fetchImpl);
      expect(seen).toEqual([`${MRP}/api/ws/messages`, `${MRP}/api/ws/messages?since=4&session=7`]);
    },
    TEST_TIMEOUT,
  );

  it(
    'a failed read throws and stores nothing',
    async () => {
      await createdEvent();
      await expect(
        readPissbettBoard(
          h.ctx,
          async () => new Response(JSON.stringify({ error: 'proxy busy' }), { status: 503 }),
        ),
      ).rejects.toThrow('mr-p: HTTP 503: proxy busy');
      await expect(
        readPissbettBoard(h.ctx, async () => new Response(JSON.stringify({ messages: [] }))),
      ).rejects.toThrow('not a messages page');
      expect(await h.count(`SELECT count(*) AS n FROM scrape_board_odds`)).toBe(0);
    },
    TEST_TIMEOUT,
  );

  it(
    'prices: pissbett1 over the markets we price while its switch is on and its snapshot fresh',
    async () => {
      const eventId = await createdEvent();
      const { fetchImpl } = serveMrp(new Date(h.now().getTime() - 2 * MINUTE));
      await readPissbettBoard(h.ctx, fetchImpl);
      const calibrated = { attack: 1.1, defence: 0.95, matches: 12 };
      const input = {
        competitionPricingSource: 'model' as const,
        eventId,
        homeRatings: calibrated,
        awayRatings: { ...calibrated, attack: 0.9 },
        minRatingMatches: 1,
        now: h.now(),
      };
      const off = await priceEvent(h.ctx.db, input);
      expect(off.board).toBeUndefined();
      expect(await pissbettReadWanted(h.ctx)).toBe(false);

      await h.ctx.db.transaction((tx) => setBoardPricing(tx, 'pissbett', true, actor));
      expect(await pissbettReadWanted(h.ctx)).toBe(true);
      const on = await priceEvent(h.ctx.db, input);
      expect(on.board?.name).toBe('pissbett');
      expect(on.markets.map((m) => `${m.type}:${m.line ?? ''}`)).toEqual(
        off.markets.map((m) => `${m.type}:${m.line ?? ''}`),
      );

      // A snapshot older than its limit: our own prices again.
      await h.pool.query(`UPDATE scrape_board_odds SET prices_at = prices_at - interval '4 hours'`);
      expect((await priceEvent(h.ctx.db, input)).board).toBeUndefined();
    },
    TEST_TIMEOUT,
  );

  it(
    'mr-p-only matches: a league we do not list becomes a match of its own while pissbett_events is on; stale prices suspend it',
    async () => {
      await createdEvent();
      const { fetchImpl } = serveMrp(new Date(h.now().getTime() - 2 * MINUTE));
      // Off (the default): nothing listed.
      expect((await readPissbettBoard(h.ctx, fetchImpl)).boardEvents?.created).toBe(0);
      expect(
        await h.count(`SELECT count(*) AS n FROM events WHERE feed_provider = 'pissbett'`),
      ).toBe(0);

      await h.ctx.db.transaction((tx) => setPissbettEvents(tx, { enabled: true }, actor));
      const again = serveMrp(new Date(h.now().getTime() - 2 * MINUTE));
      const summary = await readPissbettBoard(h.ctx, again.fetchImpl);
      // 8001 is our own match (priced by boardRule), 8002 is in Kenya's Super League.
      expect(summary.boardEvents).toMatchObject({ created: 1 });
      const listed = await rows<{ feed_ref: string; slug: string; open: number }>(
        `SELECT e.feed_ref, c.slug,
                (SELECT count(*)::int FROM markets m WHERE m.event_id = e.id AND m.status = 'open') AS open
           FROM events e JOIN competitions c ON c.id = e.competition_id
          WHERE e.feed_provider = 'pissbett'`,
      );
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ feed_ref: '8002' });
      expect(listed[0]!.slug.startsWith('pb-')).toBe(true);
      expect(listed[0]!.open).toBeGreaterThanOrEqual(3);

      // Fresh: the sweep leaves it open; stale: it suspends its markets.
      expect(await sweepPissbettEvents(h.ctx, h.now())).toBe(0);
      await h.pool.query(`UPDATE scrape_board_odds SET prices_at = prices_at - interval '4 hours'`);
      expect(await sweepPissbettEvents(h.ctx, h.now())).toBe(1);
    },
    TEST_TIMEOUT,
  );

  it(
    'two boards on one match: the better one (more of our markets, then fresher) wins, whatever the order',
    async () => {
      expect(
        betterBoard({ markets: 3, pricesAt: new Date(0) }, { markets: 1, pricesAt: new Date(9) }),
      ).toBe(true);
      expect(
        betterBoard({ markets: 2, pricesAt: new Date(5) }, { markets: 2, pricesAt: new Date(9) }),
      ).toBe(false);
      expect(
        betterBoard({ markets: 2, pricesAt: new Date(9) }, { markets: 2, pricesAt: new Date(5) }),
      ).toBe(true);

      const eventId = await createdEvent();
      const { fetchImpl } = serveMrp(new Date(h.now().getTime() - 2 * MINUTE));
      await readPissbettBoard(h.ctx, fetchImpl);
      // mr-z quotes only the 1X2 of the same match (fresher): it came first before 11 Dec.
      await h.ctx.db.transaction((tx) =>
        upsertBoardOdds(tx, [
          {
            sourceKey: 'narobet:9001',
            board: 'narobet',
            competitionRaw: 'England - Premier League',
            homeRaw: 'Arsenal',
            awayRaw: 'Chelsea',
            kickoff: KICKOFF,
            homeTeamId: null,
            awayTeamId: null,
            eventId,
            markets: [
              {
                type: '1x2',
                line: null,
                prices: [
                  { code: '1', priceMilli: 2000 },
                  { code: 'X', priceMilli: 3300 },
                  { code: '2', priceMilli: 3900 },
                ],
              },
            ],
            pricesAt: new Date(h.now().getTime() - MINUTE),
            observedAt: h.now(),
            fixtureId: null,
          },
        ]),
      );
      await h.ctx.db.transaction(async (tx) => {
        await setBoardPricing(tx, 'narobet', true, actor);
        await setBoardPricing(tx, 'pissbett', true, actor);
      });
      const calibrated = { attack: 1.1, defence: 0.95, matches: 12 };
      const priced = await priceEvent(h.ctx.db, {
        competitionPricingSource: 'model' as const,
        eventId,
        homeRatings: calibrated,
        awayRatings: { ...calibrated, attack: 0.9 },
        minRatingMatches: 1,
        now: h.now(),
      });
      expect(priced.board?.name).toBe('pissbett');
      expect(priced.board!.markets).toBeGreaterThan(1);
    },
    TEST_TIMEOUT,
  );
});
