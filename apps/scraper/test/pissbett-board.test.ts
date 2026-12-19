import {
  latestBoardOdds,
  setBoardPricing,
  setCompetitionPolicy,
  setPissbettEvents,
  upsertBoardOdds,
} from '@vamos/db';
import { apiFootballFixturesByIdsUrl, apiFootballFixturesUrl } from '@vamos/scraper';
import { afterEach, describe, expect, it } from 'vitest';
import { sweepPissbettEvents } from '../src/pipeline/board-events';
import { betterBoard, priceEvent } from '../src/pipeline/event-pricing';
import { promoteFixtures } from '../src/pipeline/promote-fixtures';
import { readMrpResults, runBoardResults, runNarobetResults } from '../src/tasks/board-results';
import {
  newPissbettReaderState,
  pissbettReadWanted,
  readPissbettBoard,
} from '../src/tasks/pissbett';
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

async function createdEvent(secrets?: Record<string, string>): Promise<string> {
  h = await createHarness({ pissbettUrl: MRP, ...(secrets === undefined ? {} : { secrets }) });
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

/**
 * mr-p's messages: the menu, then a snapshot of two top events (ours, and an unknown one). `names`
 * renames pissbett1's teams by id (1 Arsenal, 2 Chelsea, 5 Liverpool); `more` adds matches as
 * [id, team1, team2, kickoff, league] (52 England's Premier League, the default; 54 the Champions
 * League, in "Europe").
 */
function serveMrp(
  sentAt: Date,
  names: Record<number, string> = {},
  more: ReadonlyArray<[number, number, number, Date, number?]> = [],
  /** Fields of an event to replace, by its id (`isLive`, `startDate`, ...). */
  over: Record<number, Record<string, unknown>> = {},
) {
  const seen: string[] = [];
  const event = (
    id: number,
    team1: number,
    team2: number,
    league = 52,
    country = 47,
    kickoff = KICKOFF,
  ) => ({
    id,
    isLive: 0,
    blocked: 0,
    startDate: kickoff.getTime() / 1000,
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
    ...over[id],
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
          { id: 150, name: 'Europe' },
        ],
        leagues: [
          { id: 52, name: 'Premier League', country: { id: 47 }, sport: { id: 50 } },
          { id: 53, name: 'Super League', country: { id: 99 }, sport: { id: 50 } },
          { id: 54, name: 'UEFA Champions League', country: { id: 150 }, sport: { id: 50 } },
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
          { id: 1, name: names[1] ?? 'Arsenal' },
          { id: 2, name: names[2] ?? 'Chelsea' },
          { id: 3, name: 'Nobody United' },
          { id: 4, name: 'Nowhere Town' },
          { id: 5, name: names[5] ?? 'Liverpool' },
        ],
        events: [
          event(8001, 1, 2),
          event(8002, 3, 4, 53, 99),
          ...more.map(([id, team1, team2, kickoff, league = 52]) =>
            event(id, team1, team2, league, league === 54 ? 150 : 47, kickoff),
          ),
        ],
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
    'links a match whose one name does not resolve by its other team (B1), and only when the name is our team',
    async () => {
      const eventId = await createdEvent();
      const sentAt = new Date(h.now().getTime() - 2 * MINUTE);
      const renamed = await readPissbettBoard(
        h.ctx,
        serveMrp(sentAt, { 2: 'Chelsea London' }).fetchImpl,
      );
      expect(renamed).toMatchObject({ matches: 2, linked: 1, unresolved: 2, linkedByOneTeam: 1 });
      const stored = await rows<{ event_id: string | null; home: boolean; away: boolean }>(
        `SELECT event_id, home_team_id IS NOT NULL AS home, away_team_id IS NOT NULL AS away
           FROM scrape_board_odds WHERE source_key = 'pissbett:8001'`,
      );
      // The row takes our event's two teams.
      expect(stored).toEqual([{ event_id: eventId, home: true, away: true }]);

      // Another club in Chelsea's place: not ours, nothing is linked.
      const other = await readPissbettBoard(
        h.ctx,
        serveMrp(new Date(sentAt.getTime() + MINUTE), { 2: 'Nobody Rovers' }).fetchImpl,
        newPissbettReaderState(),
      );
      expect(other).toMatchObject({ linked: 0, linkedByOneTeam: 0 });
      expect(
        await rows(`SELECT event_id FROM scrape_board_odds WHERE source_key = 'pissbett:8001'`),
      ).toEqual([{ event_id: null }]);
    },
    TEST_TIMEOUT,
  );

  it(
    'lists a board match of our league that we do not have as our match (F8), closed; ours stays one event',
    async () => {
      const eventId = await createdEvent();
      const later = new Date(KICKOFF.getTime() + 7 * 24 * 60 * MINUTE);
      const sentAt = new Date(h.now().getTime() - 2 * MINUTE);
      const summary = await readPissbettBoard(
        h.ctx,
        serveMrp(sentAt, {}, [[8003, 5, 1, later]]).fetchImpl,
      );
      // Arsenal v Chelsea (ours, linked) and Liverpool v Arsenal (not ours yet); 8002 is no league of ours.
      expect(summary.ourFixtures).toEqual({ linked: 1, unlinked: 1, changed: 2 });
      expect(
        await rows(
          `SELECT id, adapter, upstream, enabled, config FROM scrape_sources WHERE id = 'board-mrp-fixtures'`,
        ),
      ).toEqual([
        {
          id: 'board-mrp-fixtures',
          adapter: 'board',
          upstream: 'pissbett',
          enabled: true,
          config: { mode: 'events' },
        },
      ]);
      const [ours] = await rows<{ competition_id: string }>(
        `SELECT competition_id FROM events WHERE id = $1`,
        [eventId],
      );
      const [obs] = await rows<{
        competition_id: string;
        home_team_id: string;
        away_team_id: string;
      }>(
        `SELECT competition_id, home_team_id, away_team_id FROM scrape_observations
          WHERE source_id = 'board-mrp-fixtures' AND source_key = 'pissbett:8003'`,
      );
      // Our competition: the one of the league's match we list (Arsenal v Chelsea).
      expect(obs?.competition_id).toBe(ours?.competition_id);

      expect((await promoteFixtures(h.ctx)).created).toBe(1);
      const created = await rows(
        `SELECT competition_id, home_team_id, away_team_id, start_time, betting_open FROM events
          WHERE feed_provider = 'scraped' AND id <> $1`,
        [eventId],
      );
      expect(created).toEqual([
        {
          competition_id: obs!.competition_id,
          home_team_id: obs!.home_team_id,
          away_team_id: obs!.away_team_id,
          start_time: later,
          betting_open: false,
        },
      ]);

      // At most every 10 minutes; and nothing while its source is switched off.
      expect((await readPissbettBoard(h.ctx, serveMrp(sentAt).fetchImpl)).ourFixtures).toBe(
        undefined,
      );
      h.advance(11 * MINUTE);
      await h.pool.query(
        `UPDATE scrape_sources SET enabled = false WHERE id = 'board-mrp-fixtures'`,
      );
      const off = await readPissbettBoard(
        h.ctx,
        serveMrp(new Date(h.now().getTime() - MINUTE)).fetchImpl,
        newPissbettReaderState(),
      );
      expect(off.ourFixtures).toBe(undefined);
    },
    TEST_TIMEOUT,
  );

  it(
    'lists a Champions League match no match of ours links, by the bare name of the competition (F8), only while it is enabled',
    async () => {
      await createdEvent();
      const [ucl] = await rows<{ id: string }>(
        `SELECT id FROM competitions WHERE slug = 'uefa-champions-league'`,
      );
      const later = new Date(KICKOFF.getTime() + 10 * 24 * 60 * MINUTE);
      const ucl8004 = () =>
        rows(
          `SELECT competition_id FROM scrape_observations
            WHERE source_id = 'board-mrp-fixtures' AND source_key = 'pissbett:8004'`,
        );

      // Not enabled with us: the competition is not taken by its name, the match states nothing.
      const off = await readPissbettBoard(
        h.ctx,
        serveMrp(new Date(h.now().getTime() - 2 * MINUTE), {}, [[8004, 5, 2, later, 54]]).fetchImpl,
      );
      expect(off.ourFixtures).toMatchObject({ linked: 1, unlinked: 0 });
      expect(await ucl8004()).toEqual([]);

      // Enabled: "Europe - UEFA Champions League" is our Champions League by its bare name.
      await h.ctx.db.transaction((tx) =>
        setCompetitionPolicy(tx, ucl!.id, { enabled: true }, actor),
      );
      h.advance(11 * MINUTE);
      const on = await readPissbettBoard(
        h.ctx,
        serveMrp(new Date(h.now().getTime() - MINUTE), {}, [[8004, 5, 2, later, 54]]).fetchImpl,
        newPissbettReaderState(),
      );
      expect(on.ourFixtures).toMatchObject({ linked: 1, unlinked: 1 });
      expect(await ucl8004()).toEqual([{ competition_id: ucl!.id }]);
      expect((await promoteFixtures(h.ctx)).created).toBe(1);
      expect(
        await h.count(
          `SELECT count(*) AS n FROM events WHERE feed_provider = 'scraped' AND competition_id = $1`,
          [ucl!.id],
        ),
      ).toBe(1);
    },
    TEST_TIMEOUT,
  );

  it(
    "a board's own match of a league that becomes ours keeps its prices and never becomes ours as well",
    async () => {
      await createdEvent();
      await h.ctx.db.transaction((tx) => setPissbettEvents(tx, { enabled: true }, actor));
      const [ucl] = await rows<{ id: string }>(
        `SELECT id FROM competitions WHERE slug = 'uefa-champions-league'`,
      );
      const later = new Date(KICKOFF.getTime() + 10 * 24 * 60 * MINUTE);
      // Two clubs we do not know, in the Champions League while we keep it switched off: mr-p's own.
      const first = await readPissbettBoard(
        h.ctx,
        serveMrp(new Date(h.now().getTime() - 2 * MINUTE), {}, [[8006, 3, 4, later, 54]]).fetchImpl,
      );
      expect(first.boardEvents).toMatchObject({ created: 2 }); // and Kenya's 8002, as before
      const boardEvent = await rows<{ id: string }>(
        `SELECT id FROM events WHERE feed_provider = 'pissbett' AND feed_ref = '8006'`,
      );
      expect(boardEvent).toHaveLength(1);

      // The competition is switched on: the league is ours by its name now.
      await h.ctx.db.transaction((tx) =>
        setCompetitionPolicy(tx, ucl!.id, { enabled: true }, actor),
      );
      h.advance(11 * MINUTE);
      const second = await readPissbettBoard(
        h.ctx,
        serveMrp(new Date(h.now().getTime() - MINUTE), {}, [[8006, 3, 4, later, 54]]).fetchImpl,
        newPissbettReaderState(),
      );
      // mr-p keeps pricing its own match (it is not skipped as a league of ours)...
      expect(second.boardEvents).toMatchObject({ updated: 2, skipped: 0 });
      // ...and it does not become a match of ours as well: one match, one event.
      expect(
        await rows(`SELECT id FROM scrape_observations WHERE source_key = 'pissbett:8006'`),
      ).toEqual([]);
      expect((await promoteFixtures(h.ctx)).created).toBe(0);
      expect(
        await h.count(
          `SELECT count(*) AS n FROM events WHERE feed_provider = 'scraped' AND competition_id = $1`,
          [ucl!.id],
        ),
      ).toBe(0);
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
      // mr-r quotes only the 1X2 of the same match (fresher): mr-p quotes more, and wins.
      await h.ctx.db.transaction((tx) =>
        upsertBoardOdds(tx, [
          {
            sourceKey: 'meribets:9001',
            board: 'meribets',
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
        await setBoardPricing(tx, 'meribets', true, actor);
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

describe('mr-p-only results (R16)', () => {
  const KEY = 'test-api-football-key';
  const day = KICKOFF.toISOString().slice(0, 10);
  const unix = KICKOFF.getTime() / 1000;

  /** pissbett1's finished match (finished-events' shape), confirmed unless said otherwise. */
  const finished = (id: number, ft: [number, number], ht: [number, number], over = {}) => ({
    id,
    name: null,
    team1: { id: 3, logo: null, name: 'Nobody United' },
    team2: { id: 4, logo: null, name: 'Nowhere Town' },
    unix,
    sport: { id: 50, name: 'Football' },
    country: { id: 99, name: 'Kenya' },
    league: { id: 53, name: 'Super League' },
    data: { score: { FT: ft, HT: ht }, ongoing: false, finalize: 1 },
    ...over,
  });

  /** A fake mr-p: /api/fetch?endpoint= answers finished-events by kickoff range, page by page. */
  function serveFinished(list: Array<ReturnType<typeof finished>>) {
    const seen: string[] = [];
    const fetchImpl = async (url: string) => {
      seen.push(url);
      const q = new URL(new URL(url).searchParams.get('endpoint') ?? '', 'http://pb.test')
        .searchParams;
      const n = (k: string) => Number(q.get(k));
      const inRange = list.filter((e) => e.unix >= n('from') && e.unix <= n('to'));
      const offset = n('offset');
      return new Response(
        JSON.stringify({
          events: inRange.slice(offset, offset + n('limit')),
          count: inRange.length,
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    };
    return { fetchImpl, seen };
  }

  /** Our match plus the mr-p-only match 8002 (Nobody United v Nowhere Town), two hours on. */
  async function listedMrpOnly() {
    await createdEvent({ SCRAPER_SECRET_API_FOOTBALL: KEY });
    await h.ctx.db.transaction((tx) => setPissbettEvents(tx, { enabled: true }, actor));
    const { fetchImpl } = serveMrp(new Date(h.now().getTime() - 2 * MINUTE));
    expect((await readPissbettBoard(h.ctx, fetchImpl)).boardEvents?.created).toBe(1);
    h.at(new Date(KICKOFF.getTime() + 2 * 3_600_000 + MINUTE));
  }

  const apiFootballDay = (response: unknown[]) =>
    h.serve(apiFootballFixturesUrl(day), JSON.stringify({ errors: [], response }));
  const afFixture = (home: number, away: number) => ({
    fixture: { id: 4401, date: KICKOFF.toISOString(), status: { short: 'FT' } },
    league: { name: 'Super League', country: 'Kenya' },
    teams: { home: { name: 'Nobody United' }, away: { name: 'Nowhere Town' } },
    goals: { home, away },
    score: { halftime: { home: 1, away: 0 }, fulltime: { home, away } },
  });
  const mrpOnly = () =>
    rows<{ status: string; score_home: number | null; score_away: number | null }>(
      `SELECT status, score_home, score_away FROM events WHERE feed_provider = 'pissbett'`,
    );

  it(
    "a match API-Football does not have settles on pissbett1's confirmed score after 10 minutes",
    async () => {
      await listedMrpOnly();
      apiFootballDay([]);
      const mrp = serveFinished([finished(8002, [2, 0], [1, 0])]);
      const read = (refs: Parameters<typeof readMrpResults>[1]) =>
        readMrpResults(h.ctx, refs, mrp.fetchImpl);

      expect(await runBoardResults(h.ctx, {}, read)).toMatchObject({
        pending: 1,
        matched: 0,
        mrp: 1,
        confirming: 1,
        applied: 0,
      });
      expect(mrp.seen[0]).toContain(`${MRP}/api/fetch?endpoint=`);
      h.advance(9 * MINUTE);
      expect((await runBoardResults(h.ctx, {}, read)).applied).toBe(0);
      h.advance(2 * MINUTE);
      expect(await runBoardResults(h.ctx, {}, read)).toMatchObject({
        applied: 1,
        appliedFromMrp: 1,
      });
      expect(await mrpOnly()).toEqual([{ status: 'finished', score_home: 2, score_away: 0 }]);
      const [audit] = await rows<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_log WHERE action = 'scrape.board.result_applied'`,
      );
      expect(audit?.metadata).toMatchObject({ source: 'mr-p', mrp: 'alone', mrpId: '8002' });
    },
    TEST_TIMEOUT,
  );

  it(
    'waits for an unconfirmed score; a person for an early kickoff or a disagreement; agreement settles in 5 minutes',
    async () => {
      await listedMrpOnly();
      const pass = (list: Array<ReturnType<typeof finished>>) =>
        runBoardResults(h.ctx, {}, (refs) =>
          readMrpResults(h.ctx, refs, serveFinished(list).fetchImpl),
        );
      apiFootballDay([]);
      // Not confirmed by pissbett1, no confirmed copy, nothing against it: it waits to stand 2 hours
      // (owner, 13 Dec 2026: the system settles by itself).
      expect(
        await pass([
          finished(8002, [2, 0], [1, 0], {
            data: { score: { FT: [2, 0], HT: [1, 0] }, ongoing: false, finalize: 0 },
          }),
        ]),
      ).toMatchObject({ mrp: 0, confirming: 1, applied: 0, held: 0 });
      // It kicked off an hour before the time we showed: a person.
      expect(await pass([finished(8002, [2, 0], [1, 0], { unix: unix - 3600 })])).toMatchObject({
        mrp: 1,
        held: 1,
        confirming: 0,
      });
      // API-Football has it: 1-1 against pissbett1's 2-0 is overruled (R27): API-Football's 1-1
      // waits its 20 minutes (the next test follows it to the end).
      apiFootballDay([afFixture(1, 1)]);
      expect(await pass([finished(8002, [2, 0], [1, 0])])).toMatchObject({
        matched: 1,
        held: 0,
        confirming: 1,
      });
      // The same score: two sources, 5 minutes.
      apiFootballDay([afFixture(2, 0)]);
      expect(await pass([finished(8002, [2, 0], [1, 0])])).toMatchObject({ confirming: 1 });
      h.advance(6 * MINUTE);
      expect(await pass([finished(8002, [2, 0], [1, 0])])).toMatchObject({
        applied: 1,
        appliedFromMrp: 0,
      });
      expect(await mrpOnly()).toEqual([{ status: 'finished', score_home: 2, score_away: 0 }]);
    },
    TEST_TIMEOUT,
  );

  /** API-Football's fixture of 8002 reported postponed (PST: no score). */
  const afPostponed = () => ({
    ...afFixture(0, 0),
    fixture: { id: 4401, date: KICKOFF.toISOString(), status: { short: 'PST' } },
    goals: { home: null, away: null },
    score: { halftime: { home: null, away: null }, fulltime: { home: null, away: null } },
  });

  it(
    'R26: API-Football still says postponed 5 hours after kickoff and no board has a score: void',
    async () => {
      await listedMrpOnly();
      apiFootballDay([afPostponed()]);
      const pass = (list: Array<ReturnType<typeof finished>> = []) =>
        runBoardResults(h.ctx, {}, (refs) =>
          readMrpResults(h.ctx, refs, serveFinished(list).fetchImpl),
        );
      // Before 5 hours nothing happens.
      h.at(new Date(KICKOFF.getTime() + 5 * 3_600_000 - MINUTE));
      expect(await pass()).toMatchObject({ matched: 1, postponedVoided: 0, held: 0, applied: 0 });
      expect(await mrpOnly()).toEqual([
        { status: 'scheduled', score_home: null, score_away: null },
      ]);
      // A board with a score of it (pissbett1 2-0): never voided, a person decides.
      h.at(new Date(KICKOFF.getTime() + 5 * 3_600_000));
      expect(await pass([finished(8002, [2, 0], [1, 0])])).toMatchObject({
        postponedVoided: 0,
        held: 1,
      });
      // No board score: voided as postponed, every market void.
      expect(await pass()).toMatchObject({ postponedVoided: 1, applied: 0 });
      expect(await mrpOnly()).toEqual([
        { status: 'postponed', score_home: null, score_away: null },
      ]);
      const statuses = await rows<{ status: string }>(
        `SELECT DISTINCT m.status FROM markets m JOIN events e ON e.id = m.event_id
          WHERE e.feed_provider = 'pissbett'`,
      );
      expect(statuses).toEqual([{ status: 'void' }]);
      const [audit] = await rows<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_log WHERE action = 'scrape.board.postponed_voided'`,
      );
      expect(audit?.metadata).toMatchObject({
        rule: 'R26',
        feedProvider: 'pissbett',
        feedRef: '8002',
        fixtureId: 4401,
        status: 'PST',
        openBets: 0,
      });
      // Done once: the next pass has nothing pending.
      expect(await pass()).toMatchObject({ pending: 0, postponedVoided: 0 });
    },
    TEST_TIMEOUT,
  );

  it(
    'R26 for a Narobet match: API-Football (by fixture id) still says postponed 5 hours after kickoff: void',
    async () => {
      await listedMrpOnly();
      // The same match as a Narobet one: its board row carries API-Football's fixture id.
      await h.pool.query(
        `UPDATE events SET feed_provider = 'narobet' WHERE feed_provider = 'pissbett'`,
      );
      await h.pool.query(
        `UPDATE scrape_board_odds SET source_key = 'narobet:8002', board = 'narobet', fixture_id = 4401
          WHERE source_key = 'pissbett:8002'`,
      );
      h.serve(
        apiFootballFixturesByIdsUrl([4401]),
        JSON.stringify({ errors: [], response: [afPostponed()] }),
      );
      const narobet = () =>
        rows<{ status: string }>(`SELECT status FROM events WHERE feed_provider = 'narobet'`);
      h.at(new Date(KICKOFF.getTime() + 5 * 3_600_000 - MINUTE));
      expect(await runNarobetResults(h.ctx)).toMatchObject({ matched: 1, postponedVoided: 0 });
      expect(await narobet()).toEqual([{ status: 'scheduled' }]);
      h.at(new Date(KICKOFF.getTime() + 5 * 3_600_000));
      expect(await runNarobetResults(h.ctx)).toMatchObject({
        matched: 1,
        postponedVoided: 1,
        applied: 0,
      });
      expect(await narobet()).toEqual([{ status: 'postponed' }]);
      const [audit] = await rows<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_log WHERE action = 'scrape.board.postponed_voided'`,
      );
      expect(audit?.metadata).toMatchObject({
        rule: 'R26',
        feedProvider: 'narobet',
        feedRef: '8002',
        fixtureId: 4401,
        status: 'PST',
      });
      expect(await runNarobetResults(h.ctx)).toMatchObject({ pending: 0, postponedVoided: 0 });
    },
    TEST_TIMEOUT,
  );

  /** The harness's context with an owner Telegram chat, so owner alerts are written. */
  const withTelegram = () => ({
    ...h.ctx,
    config: {
      ...h.ctx.config,
      ownerAlerts: { ...h.ctx.config.ownerAlerts, phones: [], telegramChatIds: [1001] },
    },
  });
  const ownerAlerts = async () =>
    (
      await rows<{ payload: { key: string; message: string } }>(
        `SELECT payload FROM outbox_events WHERE type = 'owner.alert' ORDER BY id`,
      )
    ).map((r) => r.payload);

  it(
    "R27: pissbett1's other score is overruled: API-Football's after 20 minutes, the owner told",
    async () => {
      await listedMrpOnly();
      apiFootballDay([afFixture(1, 1)]);
      const pass = () =>
        runBoardResults(withTelegram(), {}, (refs) =>
          readMrpResults(h.ctx, refs, serveFinished([finished(8002, [2, 0], [1, 0])]).fetchImpl),
        );
      expect(await pass()).toMatchObject({ matched: 1, mrp: 1, confirming: 1, held: 0 });
      h.advance(19 * MINUTE);
      expect(await pass()).toMatchObject({ confirming: 1, applied: 0 });
      h.advance(2 * MINUTE);
      expect(await pass()).toMatchObject({ applied: 1, appliedFromMrp: 0, overruled: 1 });
      // Never pissbett1's 2-0: API-Football's 1-1.
      expect(await mrpOnly()).toEqual([{ status: 'finished', score_home: 1, score_away: 1 }]);
      const [audit] = await rows<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_log WHERE action = 'scrape.board.result_applied'`,
      );
      expect(audit?.metadata).toMatchObject({
        source: 'api-football',
        mrp: 'overruled',
        overruled: { home: 2, away: 0 },
        mrpId: '8002',
      });
      const alerts = await ownerAlerts();
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.key).toMatch(/^result_board_overruled\|/);
      expect(alerts[0]!.message).toMatch(
        /^Nobody United v Nowhere Town \(game \d+\) settled 1-1 on API-Football's score; mr-p said 2-0\./,
      );
      // Settled once: nothing pending, no second alert.
      expect(await pass()).toMatchObject({ pending: 0 });
      expect(await ownerAlerts()).toHaveLength(1);
    },
    TEST_TIMEOUT,
  );

  it(
    "R27: a board kickoff 30 minutes off is matched by its teams that day; earlier is for a person, later takes API-Football's kickoff",
    async () => {
      await listedMrpOnly();
      const pass = () =>
        runBoardResults(h.ctx, {}, (refs) =>
          readMrpResults(h.ctx, refs, serveFinished([]).fetchImpl),
        );
      const at = (ms: number) => ({
        ...afFixture(2, 0),
        fixture: { id: 4401, date: new Date(ms).toISOString(), status: { short: 'FT' } },
      });
      // API-Football's kickoff 30 minutes before ours (Maceratese v Termoli, 13 Dec): bets taken
      // after the real kickoff are for a person (late bets are not voided by themselves).
      apiFootballDay([at(KICKOFF.getTime() - 30 * MINUTE)]);
      expect(await pass()).toMatchObject({ matched: 1, held: 1, confirming: 0 });
      // 30 minutes after ours: betting closed before it, so it settles at API-Football's kickoff.
      apiFootballDay([at(KICKOFF.getTime() + 30 * MINUTE)]);
      expect(await pass()).toMatchObject({ matched: 1, held: 0, confirming: 1 });
      h.advance(11 * MINUTE);
      expect(await pass()).toMatchObject({ applied: 1, kickoffsMoved: 1 });
      const [event] = await rows<{ status: string; start_time: Date; score_home: number }>(
        `SELECT status, start_time, score_home FROM events WHERE feed_provider = 'pissbett'`,
      );
      expect(event).toMatchObject({ status: 'finished', score_home: 2 });
      expect(event!.start_time.toISOString()).toBe(
        new Date(KICKOFF.getTime() + 30 * MINUTE).toISOString(),
      );
      const [audit] = await rows<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_log WHERE action = 'scrape.board.result_applied'`,
      );
      expect(audit?.metadata).toMatchObject({
        kickoffMovedFrom: KICKOFF.toISOString(),
        kickoffMovedTo: new Date(KICKOFF.getTime() + 30 * MINUTE).toISOString(),
      });
    },
    TEST_TIMEOUT,
  );

  it(
    'M1: pissbett1 closing the match without a score voids it 5 hours after kickoff (R26), unless it was played',
    async () => {
      await listedMrpOnly();
      // As pissbett1 lists a match it did not play: finalize 1, no FT, HT 0-0, no goal minutes.
      const closed = finished(8002, [0, 0], [0, 0], {
        data: { score: { HT: [0, 0], M1: [], M2: [] }, ongoing: false, finalize: 1 },
      });
      const pass = () =>
        runBoardResults(h.ctx, {}, (refs) =>
          readMrpResults(h.ctx, refs, serveFinished([closed]).fetchImpl),
        );
      // API-Football has it finished: played, nothing is voided (its score settles it).
      apiFootballDay([afFixture(2, 0)]);
      h.at(new Date(KICKOFF.getTime() + 5 * 3_600_000));
      expect(await pass()).toMatchObject({ postponedVoided: 0, confirming: 1 });
      // API-Football without the match: before 5 hours nothing, then void.
      apiFootballDay([]);
      h.at(new Date(KICKOFF.getTime() + 5 * 3_600_000 - MINUTE));
      expect(await pass()).toMatchObject({ postponedVoided: 0, applied: 0 });
      h.at(new Date(KICKOFF.getTime() + 5 * 3_600_000));
      expect(await pass()).toMatchObject({ postponedVoided: 1, applied: 0 });
      expect(await mrpOnly()).toEqual([
        { status: 'postponed', score_home: null, score_away: null },
      ]);
      const [audit] = await rows<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_log WHERE action = 'scrape.board.postponed_voided'`,
      );
      expect(audit?.metadata).toMatchObject({
        rule: 'R26',
        feedRef: '8002',
        fixtureId: null,
        status: null,
        reports: ['board'],
      });
    },
    TEST_TIMEOUT,
  );

  it(
    'M1: a match pissbett1 shows live, or moved earlier at the last minute, closes for betting at once',
    async () => {
      await createdEvent();
      await h.ctx.db.transaction((tx) => setPissbettEvents(tx, { enabled: true }, actor));
      const sent = () => new Date(h.now().getTime() - MINUTE);
      expect(
        (await readPissbettBoard(h.ctx, serveMrp(sent()).fetchImpl, newPissbettReaderState()))
          .boardEvents?.created,
      ).toBe(1);
      const open = async () =>
        (
          await rows<{ n: number }>(
            `SELECT count(*)::int AS n FROM markets m JOIN events e ON e.id = m.event_id
              WHERE e.feed_provider = 'pissbett' AND m.status = 'open'`,
          )
        )[0]!.n;
      expect(await open()).toBeGreaterThan(0);
      // Its kickoff moved to 8 minutes from now, 25 minutes before ours: closed, start kept.
      h.at(new Date(KICKOFF.getTime() - 33 * MINUTE));
      const soon = (h.now().getTime() + 8 * MINUTE) / 1000;
      const moved = await readPissbettBoard(
        h.ctx,
        serveMrp(sent(), {}, [], { 8002: { startDate: soon } }).fetchImpl,
        newPissbettReaderState(),
      );
      expect(moved.closedStarted).toBe(1);
      expect(await open()).toBe(0);
      const [event] = await rows<{ start_time: Date }>(
        `SELECT start_time FROM events WHERE feed_provider = 'pissbett'`,
      );
      expect(event!.start_time.toISOString()).toBe(KICKOFF.toISOString());
      // Listed upcoming at our kickoff again: open again; shown live: closed.
      expect(
        (await readPissbettBoard(h.ctx, serveMrp(sent()).fetchImpl, newPissbettReaderState()))
          .closedStarted,
      ).toBeUndefined();
      expect(await open()).toBeGreaterThan(0);
      const live = await readPissbettBoard(
        h.ctx,
        serveMrp(sent(), {}, [], { 8002: { isLive: 1 } }).fetchImpl,
        newPissbettReaderState(),
      );
      expect(live.closedStarted).toBe(1);
      expect(await open()).toBe(0);
    },
    TEST_TIMEOUT,
  );
});
