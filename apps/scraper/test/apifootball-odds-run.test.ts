import { setSourceEnabled, upsertSource } from '@vamos/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, SETUP_TIMEOUT, TEST_TIMEOUT, type Harness } from './helpers';

/**
 * A run of an API-Football odds source (docs/plans/feed-gaps-2026-11-23.md, E2): the fixtures page
 * names the matches, the odds page that follows gives their prices, stored like The Odds API's,
 * resolved to the catalogue. F1-F3 (5 Dec 2026): page 1 gives the page count, the run reads from
 * the last page back until every match to come is read; a league that needs more pages than a run
 * may read raises an alarm.
 */

const HOST = 'v3.football.api-sports.io';
const SECRET = 'SCRAPER_SECRET_API_FOOTBALL';
const NOW = new Date('2026-11-23T12:00:00Z');
const FIXTURES_URL = `https://${HOST}/fixtures?league=39&season=2026&from=2026-11-23&to=2026-12-07&timezone=UTC`;
const ODDS_URL = `https://${HOST}/odds?league=39&season=2026&page=1`;
const LEAGUE = { id: 39, name: 'Premier League', country: 'England', season: 2026 };
const KICKOFF = '2026-11-28T15:00:00+00:00';
const TIMESTAMP = Date.parse(KICKOFF) / 1000;

const FIXTURES = {
  get: 'fixtures',
  parameters: {
    league: '39',
    season: '2026',
    from: '2026-11-23',
    to: '2026-12-07',
    timezone: 'UTC',
  },
  errors: [],
  results: 1,
  paging: { current: 1, total: 1 },
  response: [
    {
      fixture: {
        id: 5001,
        timezone: 'UTC',
        date: KICKOFF,
        timestamp: TIMESTAMP,
        status: { short: 'NS' },
      },
      league: LEAGUE,
      teams: { home: { id: 42, name: 'Arsenal' }, away: { id: 49, name: 'Chelsea' } },
    },
  ],
};

const winner = (home: string, draw: string, away: string) => ({
  id: 1,
  name: 'Match Winner',
  values: [
    { value: 'Home', odd: home },
    { value: 'Draw', odd: draw },
    { value: 'Away', odd: away },
  ],
});

const ODDS = {
  get: 'odds',
  parameters: { league: '39', season: '2026', page: '1' },
  errors: [],
  results: 1,
  paging: { current: 1, total: 1 },
  response: [
    {
      league: LEAGUE,
      fixture: { id: 5001, timezone: 'UTC', date: KICKOFF, timestamp: TIMESTAMP },
      update: '2026-11-23T10:00:00+00:00',
      bookmakers: [
        {
          id: 4,
          name: 'Pinnacle',
          bets: [
            winner('1.80', '3.90', '4.60'),
            {
              id: 5,
              name: 'Goals Over/Under',
              values: [
                { value: 'Over 2.5', odd: '1.80' },
                { value: 'Under 2.5', odd: '2.00' },
              ],
            },
          ],
        },
        { id: 8, name: 'Bet365', bets: [winner('1.75', '3.75', '4.50')] },
        { id: 7, name: 'William Hill', bets: [winner('1.75', '3.75', '4.40')] },
      ],
    },
  ],
};

let h: Harness;
const OWNER = '+251911000001';

/** The answers of another season, so each test's source has URLs of its own. */
const fixturesUrl = (season: number) =>
  `https://${HOST}/fixtures?league=39&season=${season}&from=2026-11-23&to=2026-12-07&timezone=UTC`;
const oddsUrl = (season: number, page: number) =>
  `https://${HOST}/odds?league=39&season=${season}&page=${page}`;
const fixturesOf = (season: number) => ({
  ...FIXTURES,
  parameters: { ...FIXTURES.parameters, season: String(season) },
});
/** Fixture ids without books: they only place the page in the list. */
const bare = (id: number) => ({
  league: LEAGUE,
  fixture: { id, timezone: 'UTC', date: KICKOFF, timestamp: TIMESTAMP },
  update: '2026-11-23T10:00:00+00:00',
  bookmakers: [],
});
const oddsPage = (season: number, page: number, total: number, response: unknown[]) => ({
  ...ODDS,
  parameters: { league: '39', season: String(season), page: String(page) },
  paging: { current: page, total },
  results: response.length,
  response,
});

async function addSource(id: string, config: Record<string, unknown>): Promise<void> {
  const actor = { system: 'test' };
  await h.ctx.db.transaction(async (tx) => {
    await upsertSource(
      tx,
      {
        id,
        name: 'API-Football odds test',
        adapter: 'apifootball',
        upstream: 'api-sports',
        config: { allowedHosts: [HOST], secret: SECRET, mode: 'odds', league: 39, ...config },
      },
      actor,
    );
    await setSourceEnabled(tx, id, true, actor);
  });
}

beforeAll(async () => {
  h = await createHarness({ secrets: { [SECRET]: 'test-key-not-real' }, ownerAlertPhones: OWNER });
  h.at(NOW);
  const actor = { system: 'test' };
  await h.ctx.db.transaction(async (tx) => {
    await upsertSource(
      tx,
      {
        id: 'apifootball-odds-en1',
        name: 'API-Football odds test',
        adapter: 'apifootball',
        upstream: 'api-sports',
        config: { allowedHosts: [HOST], secret: SECRET, mode: 'odds', league: 39, pages: 1 },
      },
      actor,
    );
    await setSourceEnabled(tx, 'apifootball-odds-en1', true, actor);
  });
  h.serve(FIXTURES_URL, { status: 200, body: JSON.stringify(FIXTURES) });
  h.serve(ODDS_URL, { status: 200, body: JSON.stringify(ODDS) });
}, SETUP_TIMEOUT);

afterAll(async () => {
  await h?.close();
}, SETUP_TIMEOUT);

describe('an API-Football odds source run', () => {
  it(
    'stores whole books of the match the fixtures page named, resolved to the catalogue',
    async () => {
      const run = await h.run('apifootball-odds-en1');
      expect(run.status).toBe('ok');
      const { rows } = await h.pool.query<{
        source_key: string;
        bookmaker: string;
        market: string;
        line: string | null;
        selection: string;
        price_milli: number;
        home_team_id: string | null;
        away_team_id: string | null;
      }>(
        `SELECT source_key, bookmaker, market, line, selection, price_milli, home_team_id, away_team_id
           FROM scrape_market_odds WHERE source_id = 'apifootball-odds-en1'`,
      );
      // Three 1X2 books (9 rows) and Pinnacle's 2.5 line (2 rows).
      expect(rows).toHaveLength(11);
      expect(new Set(rows.map((r) => r.bookmaker))).toEqual(
        new Set(['pinnacle', 'bet365', 'williamhill']),
      );
      expect(rows.find((r) => r.bookmaker === 'pinnacle' && r.selection === '1')?.price_milli).toBe(
        1800,
      );
      expect(rows.every((r) => r.home_team_id === h.team('Arsenal'))).toBe(true);
      expect(rows.every((r) => r.away_team_id === h.team('Chelsea'))).toBe(true);
      // Both pages were asked for in full (no conditional request).
      const asked = h.requests.filter((r) => r.url.startsWith(`https://${HOST}/`));
      expect(asked.map((r) => r.url)).toEqual([FIXTURES_URL, ODDS_URL]);
      expect(asked.every((r) => r.headers['if-none-match'] === undefined)).toBe(true);
      expect(asked.every((r) => r.headers['x-apisports-key'] === 'test-key-not-real')).toBe(true);
    },
    TEST_TIMEOUT,
  );

  it(
    'reads page 1, then from the last page back to the first page of matches to come (F1, F2)',
    async () => {
      await addSource('apifootball-odds-walk', { season: 2025 });
      h.serve(fixturesUrl(2025), { status: 200, body: JSON.stringify(fixturesOf(2025)) });
      // Page 1: last week; page 3 starts above Arsenal v Chelsea (5001); page 2 holds it.
      const pages = {
        1: oddsPage(2025, 1, 3, [bare(4990), bare(4991)]),
        3: oddsPage(2025, 3, 3, [bare(5005)]),
        2: oddsPage(2025, 2, 3, [bare(5000), ODDS.response[0]]),
      };
      for (const [page, body] of Object.entries(pages)) {
        h.serve(oddsUrl(2025, Number(page)), { status: 200, body: JSON.stringify(body) });
      }
      const run = await h.run('apifootball-odds-walk');
      expect(run.status).toBe('ok');
      expect(run.requests).toBe(4);
      const asked = h.requests.map((r) => r.url).filter((url) => url.includes('season=2025'));
      expect(asked).toEqual([
        fixturesUrl(2025),
        oddsUrl(2025, 1),
        oddsUrl(2025, 3),
        oddsUrl(2025, 2),
      ]);
      expect(
        await h.count(
          `SELECT count(*) AS n FROM scrape_market_odds WHERE source_id = 'apifootball-odds-walk'`,
        ),
      ).toBe(11);
    },
    TEST_TIMEOUT,
  );

  it(
    'a league that needs more pages than a run may read raises an alarm once; a full run closes it (F3)',
    async () => {
      const id = 'apifootball-odds-cap';
      await addSource(id, { season: 2024, maxPages: 2 });
      h.serve(fixturesUrl(2024), { status: 200, body: JSON.stringify(fixturesOf(2024)) });
      h.serve(oddsUrl(2024, 1), {
        status: 200,
        body: JSON.stringify(oddsPage(2024, 1, 4, [bare(4990)])),
      });
      // Page 4 starts above 5001: page 3 would be next, but 2 pages is all a run reads.
      h.serve(oddsUrl(2024, 4), {
        status: 200,
        body: JSON.stringify(oddsPage(2024, 4, 4, [bare(5005)])),
      });
      const item = async () =>
        (
          await h.pool.query<{ status: string; payload: Record<string, unknown> }>(
            `SELECT status, payload FROM scrape_review_items
              WHERE kind = 'source_broken' AND subject_key = $1`,
            [`source|${id}`],
          )
        ).rows;
      const alerts = async () =>
        (
          await h.pool.query<{ payload: { key: string; message: string } }>(
            `SELECT payload FROM outbox_events WHERE type = 'owner.alert' ORDER BY id`,
          )
        ).rows
          .map((r) => r.payload)
          .filter((a) => a.key === `source_broken|${id}`);

      for (let i = 0; i < 2; i += 1) {
        h.advance(20 * 60_000);
        const run = await h.run(id);
        // What was read is used: the run is not broken.
        expect(run.status).toBe('ok');
      }
      expect(await item()).toEqual([
        {
          status: 'open',
          payload: expect.objectContaining({
            reason: 'pages_missing',
            pagesTotal: 4,
            pagesRead: 2,
            pagesLimit: 2,
          }),
        },
      ]);
      // Once per episode.
      const raised = await alerts();
      expect(raised).toHaveLength(1);
      expect(raised[0]).toMatchObject({
        key: `source_broken|${id}`,
        message:
          'API-Football odds test: pages left unread, so matches on them get no prices and stay closed. The pages read are used.',
      });

      // The league fits again (one page): the run reads it in full and the item closes.
      h.serve(oddsUrl(2024, 1), {
        status: 200,
        body: JSON.stringify(oddsPage(2024, 1, 1, [ODDS.response[0]])),
      });
      h.advance(20 * 60_000);
      expect((await h.run(id)).status).toBe('ok');
      expect((await item()).map((row) => row.status)).not.toContain('open');
      expect(await alerts()).toHaveLength(1);
    },
    TEST_TIMEOUT,
  );
});
