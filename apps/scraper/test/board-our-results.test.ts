import { upsertBoardOdds, type BoardName } from '@vamos/db';
import type { PissbettFinished } from '@vamos/scraper';
import { afterEach, describe, expect, it } from 'vitest';
import { promoteFixtures } from '../src/pipeline/promote-fixtures';
import { promoteResults } from '../src/pipeline/promote-results';
import { readMrpResults, runBoardResults } from '../src/tasks/board-results';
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
 * The boards' final scores of our own matches (owner, 13 Dec 2026: "use board results for our
 * leagues too"; docs/scraper.md R17): a board row linked to one of our events gives the board's id
 * of the match; its confirmed score becomes an observation of the board's result source, and the
 * result rules settle the event (one board alone after 10 minutes, both agreeing after 5, different
 * scores for a person). Everything is SYNTHETIC.
 */

const MRP = 'http://mrp.test:8083';
const MRR = 'http://mrr.test:8084';

let h: Harness;
afterEach(async () => {
  await h?.close();
}, SETUP_TIMEOUT);

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await h.pool.query<T>(sql, params)).rows;

/** Our match Arsenal v Chelsea (two sources agree on it), two hours and a minute after kickoff. */
async function ourEvent(): Promise<{ id: string; home: string; away: string }> {
  h = await createHarness({ pissbettUrl: MRP, meribetsUrl: MRR });
  h.serve(URL_A, ofDoc([ARSENAL_CHELSEA_OF]));
  h.serve(URL_B, jsonDoc([ARSENAL_CHELSEA_JSON]));
  await h.run('src-a');
  await h.run('src-b');
  expect((await promoteFixtures(h.ctx)).created).toBe(1);
  const [event] = await rows<{ id: string; home: string; away: string }>(
    `SELECT id, home_team_id AS home, away_team_id AS away FROM events WHERE feed_provider = 'scraped'`,
  );
  h.at(new Date(KICKOFF.getTime() + 2 * 60 * MINUTE + MINUTE));
  return event!;
}

/** A board's row of our match, linked to the event (as its reader links it). */
async function link(
  board: BoardName,
  ref: string,
  event: { id: string; home: string; away: string },
  swapped = false,
) {
  await h.ctx.db.transaction((tx) =>
    upsertBoardOdds(tx, [
      {
        sourceKey: `${board}:${ref}`,
        board,
        competitionRaw: 'England - Premier League',
        homeRaw: swapped ? 'Chelsea' : 'Arsenal',
        awayRaw: swapped ? 'Arsenal' : 'Chelsea',
        kickoff: KICKOFF,
        homeTeamId: swapped ? event.away : event.home,
        awayTeamId: swapped ? event.home : event.away,
        eventId: event.id,
        markets: [],
        pricesAt: KICKOFF,
        observedAt: KICKOFF,
        fixtureId: null,
      },
    ]),
  );
}

/** A fake mr-p: finished-events by kickoff range, page by page. */
function serveFinished(list: Array<{ id: number; ft: [number, number]; ht: [number, number] }>) {
  const events = list.map((m) => ({
    id: m.id,
    name: null,
    team1: { id: 1, logo: null, name: 'Arsenal' },
    team2: { id: 2, logo: null, name: 'Chelsea' },
    unix: KICKOFF.getTime() / 1000,
    sport: { id: 50, name: 'Football' },
    country: { id: 47, name: 'England' },
    league: { id: 52, name: 'Premier League' },
    data: { score: { FT: m.ft, HT: m.ht }, ongoing: false, finalize: 1 },
  }));
  return async (url: string) => {
    const q = new URL(new URL(url).searchParams.get('endpoint') ?? '', 'http://pb.test')
      .searchParams;
    const n = (k: string) => Number(q.get(k));
    const inRange = events.filter((e) => e.unix >= n('from') && e.unix <= n('to'));
    return new Response(
      JSON.stringify({
        events: inRange.slice(n('offset'), n('offset') + n('limit')),
        count: inRange.length,
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  };
}

/** mr-r's confirmed final score of its match `id` (its two halves). */
const mrrResult = (id: string, ft: [number, number], ht: [number, number]): PissbettFinished => ({
  id,
  kickoff: KICKOFF,
  leagueId: null,
  league: 'Premier League',
  team1Id: null,
  team2Id: null,
  home: 'Arsenal',
  away: 'Chelsea',
  fullTime: { home: ft[0], away: ft[1] },
  halfTime: { home: ht[0], away: ht[1] },
  minutes: { home: [], away: [] },
  confirmed: true,
});

function pass(
  mrp: ReturnType<typeof serveFinished> | null,
  mrr: Map<string, PissbettFinished> | null,
) {
  return runBoardResults(
    h.ctx,
    { apiFootball: false },
    (refs) => (mrp === null ? Promise.resolve(null) : readMrpResults(h.ctx, refs, mrp)),
    async () => mrr,
  );
}

const ourStatus = async () =>
  (
    await rows<{ status: string; score_home: number | null; score_away: number | null }>(
      `SELECT status, score_home, score_away FROM events WHERE feed_provider = 'scraped'`,
    )
  )[0];

describe("the boards' scores of our matches (R17)", () => {
  it(
    'mr-p alone: its confirmed score is recorded and settles our match after 10 minutes',
    async () => {
      const event = await ourEvent();
      await link('pissbett', '8001', event);
      const mrp = serveFinished([{ id: 8001, ft: [2, 0], ht: [1, 0] }]);

      expect((await pass(mrp, null)).ours).toMatchObject({
        listed: 1,
        recorded: { pissbett: 1, meribets: 0 },
      });
      expect(
        await rows(
          `SELECT source_id, status, score, score_basis FROM scrape_observations
            WHERE source_id LIKE 'board-%'`,
        ),
      ).toEqual([
        {
          source_id: 'board-mrp-results',
          status: 'finished',
          score: { home: 2, away: 0, htHome: 1, htAway: 0 },
          score_basis: 'regular_time',
        },
      ]);
      expect((await promoteResults(h.ctx)).applied).toBe(0);
      h.advance(9 * MINUTE);
      await pass(mrp, null);
      expect((await promoteResults(h.ctx)).applied).toBe(0);
      h.advance(2 * MINUTE);
      await pass(mrp, null);
      expect((await promoteResults(h.ctx)).applied).toBe(1);
      expect(await ourStatus()).toEqual({ status: 'finished', score_home: 2, score_away: 0 });
      // Resulted: no longer asked about.
      expect((await pass(mrp, null)).ours).toBeUndefined();
    },
    TEST_TIMEOUT,
  );

  it(
    'mr-p and mr-r agreeing settle after 5 minutes; different scores wait for a person',
    async () => {
      const event = await ourEvent();
      await link('pissbett', '8001', event);
      await link('meribets', '9001', event);
      const mrp = serveFinished([{ id: 8001, ft: [2, 0], ht: [1, 0] }]);
      const mrr = new Map([['9001', mrrResult('9001', [2, 0], [1, 0])]]);

      expect((await pass(mrp, mrr)).ours).toMatchObject({
        recorded: { pissbett: 1, meribets: 1 },
      });
      h.advance(4 * MINUTE);
      expect((await promoteResults(h.ctx)).applied).toBe(0);
      h.advance(2 * MINUTE);
      expect((await promoteResults(h.ctx)).applied).toBe(1);
      expect(await ourStatus()).toEqual({ status: 'finished', score_home: 2, score_away: 0 });
    },
    TEST_TIMEOUT,
  );

  it(
    'different scores are held; a board listing the teams the other way round is not asked',
    async () => {
      const event = await ourEvent();
      await link('pissbett', '8001', event);
      await link('meribets', '9001', event);
      await link('meribets', '9002', event, true);
      const mrp = serveFinished([{ id: 8001, ft: [2, 0], ht: [1, 0] }]);
      const mrr = new Map([
        ['9001', mrrResult('9001', [1, 1], [1, 0])],
        ['9002', mrrResult('9002', [0, 2], [0, 1])],
      ]);

      expect((await pass(mrp, mrr)).ours).toMatchObject({
        listed: 2,
        recorded: { pissbett: 1, meribets: 1 },
      });
      h.advance(30 * MINUTE);
      await pass(mrp, mrr);
      const summary = await promoteResults(h.ctx);
      expect(summary).toMatchObject({ applied: 0, held: 1 });
      expect((await ourStatus())!.status).toBe('scheduled');
    },
    TEST_TIMEOUT,
  );

  it(
    'the first pass makes each configured board its source, switched on; switched off it writes nothing',
    async () => {
      const event = await ourEvent();
      const mrp = serveFinished([{ id: 8001, ft: [2, 0], ht: [1, 0] }]);
      // Nothing listed yet: the pass makes the sources of the boards configured here, switched on.
      await pass(mrp, null);
      expect(
        await rows(`SELECT id, adapter, upstream, enabled FROM scrape_sources
          WHERE adapter = 'board' ORDER BY id`),
      ).toEqual([
        { id: 'board-mrp-results', adapter: 'board', upstream: 'pissbett', enabled: true },
        { id: 'board-mrr-results', adapter: 'board', upstream: 'meribets', enabled: true },
      ]);
      // A person switches mr-p's off: it stays off, and nothing is written.
      await h.pool.query(
        `UPDATE scrape_sources SET enabled = false WHERE id = 'board-mrp-results'`,
      );
      await link('pissbett', '8001', event);
      await pass(mrp, null);
      await pass(mrp, null);
      expect(
        await h.count(
          `SELECT count(*) AS n FROM scrape_sources WHERE enabled AND adapter = 'board'`,
        ),
      ).toBe(1);
      expect(
        await h.count(
          `SELECT count(*) AS n FROM scrape_observations WHERE source_id LIKE 'board-%'`,
        ),
      ).toBe(0);
    },
    TEST_TIMEOUT,
  );
});
