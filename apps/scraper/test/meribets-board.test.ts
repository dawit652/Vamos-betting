import {
  latestBoardOdds,
  setBoardPricing,
  setMeribetsEvents,
  setPissbettEvents,
  upsertBoardOdds,
} from '@vamos/db';
import { apiFootballFixturesUrl } from '@vamos/scraper';
import { afterEach, describe, expect, it } from 'vitest';
import { sweepMeribetsEvents, sweepRetiredBoardEvents } from '../src/pipeline/board-events';
import { priceEvent } from '../src/pipeline/event-pricing';
import { promoteFixtures } from '../src/pipeline/promote-fixtures';
import { readMrrResults, runBoardResults } from '../src/tasks/board-results';
import {
  meribetsReadWanted,
  newMeribetsReaderState,
  readMeribetsBoard,
} from '../src/tasks/meribets';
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
 * meribets' prices through the owner's mr-r proxy (docs/plans/mr-r-board.md): its feed of the best
 * leagues (`/api/top`, whole once, then only what changed) is linked to our events by their teams, as
 * board `meribets`; the pricing step uses it only while `meribets_pricing` is on. Everything is
 * SYNTHETIC.
 */

const MRR = 'http://mrr.test:8084';
const actor = { system: 'test' };

let h: Harness;
afterEach(async () => {
  await h?.close();
}, SETUP_TIMEOUT);

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await h.pool.query<T>(sql, params)).rows;

async function createdEvent(secrets?: Record<string, string>): Promise<string> {
  h = await createHarness({
    meribetsUrl: MRR,
    pissbettUrl: 'http://mrp.test:8083',
    ...(secrets === undefined ? {} : { secrets }),
  });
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

const sel = (name: string, price: number) => ({ id: name, typeId: '1', name, price, open: true });
const markets = (home: string, away: string) => [
  {
    id: 9715498,
    name: 'Match Result',
    lines: [
      { line: null, main: true, selections: [sel('W1', 1.95), sel('Draw', 3.4), sel('W2', 4.0)] },
    ],
  },
  {
    id: 9715500,
    name: 'Total Goals',
    lines: [
      { line: 2.5, main: true, selections: [sel('Over (2.5)', 1.85), sel('Under (2.5)', 1.95)] },
    ],
  },
  {
    id: 9715508,
    name: 'Both Teams To Score',
    lines: [{ line: null, main: true, selections: [sel('Yes', 1.7), sel('No', 2.05)] }],
  },
  {
    id: 97110046,
    name: 'Asian Handicap',
    lines: [
      // -1.5: a line handicapSignsAgree can check against the 1X2 (the home win at 1.95).
      {
        line: -1.5,
        main: true,
        selections: [sel(`${home} (-1.5)`, 3.2), sel(`${away} (+1.5)`, 1.35)],
      },
    ],
  },
];

/**
 * mr-r's feed: our match (Arsenal v Chelsea) and one in a league we do not list (`theirsAs` renames
 * that one; `everyRead`: it is in every read, as a change, not only in the whole first one).
 */
function serveMrr(
  oddsAt: Date,
  theirsAs?: { home: string; away: string; league: string },
  everyRead = false,
) {
  const seen: string[] = [];
  const match = (
    id: number,
    home: string,
    away: string,
    leagueId: number,
    league: string,
    country: string,
  ) => ({
    id,
    sportId: 6046,
    sport: 'Football',
    leagueId,
    league,
    countryId: leagueId * 10,
    country,
    homeId: id * 10 + 1,
    home,
    awayId: id * 10 + 2,
    away,
    kickoff: KICKOFF.toISOString(),
    oddsAt: oddsAt.toISOString(),
    markets: markets(home, away),
  });
  const ours = match(31000001, 'Arsenal', 'Chelsea', 538, 'Premier League', 'England');
  const theirs = match(
    31000002,
    theirsAs?.home ?? 'Nobody United',
    theirsAs?.away ?? 'Nowhere Town',
    9001,
    theirsAs?.league ?? 'Super League',
    'Kenya',
  );
  let next = 100;
  const fetchImpl = async (url: string) => {
    seen.push(url);
    const since = new URL(url).searchParams.get('since');
    next += 1;
    return new Response(
      JSON.stringify({
        updatedAt: oddsAt.toISOString(),
        stale: false,
        next,
        reset: false,
        total: 2,
        offset: 0,
        more: false,
        // The whole feed first; after that only what changed (here: nothing).
        removed: [],
        matches: since === null ? [ours, theirs] : everyRead ? [theirs] : [],
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  };
  return { fetchImpl, seen };
}

describe('meribets odds through mr-r', () => {
  it(
    'stores the feed as board meribets, linked to our event by its teams; the next read asks for what changed',
    async () => {
      const eventId = await createdEvent();
      const { fetchImpl, seen } = serveMrr(new Date(h.now().getTime() - 2 * MINUTE));
      const summary = await readMeribetsBoard(h.ctx, fetchImpl);
      expect(summary).toMatchObject({
        matches: 2,
        linked: 1,
        unresolved: 1,
        skipped: 0,
        unnamed: 0,
        pages: 1,
        stale: false,
      });
      const board = await latestBoardOdds(h.ctx.db, {
        eventId,
        now: h.now(),
        maxAgeMs: 30 * MINUTE,
        board: 'meribets',
      });
      expect(board?.sourceKey).toBe('meribets:31000001');
      expect(board?.markets.map((m) => `${m.type}:${m.line ?? ''}`)).toEqual([
        '1x2:',
        'ou:2.5',
        'btts:',
        'ah:-1.5',
      ]);
      const stored = await rows<{ source_key: string; board: string; event_id: string | null }>(
        `SELECT source_key, board, event_id FROM scrape_board_odds ORDER BY source_key`,
      );
      expect(stored).toEqual([
        { source_key: 'meribets:31000001', board: 'meribets', event_id: eventId },
        { source_key: 'meribets:31000002', board: 'meribets', event_id: null },
      ]);
      // The second read asks only for what changed, and still has both matches.
      expect((await readMeribetsBoard(h.ctx, fetchImpl)).matches).toBe(2);
      expect(seen).toEqual([`${MRR}/api/top?sport=6046`, `${MRR}/api/top?sport=6046&since=101`]);
    },
    TEST_TIMEOUT,
  );

  it(
    'a failed read throws and stores nothing',
    async () => {
      await createdEvent();
      await expect(
        readMeribetsBoard(
          h.ctx,
          async () =>
            new Response(JSON.stringify({ error: 'meribets.com refused' }), { status: 503 }),
        ),
      ).rejects.toThrow('mr-r: HTTP 503: the site refused');
      await expect(
        readMeribetsBoard(h.ctx, async () => new Response(JSON.stringify({ matches: [] }))),
      ).rejects.toThrow('not its feed');
      expect(await h.count(`SELECT count(*) AS n FROM scrape_board_odds`)).toBe(0);
    },
    TEST_TIMEOUT,
  );

  it(
    'prices: meribets over the markets we price while its switch is on and its prices fresh',
    async () => {
      const eventId = await createdEvent();
      const { fetchImpl } = serveMrr(new Date(h.now().getTime() - 2 * MINUTE));
      await readMeribetsBoard(h.ctx, fetchImpl);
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
      expect(await meribetsReadWanted(h.ctx)).toBe(false);

      await h.ctx.db.transaction((tx) => setBoardPricing(tx, 'meribets', true, actor));
      expect(await meribetsReadWanted(h.ctx)).toBe(true);
      const on = await priceEvent(h.ctx.db, input);
      expect(on.board?.name).toBe('meribets');
      expect(on.markets.map((m) => `${m.type}:${m.line ?? ''}`)).toEqual(
        off.markets.map((m) => `${m.type}:${m.line ?? ''}`),
      );

      // Prices older than their limit: our own prices again.
      await h.pool.query(`UPDATE scrape_board_odds SET prices_at = prices_at - interval '6 hours'`);
      expect((await priceEvent(h.ctx.db, input)).board).toBeUndefined();
    },
    TEST_TIMEOUT,
  );

  it(
    'mr-r-only matches: a league we do not list becomes a match of its own while meribets_events is on; unchanged prices are not re-priced; stale prices suspend it',
    async () => {
      await createdEvent();
      const { fetchImpl } = serveMrr(new Date(h.now().getTime() - 2 * MINUTE));
      // Off (the default): nothing listed.
      expect((await readMeribetsBoard(h.ctx, fetchImpl)).boardEvents?.created).toBe(0);
      expect(
        await h.count(`SELECT count(*) AS n FROM events WHERE feed_provider = 'meribets'`),
      ).toBe(0);

      await h.ctx.db.transaction((tx) => setMeribetsEvents(tx, { enabled: true }, actor));
      const again = serveMrr(new Date(h.now().getTime() - 2 * MINUTE));
      const summary = await readMeribetsBoard(h.ctx, again.fetchImpl);
      // 31000001 is our own match (priced by boardRule), 31000002 is in Kenya's Super League.
      expect(summary.boardEvents).toMatchObject({ created: 1 });
      const listed = await rows<{ feed_ref: string; slug: string; open: number }>(
        `SELECT e.feed_ref, c.slug,
                (SELECT count(*)::int FROM markets m WHERE m.event_id = e.id AND m.status = 'open') AS open
           FROM events e JOIN competitions c ON c.id = e.competition_id
          WHERE e.feed_provider = 'meribets'`,
      );
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ feed_ref: '31000002' });
      expect(listed[0]!.slug.startsWith('mb-')).toBe(true);
      expect(listed[0]!.open).toBeGreaterThanOrEqual(3);

      // The same prices again: left as they are.
      expect((await readMeribetsBoard(h.ctx, again.fetchImpl)).boardEvents).toMatchObject({
        created: 0,
        unchanged: 1,
      });

      // Fresh: the sweep leaves it open; stale: it suspends its markets.
      expect(await sweepMeribetsEvents(h.ctx, h.now())).toBe(0);
      await h.pool.query(`UPDATE scrape_board_odds SET prices_at = prices_at - interval '6 hours'`);
      expect(await sweepMeribetsEvents(h.ctx, h.now())).toBe(1);
    },
    TEST_TIMEOUT,
  );

  it(
    'simulated matches (SRL, owner 14 Dec 2026: no score source) are never listed; one listed before is suspended',
    async () => {
      await createdEvent();
      await h.ctx.db.transaction((tx) => setMeribetsEvents(tx, { enabled: true }, actor));
      const oddsAt = new Date(h.now().getTime() - 2 * MINUTE);
      const srl = serveMrr(oddsAt, {
        home: 'Hull City SRL',
        away: 'Tottenham Hotspur SRL',
        league: 'England Premier League SRL',
      });
      expect(
        (await readMeribetsBoard(h.ctx, srl.fetchImpl, newMeribetsReaderState())).boardEvents,
      ).toMatchObject({ created: 0 });
      expect(
        await h.count(`SELECT count(*) AS n FROM events WHERE feed_provider = 'meribets'`),
      ).toBe(0);

      // Listed while its league was not named so; the board renames it: closed for betting.
      const state = newMeribetsReaderState();
      const plain = serveMrr(oddsAt);
      expect((await readMeribetsBoard(h.ctx, plain.fetchImpl, state)).boardEvents).toMatchObject({
        created: 1,
      });
      const open = `SELECT count(*) AS n FROM markets m JOIN events e ON e.id = m.event_id
                     WHERE e.feed_provider = 'meribets' AND m.status = 'open'`;
      expect(await h.count(open)).toBeGreaterThanOrEqual(3);
      const renamed = serveMrr(
        new Date(h.now().getTime() - MINUTE),
        { home: 'Nobody United', away: 'Nowhere Town', league: 'Super League SRL' },
        true,
      );
      await readMeribetsBoard(h.ctx, renamed.fetchImpl, state); // the whole feed (renamed)
      await readMeribetsBoard(h.ctx, renamed.fetchImpl, state); // a change: still simulated
      expect(await h.count(open)).toBe(0);
    },
    TEST_TIMEOUT,
  );

  it(
    'a removed board (mr-z) prices nothing any more: its upcoming matches are suspended',
    async () => {
      await createdEvent();
      await h.ctx.db.transaction((tx) => setMeribetsEvents(tx, { enabled: true }, actor));
      const { fetchImpl } = serveMrr(new Date(h.now().getTime() - 2 * MINUTE));
      expect((await readMeribetsBoard(h.ctx, fetchImpl)).boardEvents?.created).toBe(1);
      // The same match as if mr-z had listed it before 13 Dec 2026, its markets still open.
      await h.pool.query(
        `UPDATE events SET feed_provider = 'narobet' WHERE feed_provider = 'meribets'`,
      );
      const open = `SELECT count(*) AS n FROM markets m JOIN events e ON e.id = m.event_id
                     WHERE e.feed_provider = 'narobet' AND m.status = 'open'`;
      expect(await h.count(open)).toBeGreaterThan(0);
      expect(await sweepRetiredBoardEvents(h.ctx, h.now())).toBe(1);
      expect(await h.count(open)).toBe(0);
      expect(await sweepRetiredBoardEvents(h.ctx, h.now())).toBe(0);
    },
    TEST_TIMEOUT,
  );

  it(
    'one match on both boards: mr-r leaves mr-p its event while mr-p is on, fresh and no worse, and takes it over once mr-p is switched off or stale',
    async () => {
      await createdEvent();
      await h.ctx.db.transaction(async (tx) => {
        await setMeribetsEvents(tx, { enabled: true }, actor);
        await setPissbettEvents(tx, { enabled: true }, actor);
      });
      const { fetchImpl } = serveMrr(new Date(h.now().getTime() - 2 * MINUTE));
      expect((await readMeribetsBoard(h.ctx, fetchImpl)).boardEvents?.created).toBe(1);
      // Make it mr-p's event (as if mr-p had listed it first), mr-p quoting the same markets, fresh.
      await h.pool.query(
        `UPDATE events SET feed_provider = 'pissbett', feed_ref = '8002' WHERE feed_provider = 'meribets'`,
      );
      const [mrr] = await rows<{ markets: unknown[]; home_team_id: string; away_team_id: string }>(
        `SELECT markets, home_team_id, away_team_id FROM scrape_board_odds WHERE source_key = 'meribets:31000002'`,
      );
      const mrp = (pricesAt: Date) =>
        h.ctx.db.transaction((tx) =>
          upsertBoardOdds(tx, [
            {
              sourceKey: 'pissbett:8002',
              board: 'pissbett',
              competitionRaw: 'Kenya - Super League',
              homeRaw: 'Nobody United',
              awayRaw: 'Nowhere Town',
              kickoff: KICKOFF,
              homeTeamId: null,
              awayTeamId: null,
              eventId: null,
              markets: mrr!.markets as never,
              pricesAt,
              observedAt: h.now(),
              fixtureId: null,
            },
          ]),
        );
      await mrp(new Date(h.now().getTime() - MINUTE));
      const owner = async () =>
        (
          await rows<{ feed_provider: string; feed_ref: string }>(
            `SELECT feed_provider, feed_ref FROM events WHERE feed_provider IN ('pissbett', 'meribets')`,
          )
        )[0];

      // mr-p on, fresh, as many markets: the event stays mr-p's (never a second copy).
      expect((await readMeribetsBoard(h.ctx, fetchImpl)).boardEvents).toMatchObject({
        created: 0,
        takenOver: 0,
      });
      expect(await owner()).toEqual({ feed_provider: 'pissbett', feed_ref: '8002' });

      // mr-p switched off: mr-r takes it over and prices it.
      await h.ctx.db.transaction((tx) => setPissbettEvents(tx, { enabled: false }, actor));
      expect((await readMeribetsBoard(h.ctx, fetchImpl)).boardEvents).toMatchObject({
        created: 0,
        takenOver: 1,
      });
      expect(await owner()).toEqual({ feed_provider: 'meribets', feed_ref: '31000002' });
      expect(
        await h.count(`SELECT count(*) AS n FROM markets m JOIN events e ON e.id = m.event_id
                        WHERE e.feed_provider = 'meribets' AND m.status = 'open'`),
      ).toBeGreaterThanOrEqual(3);

      // Back to mr-p, switched on again but with stale prices: mr-r takes it over again.
      await h.pool.query(
        `UPDATE events SET feed_provider = 'pissbett', feed_ref = '8002' WHERE feed_provider = 'meribets'`,
      );
      await h.ctx.db.transaction((tx) => setPissbettEvents(tx, { enabled: true }, actor));
      await mrp(new Date(h.now().getTime() - 6 * 60 * MINUTE));
      expect((await readMeribetsBoard(h.ctx, fetchImpl)).boardEvents?.takenOver).toBe(1);
      expect(await owner()).toEqual({ feed_provider: 'meribets', feed_ref: '31000002' });
    },
    TEST_TIMEOUT,
  );

  it(
    "results: an mr-r-only match settles on API-Football's score 10 minutes after it stood, found by names and kickoff",
    async () => {
      await createdEvent({ SCRAPER_SECRET_API_FOOTBALL: 'test-api-football-key' });
      await h.ctx.db.transaction((tx) => setMeribetsEvents(tx, { enabled: true }, actor));
      const { fetchImpl } = serveMrr(new Date(h.now().getTime() - 2 * MINUTE));
      expect((await readMeribetsBoard(h.ctx, fetchImpl)).boardEvents?.created).toBe(1);
      h.at(new Date(KICKOFF.getTime() + 2 * 3_600_000 + MINUTE));
      h.serve(
        apiFootballFixturesUrl(KICKOFF.toISOString().slice(0, 10)),
        JSON.stringify({
          errors: [],
          response: [
            {
              fixture: { id: 4401, date: KICKOFF.toISOString(), status: { short: 'FT' } },
              league: { name: 'Super League', country: 'Kenya' },
              teams: { home: { name: 'Nobody United' }, away: { name: 'Nowhere Town' } },
              goals: { home: 2, away: 1 },
              score: { halftime: { home: 1, away: 0 }, fulltime: { home: 2, away: 1 } },
            },
          ],
        }),
      );
      // Neither board has a score for it (yet).
      const read = async () => ({ finished: [], notPlayed: [] });
      const noMrr = async () => new Map();
      expect(await runBoardResults(h.ctx, {}, read, noMrr)).toMatchObject({
        pending: 1,
        matched: 1,
        confirming: 1,
      });
      h.advance(11 * MINUTE);
      expect((await runBoardResults(h.ctx, {}, read, noMrr)).applied).toBe(1);
      expect(
        await rows(
          `SELECT status, score_home, score_away FROM events WHERE feed_provider = 'meribets'`,
        ),
      ).toEqual([{ status: 'finished', score_home: 2, score_away: 1 }]);
    },
    TEST_TIMEOUT,
  );

  it(
    'R21: no half-time score anywhere: the half-time markets nobody bet on are void and the match settles',
    async () => {
      await createdEvent({ SCRAPER_SECRET_API_FOOTBALL: 'test-api-football-key' });
      await h.ctx.db.transaction((tx) => setMeribetsEvents(tx, { enabled: true }, actor));
      const { fetchImpl } = serveMrr(new Date(h.now().getTime() - 2 * MINUTE));
      expect((await readMeribetsBoard(h.ctx, fetchImpl)).boardEvents?.created).toBe(1);
      // A half-time 1X2 on the match, which nobody bet on.
      await h.pool.query(
        `WITH m AS (INSERT INTO markets (event_id, type, key)
                      SELECT id, 'ht_1x2', 'ht_1x2' FROM events WHERE feed_provider = 'meribets'
                      RETURNING id)
         INSERT INTO selections (market_id, code, odds_milli)
         SELECT m.id, c.code, 3000 FROM m, (VALUES ('1'), ('X'), ('2')) AS c(code)`,
      );
      h.at(new Date(KICKOFF.getTime() + 2 * 3_600_000 + MINUTE));
      // API-Football has the full time only (lower leagues often have no half-time score).
      h.serve(
        apiFootballFixturesUrl(KICKOFF.toISOString().slice(0, 10)),
        JSON.stringify({
          errors: [],
          response: [
            {
              fixture: { id: 4402, date: KICKOFF.toISOString(), status: { short: 'FT' } },
              league: { name: 'Super League', country: 'Kenya' },
              teams: { home: { name: 'Nobody United' }, away: { name: 'Nowhere Town' } },
              goals: { home: 2, away: 1 },
              score: { halftime: { home: null, away: null }, fulltime: { home: 2, away: 1 } },
            },
          ],
        }),
      );
      const read = async () => ({ finished: [], notPlayed: [] });
      const noMrr = async () => new Map();
      expect((await runBoardResults(h.ctx, {}, read, noMrr)).confirming).toBe(1);
      h.advance(11 * MINUTE);
      expect((await runBoardResults(h.ctx, {}, read, noMrr)).applied).toBe(1);
      expect(
        await rows(
          `SELECT e.status, e.score_home, e.score_away, m.status AS ht_market
             FROM events e JOIN markets m ON m.event_id = e.id AND m.type = 'ht_1x2'
            WHERE e.feed_provider = 'meribets'`,
        ),
      ).toEqual([{ status: 'finished', score_home: 2, score_away: 1, ht_market: 'void' }]);
    },
    TEST_TIMEOUT,
  );

  it(
    "results without API-Football (its subscription ends): an mr-r-only match settles on mr-r's own score, its two halves, 10 minutes after it stood",
    async () => {
      await createdEvent();
      await h.ctx.db.transaction((tx) => setMeribetsEvents(tx, { enabled: true }, actor));
      const { fetchImpl } = serveMrr(new Date(h.now().getTime() - 2 * MINUTE));
      expect((await readMeribetsBoard(h.ctx, fetchImpl)).boardEvents?.created).toBe(1);
      h.at(new Date(KICKOFF.getTime() + 2 * 3_600_000 + MINUTE));
      // mr-r's /api/results: our match 31000002 ended 3:1 (1H 1:0, 2H 2:1); PEN is goals in play.
      const seen: string[] = [];
      const results = async (url: string) => {
        seen.push(url);
        return new Response(
          JSON.stringify({
            next: 7,
            reset: false,
            more: false,
            results: [
              {
                id: 31000002,
                sportId: 6046,
                league: 'Super League',
                home: 'Nobody United',
                away: 'Nowhere Town',
                kickoff: KICKOFF.toISOString(),
                score: '3:1',
                periods: { '1H': '1:0', '2H': '2:1', PEN: '0:1' },
                period: 'FT',
              },
            ],
          }),
        );
      };
      const mrr = () => readMrrResults(h.ctx, results);
      const noMrp = async () => ({ finished: [], notPlayed: [] });
      expect(await runBoardResults(h.ctx, { apiFootball: false }, noMrp, mrr)).toMatchObject({
        pending: 1,
        matched: 0,
        mrr: 1,
        confirming: 1,
        applied: 0,
      });
      expect(seen[0]).toBe(`${MRR}/api/results?sport=6046&limit=5000`);
      h.advance(9 * MINUTE);
      expect((await runBoardResults(h.ctx, { apiFootball: false }, noMrp, mrr)).applied).toBe(0);
      h.advance(2 * MINUTE);
      expect(await runBoardResults(h.ctx, { apiFootball: false }, noMrp, mrr)).toMatchObject({
        applied: 1,
        appliedFromMrr: 1,
      });
      // Read on from its cursor.
      expect(seen.at(-1)).toBe(`${MRR}/api/results?sport=6046&limit=5000&since=7`);
      expect(
        await rows(
          `SELECT status, score_home, score_away FROM events WHERE feed_provider = 'meribets'`,
        ),
      ).toEqual([{ status: 'finished', score_home: 3, score_away: 1 }]);
    },
    TEST_TIMEOUT,
  );

  it(
    'results of a match both boards list: the same score from mr-p and mr-r settles in 5 minutes, different scores go to a person',
    async () => {
      await createdEvent();
      await h.ctx.db.transaction((tx) => setMeribetsEvents(tx, { enabled: true }, actor));
      const { fetchImpl } = serveMrr(new Date(h.now().getTime() - 2 * MINUTE));
      expect((await readMeribetsBoard(h.ctx, fetchImpl)).boardEvents?.created).toBe(1);
      h.at(new Date(KICKOFF.getTime() + 2 * 3_600_000 + MINUTE));
      const mrr = (home: number) => async () =>
        new Map([
          [
            '31000002',
            {
              id: '31000002',
              kickoff: KICKOFF,
              leagueId: null,
              league: 'Super League',
              team1Id: null,
              team2Id: null,
              home: 'Nobody United',
              away: 'Nowhere Town',
              fullTime: { home, away: 0 },
              halfTime: { home: 1, away: 0 },
              minutes: { home: [], away: [] },
              confirmed: true,
            },
          ],
        ]);
      // mr-p's finished match of the same pairing (its own id, its own names), 2:0.
      const mrp = async () => ({
        notPlayed: [],
        finished: [
          {
            id: '8002',
            kickoff: KICKOFF,
            leagueId: 53,
            league: 'Super League',
            team1Id: 3,
            team2Id: 4,
            home: 'Nobody United',
            away: 'Nowhere Town',
            fullTime: { home: 2, away: 0 },
            halfTime: { home: 1, away: 0 },
            minutes: { home: ['10', '60'], away: [] },
            confirmed: true,
          },
        ],
      });
      const pass = { apiFootball: false };
      // Different scores (mr-r 3:0, mr-p 2:0): a person.
      expect(await runBoardResults(h.ctx, pass, mrp, mrr(3))).toMatchObject({
        held: 1,
        confirming: 0,
      });
      // The same score: settles 5 minutes after it stood.
      expect(await runBoardResults(h.ctx, pass, mrp, mrr(2))).toMatchObject({ confirming: 1 });
      h.advance(4 * MINUTE);
      expect((await runBoardResults(h.ctx, pass, mrp, mrr(2))).applied).toBe(0);
      h.advance(2 * MINUTE);
      expect((await runBoardResults(h.ctx, pass, mrp, mrr(2))).applied).toBe(1);
      expect(
        await rows(
          `SELECT status, score_home, score_away FROM events WHERE feed_provider = 'meribets'`,
        ),
      ).toEqual([{ status: 'finished', score_home: 2, score_away: 0 }]);
    },
    TEST_TIMEOUT,
  );
});
