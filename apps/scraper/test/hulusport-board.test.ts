import { BOARD_KEY_MARKER, hasBoardPrices, isBoardPricedKey } from '@vamos/core';
import { getHulusportPricing, latestBoardOdds, setHulusportPricing } from '@vamos/db';
import { priceBoardMarket } from '@vamos/feed';
import { apiFootballFixturesUrl, hulu } from '@vamos/scraper';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { priceEvent } from '../src/pipeline/event-pricing';
import { promoteFixtures } from '../src/pipeline/promote-fixtures';
import { repriceScheduledEvents } from '../src/pipeline/reprice';
import { sweepBoardEvents } from '../src/pipeline/board-events';
import {
  BOARD_RESULT_CONFIRM_MS,
  cancelStuckBoardEvents,
  runBoardResults,
} from '../src/tasks/board-results';
import { runTeamLogos, teamLogoUrl } from '../src/tasks/team-logos';
import {
  describeHuluError,
  hulusportReadEveryMs,
  hulusportReadWanted,
} from '../src/tasks/hulusport';
import { createHulusportResultsReader } from '../src/tasks/hulusport-results';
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
import {
  fakeHuluApi,
  fakeHuluClient,
  fakeHuluReader,
  type FakeHuluApi,
  type FakeMarket,
  type FakeMatch,
} from './hulu-api';

/**
 * Hulusport prices read from its sport API with the mr-hulu client (docs/plans/hulusport-feed.md),
 * here from a fake of the API (test/hulu-api.ts): the board is read and linked to our event by its
 * teams; with the back office switch on, the markets the board quotes take its prices with our
 * margin; off, stale or without the board's 1X2, our own prices.
 */

const actor = { system: 'test' };

let h: Harness;
afterEach(async () => {
  await h?.close();
}, SETUP_TIMEOUT);

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await h.pool.query<T>(sql, params)).rows;

/** Time enough for every match of the test (kickoff days away) to be due a read again. */
const nextRead = () => h.advance(hulusportReadEveryMs(KICKOFF, h.now()));

async function createdEvent(): Promise<string> {
  h = await createHarness();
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

async function storedBook(eventId: string): Promise<Map<string, number>> {
  const found = await rows<{ key: string; code: string; odds_milli: number }>(
    `SELECT m.key, s.code, s.odds_milli FROM selections s JOIN markets m ON m.id = s.market_id
      WHERE m.event_id = $1`,
    [eventId],
  );
  return new Map(found.map((r) => [`${r.key}|${r.code}`, r.odds_milli]));
}

const decimal = (milli: number) => Math.round(milli / 10) / 100;

/** A match nobody else lists, in a league of its own. */
const UNKNOWN: FakeMatch = {
  id: 2281710,
  home: 'Nobody United',
  away: 'Nowhere Town',
  kickoff: KICKOFF,
  league: { id: 99, name: 'Somewhere League', country: null },
  markets: [{ type: '1x2', prices: { 1: 2, X: 3.2, 2: 3.6 } }],
};

/**
 * Hulusport's board for Arsenal v Chelsea, built around our own stored prices (so a re-price stays
 * within the bounds of O3): each price is ours with 2% more margin, the home win 3% longer.
 */
function boardAround(book: Map<string, number>): FakeMatch[] {
  const at = (key: string, factor = 0.98) => decimal(Math.floor(book.get(key)! * factor));
  return [
    {
      id: 2281709,
      home: 'Arsenal',
      away: 'Chelsea',
      kickoff: KICKOFF,
      league: { id: 17, name: 'Premier League', country: 'England' },
      markets: [
        { type: '1x2', prices: { 1: at('1x2|1', 1.01), X: at('1x2|X'), 2: at('1x2|2') } },
        { type: 'ou', line: '2.5', prices: { over: at('ou:2.5|over'), under: at('ou:2.5|under') } },
        // A line we do not price: never added.
        { type: 'ou', line: '7.5', prices: { over: 60, under: 1.01 } },
      ],
    },
    UNKNOWN,
  ];
}

const switchTo = (enabled: boolean) =>
  h.ctx.db.transaction((tx) => setHulusportPricing(tx, enabled, actor));

describe('Hulusport prices from its API', () => {
  it(
    'links the board to our event, and uses it only while the switch is on and the prices are fresh',
    async () => {
      const eventId = await createdEvent();
      const ours = await storedBook(eventId);
      const api = fakeHuluApi(boardAround(ours));

      const summary = await fakeHuluReader(h.ctx, api).read();
      expect(api.seen).toEqual([
        '/player/sport/config/',
        '/player/sport/events/prematch/',
        '/player/sport/events/2281709/',
        '/player/sport/events/2281710/',
      ]);
      expect(summary).toMatchObject({ listed: 2, matches: 2, linked: 1, unresolved: 1, read: 2 });
      const linked = await latestBoardOdds(h.ctx.db, {
        eventId,
        now: h.now(),
        maxAgeMs: 30 * MINUTE,
      });
      expect(linked?.sourceKey).toBe('hulusport:e2281709');

      // Calibrated teams (O1): the model, with the board over the markets it quotes.
      const calibrated = { attack: 1.1, defence: 0.95, matches: 12 };
      const input = {
        competitionPricingSource: 'model' as const,
        eventId,
        homeRatings: calibrated,
        awayRatings: { ...calibrated, attack: 0.9 },
        minRatingMatches: 1,
        now: h.now(),
      };
      // Off (the default): our own prices, untouched.
      expect((await getHulusportPricing(h.ctx.db)).enabled).toBe(false);
      const off = await priceEvent(h.ctx.db, input);
      expect(off.board).toBeUndefined();
      expect(hasBoardPrices(off.key)).toBe(false);

      // On: the 1X2 and the 2.5 line take the board's prices with our margin; nothing else changes.
      await switchTo(true);
      const on = await priceEvent(h.ctx.db, input);
      expect(on.board).toMatchObject({ name: 'hulusport', markets: 2 });
      expect(on.key.startsWith(off.key)).toBe(true);
      expect(on.key).toContain(BOARD_KEY_MARKER);
      expect(on.markets.map((m) => `${m.type}:${m.line ?? ''}`)).toEqual(
        off.markets.map((m) => `${m.type}:${m.line ?? ''}`),
      );
      const x12 = on.markets.find((m) => m.type === '1x2')!;
      const expected = priceBoardMarket(linked!.markets.find((m) => m.type === '1x2') as never)!;
      expect(x12.selections).toEqual(expected.selections);
      for (const market of on.markets) {
        if (market.type === '1x2' || (market.type === 'ou' && market.line === '2.5')) continue;
        expect(market).toEqual(
          off.markets.find((m) => m.type === market.type && m.line === market.line),
        );
      }

      // Rule O1h: teams NOT calibrated: the whole book from the board's expected goals (no market
      // priced from empty ratings), backing opening, with the board's own 1X2 over it.
      const uncalibrated = { ...input, homeRatings: null, awayRatings: null };
      const o1h = await priceEvent(h.ctx.db, uncalibrated);
      expect(isBoardPricedKey(o1h.key)).toBe(true);
      expect(o1h).toMatchObject({ source: 'market', backsOpening: true, calibrated: true });
      expect(o1h.key).toContain(BOARD_KEY_MARKER);
      expect(o1h.markets.find((m) => m.type === '1x2')!.selections).toEqual(expected.selections);
      expect(o1h.markets.length).toBeGreaterThan(5);

      // Stale: back to our own prices (and for uncalibrated teams, the model's, which cannot open).
      h.advance(31 * MINUTE);
      const stale = await priceEvent(h.ctx.db, { ...input, now: h.now() });
      expect(stale.board).toBeUndefined();
      expect(stale.key).toBe(off.key);
      const staleO1h = await priceEvent(h.ctx.db, { ...uncalibrated, now: h.now() });
      expect(isBoardPricedKey(staleO1h.key)).toBe(false);
      expect(staleO1h).toMatchObject({ source: 'model', calibrated: false, backsOpening: false });
    },
    TEST_TIMEOUT,
  );

  it(
    're-prices the event to the board and back to our prices when switched off, audited',
    async () => {
      const eventId = await createdEvent();
      const ours = await storedBook(eventId);
      await fakeHuluReader(h.ctx, fakeHuluApi(boardAround(ours))).read();
      await switchTo(true);

      await repriceScheduledEvents(h.ctx);
      const withBoard = await storedBook(eventId);
      expect(withBoard.get('1x2|1')).not.toBe(ours.get('1x2|1'));
      const [stamp] = await rows<{ ratings_key: string }>(
        `SELECT ratings_key FROM scrape_event_pricing WHERE event_id = $1`,
        [eventId],
      );
      expect(hasBoardPrices(stamp!.ratings_key)).toBe(true);
      const audits = await rows<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_log WHERE action = 'scrape.fixture.repriced' AND target_id = $1`,
        [eventId],
      );
      expect(audits.at(-1)?.metadata).toMatchObject({ board: 'hulusport', boardMarkets: 2 });
      // Markets the board does not quote keep our prices.
      expect(withBoard.get('btts|yes')).toBe(ours.get('btts|yes'));

      await switchTo(false);
      await repriceScheduledEvents(h.ctx);
      expect(await storedBook(eventId)).toEqual(ours);
      const switched = await rows<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_log WHERE action = 'scrape.hulusport_pricing.updated' ORDER BY created_at`,
      );
      expect(switched.map((r) => r.metadata)).toEqual([
        { before: { enabled: false }, after: { enabled: true } },
        { before: { enabled: true }, after: { enabled: false } },
      ]);
    },
    TEST_TIMEOUT,
  );

  it(
    'reads matches within its budget, never read first, and re-reads them only when due',
    async () => {
      const eventId = await createdEvent();
      const later: FakeMatch = {
        ...UNKNOWN,
        id: 2281711,
        home: 'Later United',
        kickoff: new Date(KICKOFF.getTime() + 86_400_000),
      };
      const api = fakeHuluApi([...boardAround(await storedBook(eventId)), later]);
      const reader = fakeHuluReader(h.ctx, api, { matchBudget: 2 });

      // Three matches, two reads: the nearest kickoffs first; the third waits, listed but unstored.
      const first = await reader.read();
      expect(first).toMatchObject({ listed: 3, read: 2, waiting: 1, matches: 2 });
      expect(await h.count(`SELECT count(*) AS n FROM scrape_board_odds`)).toBe(2);

      // The next run reads the one never read, and nothing else (not due yet).
      h.advance(2 * MINUTE);
      const second = await reader.read();
      expect(second).toMatchObject({ read: 1, waiting: 0, matches: 3 });
      expect(api.seen.filter((p) => p === '/player/sport/events/2281711/')).toHaveLength(1);
      expect(api.seen.filter((p) => p === '/player/sport/events/prematch/')).toHaveLength(1);

      // Once due, the oldest reads come first.
      nextRead();
      const third = await reader.read();
      expect(third).toMatchObject({ read: 2, waiting: 1 });
      expect(api.seen.slice(-2)).toEqual([
        '/player/sport/events/2281709/',
        '/player/sport/events/2281710/',
      ]);
    },
    TEST_TIMEOUT,
  );

  it(
    'counts failed reads, pauses on a 403, and tells staff without naming the board',
    async () => {
      const eventId = await createdEvent();
      const api = fakeHuluApi(boardAround(await storedBook(eventId)));
      const reader = fakeHuluReader(h.ctx, api);
      const status = async () =>
        (
          await rows<{ last_error: string | null; failing: boolean }>(
            `SELECT last_error, failing_since IS NOT NULL AS failing FROM service_status
              WHERE service = 'mrx'`,
          )
        )[0];

      // The match documents fail (HTTP 500): counted, and a failure for the service health.
      api.failWith('/player/sport/events/22', 500);
      const failing = await reader.read();
      expect(failing).toMatchObject({ listed: 2, read: 0, failed: 2, matches: 0 });
      expect(await status()).toEqual({ last_error: 'mr-x answered HTTP 500', failing: true });

      // Back: read and OK again.
      api.failWith('/player/sport/events/22', null);
      h.advance(2 * MINUTE);
      expect(await reader.read()).toMatchObject({ read: 2, failed: 0 });
      expect((await status())?.failing).toBe(false);

      // A 403 stops every request at once (the circuit breaker), the list included.
      nextRead();
      api.failWith('/player/sport/events/22', 403);
      const blocked = await reader.read();
      expect(blocked).toMatchObject({ read: 0, failed: 1, paused: { reason: 'forbidden' } });
      expect((await status())?.last_error).toMatch(
        /^mr-x paused until \d\d:\d\d UTC \(forbidden\)$/,
      );
      // While paused, nothing is asked; with no list left young enough to use, the run fails.
      const seen = api.seen.length;
      h.advance(31 * MINUTE);
      await expect(reader.read()).rejects.toBeInstanceOf(hulu.CircuitOpenError);
      expect(api.seen).toHaveLength(seen);
      expect(describeHuluError(new Error('https://api.hulusport.com/x'))).toBe(
        'mr-x could not be read',
      );
    },
    TEST_TIMEOUT,
  );

  it(
    'fails a run whose list cannot be read when it has none to use',
    async () => {
      h = await createHarness();
      const api = fakeHuluApi([UNKNOWN]);
      api.failWith('/player/sport/events/prematch/', 500);
      const reader = fakeHuluReader(h.ctx, api);
      await expect(reader.read()).rejects.toBeInstanceOf(hulu.HttpError);
      expect(reader.state.list).toBeNull();
      // Once read, a list is used for up to 30 minutes while its reads fail.
      api.failWith('/player/sport/events/prematch/', null);
      h.advance(2 * MINUTE);
      expect(await reader.read()).toMatchObject({ listed: 1, read: 1 });
      api.failWith('/player/sport/events/prematch/', 500);
      h.advance(10 * MINUTE);
      expect(await reader.read()).toMatchObject({ listed: 1, read: 0 });
      h.advance(25 * MINUTE);
      await expect(reader.read()).rejects.toBeInstanceOf(hulu.HttpError);
    },
    TEST_TIMEOUT,
  );
});

describe('Hulusport matches Nahubet does not list', () => {
  /** A complete board match in a league of its own (no team of our catalogue). */
  const ownMatch = (
    over: {
      id?: number;
      home?: string;
      league?: number;
      leagueName?: string;
      group?: string | null;
      homeWin?: number;
      btts?: boolean;
    } = {},
  ): FakeMatch => ({
    id: over.id ?? 2281710,
    home: over.home ?? 'Nobody United',
    away: 'Nowhere Town',
    kickoff: KICKOFF,
    league: {
      id: over.league ?? 99,
      name: over.leagueName ?? 'Somewhere League',
      country: over.group === undefined ? 'Somewhereland' : over.group,
    },
    markets: [
      { type: '1x2', prices: { 1: over.homeWin ?? 2.1, X: 3.3, 2: 3.4 } },
      { type: 'ou', line: '2.5', prices: { over: 1.95, under: 1.85 } },
      ...(over.btts === false
        ? []
        : [{ type: 'btts', prices: { yes: 1.8, no: 1.95 } } satisfies FakeMarket]),
    ],
  });
  const boardEvents = () =>
    rows<{
      id: string;
      feed_ref: string;
      betting_open: boolean;
      close_lead_ms: number;
      competition: string;
      category: string;
      home: string;
    }>(
      `SELECT e.id, e.feed_ref, e.betting_open, e.close_lead_ms, c.name->>'en' AS competition,
              cat.name->>'en' AS category, t.name->>'en' AS home
         FROM events e JOIN competitions c ON c.id = e.competition_id
         JOIN categories cat ON cat.id = c.category_id JOIN teams t ON t.id = e.home_team_id
        WHERE e.feed_provider = 'hulusport' ORDER BY e.feed_ref`,
    );
  const marketStatus = async (eventId: string) =>
    new Map(
      (
        await rows<{ key: string; status: string }>(
          `SELECT key, status FROM markets WHERE event_id = $1`,
          [eventId],
        )
      ).map((r) => [r.key, r.status]),
    );

  it(
    'gives the category of a board league its country, and fills those made without one',
    async () => {
      await createdEvent();
      await switchTo(true);
      const two = [
        ownMatch({ id: 1, league: 71, group: 'England Amateur' }),
        ownMatch({ id: 2, league: 72, group: 'International' }),
      ];
      const api = fakeHuluApi(two);
      const reader = fakeHuluReader(h.ctx, api);
      await reader.read();
      const codes = () =>
        rows<{ slug: string; country_code: string | null }>(
          `SELECT slug, country_code FROM categories WHERE slug LIKE 'hl-%' ORDER BY slug`,
        );
      expect(await codes()).toEqual([
        { slug: 'hl-england-amateur', country_code: 'GB-ENG' },
        { slug: 'hl-international', country_code: null },
      ]);
      // A category made before the code existed is filled on the next read.
      await h.pool.query(
        `UPDATE categories SET country_code = NULL WHERE slug = 'hl-england-amateur'`,
      );
      await reader.read();
      expect((await codes())[0]).toEqual({ slug: 'hl-england-amateur', country_code: 'GB-ENG' });

      // A country the config did not know when it was read: its match waits for the config to be
      // read again (at most every 30 minutes), so that its league is never made without a country.
      h.advance(6 * MINUTE);
      api.setMatches([...two, ownMatch({ id: 3, home: 'Far Rovers', league: 73, group: 'Wales' })]);
      expect((await reader.read()).boardEvents).toMatchObject({ created: 0 });
      expect(api.seen.filter((p) => p === '/player/sport/config/')).toHaveLength(1);
      h.advance(25 * MINUTE);
      expect((await reader.read()).boardEvents).toMatchObject({ created: 1 });
      expect(api.seen.filter((p) => p === '/player/sport/config/')).toHaveLength(2);
      expect(await codes()).toContainEqual({ slug: 'hl-wales', country_code: 'GB-WLS' });
    },
    TEST_TIMEOUT,
  );

  it(
    'lists the match in a league and with teams of its own, priced from the board, and follows the board',
    async () => {
      await createdEvent();
      await switchTo(true);
      const api = fakeHuluApi([ownMatch()]);
      const reader = fakeHuluReader(h.ctx, api);
      const summary = await reader.read();
      expect(summary.boardEvents).toEqual({ created: 1, updated: 0, skipped: 0 });
      const [event] = await boardEvents();
      expect(event).toMatchObject({
        feed_ref: 'e2281710',
        betting_open: true,
        close_lead_ms: 5 * MINUTE,
        competition: 'Somewhere League',
        category: 'Somewhereland',
        home: 'Nobody United',
      });
      const book = await storedBook(event!.id);
      const expected = priceBoardMarket({
        type: '1x2',
        line: null,
        prices: [
          { code: '1', priceMilli: 2100 },
          { code: 'X', priceMilli: 3300 },
          { code: '2', priceMilli: 3400 },
        ],
      })!;
      expect(book.get('1x2|1')).toBe(expected.selections[0]!.oddsMilli);
      expect(await marketStatus(event!.id)).toEqual(
        new Map([
          ['1x2', 'open'],
          ['ou:2.5', 'open'],
          ['btts', 'open'],
        ]),
      );

      // Between two reads of the match nothing is re-priced.
      h.advance(2 * MINUTE);
      api.setMatches([ownMatch({ homeWin: 2.3, btts: false })]);
      expect((await reader.read()).boardEvents).toMatchObject({ created: 0, updated: 0 });
      expect((await storedBook(event!.id)).get('1x2|1')).toBe(book.get('1x2|1'));

      // Its next read: a new price is followed; a market the board drops is suspended.
      nextRead();
      await reader.read();
      expect((await storedBook(event!.id)).get('1x2|1')).toBeGreaterThan(book.get('1x2|1')!);
      expect((await marketStatus(event!.id)).get('btts')).toBe('suspended');

      // Stale: every market suspended; fresh again: what the board quotes re-opens.
      h.advance(31 * MINUTE);
      expect(await sweepBoardEvents(h.ctx, h.now())).toBe(1);
      const swept = await marketStatus(event!.id);
      expect(swept.size).toBe(3);
      expect(new Set(swept.values())).toEqual(new Set(['suspended']));
      api.setMatches([ownMatch({ btts: false })]);
      await reader.read();
      expect(await marketStatus(event!.id)).toEqual(
        new Map([
          ['1x2', 'open'],
          ['ou:2.5', 'open'],
          ['btts', 'suspended'],
        ]),
      );

      // Switched off: suspended, and nothing new is listed.
      await switchTo(false);
      expect(await sweepBoardEvents(h.ctx, h.now())).toBe(1);
      nextRead();
      api.setMatches([ownMatch({ id: 2281799, home: 'Elsewhere Rovers' })]);
      const off = await reader.read();
      expect(off.boardEvents.created).toBe(0);
      expect(await boardEvents()).toHaveLength(1);
    },
    TEST_TIMEOUT,
  );

  it(
    'never lists a match of a league we list, or with a team of our catalogue',
    async () => {
      const eventId = await createdEvent();
      const ours = boardAround(await storedBook(eventId))[0]!;
      const late = ownMatch({ id: 4, home: 'Late Athletic', league: 97 });
      // Read once while switched off: its prices go stale before it is read again.
      const api = fakeHuluApi([late]);
      const reader = fakeHuluReader(h.ctx, api, { matchBudget: 4 });
      await reader.read();
      h.advance(40 * MINUTE);
      await switchTo(true);
      api.setMatches([
        ours, // Arsenal v Chelsea: our event, league 17
        // Same league 17 (we list it), unknown teams: not listed.
        ownMatch({ id: 1, league: 17, leagueName: 'Premier League', group: 'England' }),
        // A league of its own but with Arsenal, a team of our catalogue: not listed.
        ownMatch({ id: 2, home: 'Arsenal', league: 98, leagueName: 'Friendlies' }),
        // A league whose name is one of our competitions: not listed.
        ownMatch({ id: 3, home: 'Elsewhere Rovers', league: 55, leagueName: 'Premier League' }),
        // Stale prices (the four others take this run's reads): not listed.
        late,
      ]);
      const summary = await reader.read();
      expect(summary).toMatchObject({ read: 4, waiting: 1 });
      expect(summary.boardEvents).toEqual({ created: 0, updated: 0, skipped: 4 });
      expect(await boardEvents()).toHaveLength(0);
    },
    TEST_TIMEOUT,
  );

  it(
    "moves the retired mr-x board's events and leagues to the new ids, without a second copy",
    async () => {
      await createdEvent();
      await switchTo(true);
      const api = fakeHuluApi([ownMatch()]);
      const reader = fakeHuluReader(h.ctx, api);
      expect((await reader.read()).boardEvents.created).toBe(1);
      const [made] = await boardEvents();
      // As mr-x left them: plain-number refs and league keys, the club as mr-x wrote it.
      await h.pool.query(`UPDATE events SET feed_ref = '2281710' WHERE id = $1`, [made!.id]);
      await h.pool.query(
        `UPDATE scrape_board_competitions SET league_key = '99' WHERE board = 'hulusport'`,
      );
      await h.pool.query(
        `UPDATE scrape_board_teams SET raw_name = 'Nobody Utd' WHERE raw_name = 'Nobody United'`,
      );
      const competitions = () => h.count(`SELECT count(*) AS n FROM competitions`);
      const teams = () => h.count(`SELECT count(*) AS n FROM teams`);
      const before = { competitions: await competitions(), teams: await teams() };

      nextRead();
      const moved = await reader.read();
      expect(moved.boardEvents).toEqual({ created: 0, updated: 1, skipped: 0 });
      const after = await boardEvents();
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ id: made!.id, feed_ref: 'e2281710', home: 'Nobody United' });
      expect(await competitions()).toBe(before.competitions);
      expect(await teams()).toBe(before.teams);
      const keys = await rows<{ league_key: string }>(
        `SELECT league_key FROM scrape_board_competitions WHERE board = 'hulusport'`,
      );
      expect(keys).toEqual([{ league_key: 't99' }]);
      const names = await rows<{ raw_name: string }>(
        `SELECT raw_name FROM scrape_board_teams WHERE board = 'hulusport' ORDER BY raw_name`,
      );
      expect(names.map((r) => r.raw_name)).toEqual(['Nobody United', 'Nowhere Town']);

      // Another league of the same name in another country is a competition of its own.
      nextRead();
      api.setMatches([
        ownMatch(),
        ownMatch({ id: 5, home: 'Far Rovers', league: 7, group: 'Faraway' }),
      ]);
      expect((await reader.read()).boardEvents.created).toBe(1);
      expect(await competitions()).toBe(before.competitions + 1);
    },
    TEST_TIMEOUT,
  );
});

describe('API-Football results for Hulusport-only matches', () => {
  const KEY = 'test-api-football-key';
  const boardMatch = (id: number, home: string, away: string): FakeMatch => ({
    id,
    home,
    away,
    kickoff: KICKOFF,
    league: { id: 99, name: 'Somewhere League', country: 'Somewhereland' },
    markets: [
      { type: '1x2', prices: { 1: 2.1, X: 3.3, 2: 3.4 } },
      { type: 'ht_1x2', prices: { 1: 2.8, X: 2.1, 2: 4.2 } },
    ],
  });
  const fixture = (id: number, home: string, away: string, status: string) => ({
    fixture: { id, date: KICKOFF.toISOString(), status: { short: status } },
    league: { name: 'Somewhere League', country: 'Somewhereland' },
    teams: { home: { name: home }, away: { name: away } },
    goals: { home: 2, away: 1 },
    score: {
      halftime: { home: 1, away: 0 },
      fulltime: status === 'PST' ? { home: null, away: null } : { home: 2, away: 1 },
    },
  });

  it(
    'settles a finished match once its score has stood for 15 minutes, and leaves a postponed one',
    async () => {
      h = await createHarness({ secrets: { SCRAPER_SECRET_API_FOOTBALL: KEY } });
      await switchTo(true);
      const api = fakeHuluApi([
        boardMatch(501, 'Nobody United', 'Nowhere Town'),
        boardMatch(502, 'Elsewhere Rovers', 'Late Athletic'),
      ]);
      expect((await fakeHuluReader(h.ctx, api).read()).boardEvents.created).toBe(2);

      // API-Football spells the clubs its own way; the second match was postponed.
      h.serve(
        apiFootballFixturesUrl(KICKOFF.toISOString().slice(0, 10)),
        JSON.stringify({
          errors: [],
          response: [
            fixture(9001, 'Nobody Utd', 'Nowhere Town FC', 'FT'),
            fixture(9002, 'Elsewhere Rovers', 'Late Athletic', 'PST'),
          ],
        }),
      );
      h.at(new Date(KICKOFF.getTime() + 2 * 3_600_000 + MINUTE));
      const first = await runBoardResults(h.ctx);
      expect(first).toMatchObject({
        pending: 2,
        matched: 2,
        confirming: 1,
        applied: 0,
        failedRequests: 0,
      });
      expect(h.requests.at(-1)?.headers['x-apisports-key']).toBe(KEY);

      h.advance(16 * MINUTE);
      const second = await runBoardResults(h.ctx);
      expect(second).toMatchObject({ pending: 2, matched: 2, applied: 1 });
      const events = await rows<{
        feed_ref: string;
        status: string;
        score_home: number | null;
        score_away: number | null;
        ht_score_home: number | null;
      }>(
        `SELECT feed_ref, status, score_home, score_away, ht_score_home FROM events
          WHERE feed_provider = 'hulusport' ORDER BY feed_ref`,
      );
      expect(events).toEqual([
        { feed_ref: 'e501', status: 'finished', score_home: 2, score_away: 1, ht_score_home: 1 },
        {
          feed_ref: 'e502',
          status: 'scheduled',
          score_home: null,
          score_away: null,
          ht_score_home: null,
        },
      ]);
      const audit = await rows<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_log WHERE action = 'scrape.board.result_applied'`,
      );
      expect(audit[0]?.metadata).toMatchObject({
        source: 'api-football',
        fixtureId: 9001,
        status: 'FT',
      });

      // Nothing more to do for the settled one; the postponed one waits for a person.
      expect(await runBoardResults(h.ctx)).toMatchObject({ pending: 1, applied: 0 });
    },
    TEST_TIMEOUT,
  );

  it(
    'cancels a board match nobody bet on that still has no result 3 days after kickoff (O-F1)',
    async () => {
      h = await createHarness();
      await switchTo(true);
      const api = fakeHuluApi([boardMatch(701, 'Nobody United', 'Nowhere Town')]);
      expect((await fakeHuluReader(h.ctx, api).read()).boardEvents.created).toBe(1);
      // Two days after kickoff it may still get its result: nothing is cancelled.
      h.at(new Date(KICKOFF.getTime() + 2 * 86_400_000));
      expect(await cancelStuckBoardEvents(h.ctx)).toEqual({ stuck: 0, cancelled: 0 });
      h.at(new Date(KICKOFF.getTime() + 3 * 86_400_000 + MINUTE));
      expect(await cancelStuckBoardEvents(h.ctx)).toEqual({ stuck: 1, cancelled: 1 });
      const [event] = await rows<{ status: string }>(
        `SELECT status FROM events WHERE feed_provider = 'hulusport' AND feed_ref = 'e701'`,
      );
      expect(event?.status).toBe('cancelled');
      const audit = await rows<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_log WHERE action = 'scrape.board.stuck_cancelled'`,
      );
      expect(audit).toHaveLength(1);
      expect(audit[0]?.metadata).toMatchObject({ feedProvider: 'hulusport' });
      expect(await cancelStuckBoardEvents(h.ctx)).toEqual({ stuck: 0, cancelled: 0 });
    },
    TEST_TIMEOUT,
  );

  it(
    'stores the logos of the teams it finds among the fixtures, and waits a week for the others',
    async () => {
      h = await createHarness({ secrets: { SCRAPER_SECRET_API_FOOTBALL: KEY } });
      await switchTo(true);
      const api = fakeHuluApi([
        boardMatch(601, 'Nobody United', 'Nowhere Town'),
        boardMatch(602, 'Unlisted Rovers', 'Unknown Athletic'),
      ]);
      expect((await fakeHuluReader(h.ctx, api).read()).boardEvents.created).toBe(2);
      // Only the first match is in API-Football's list; its teams carry ids.
      h.serve(
        apiFootballFixturesUrl(KICKOFF.toISOString().slice(0, 10)),
        JSON.stringify({
          errors: [],
          response: [
            {
              fixture: { id: 9101, date: KICKOFF.toISOString(), status: { short: 'NS' } },
              league: { name: 'Somewhere League', country: 'Somewhereland' },
              teams: {
                home: { id: 7001, name: 'Nobody Utd' },
                away: { id: 7002, name: 'Nowhere Town' },
              },
              goals: { home: null, away: null },
              score: { halftime: { home: null, away: null }, fulltime: { home: null, away: null } },
            },
          ],
        }),
      );
      // API-Football's logos are 150 px PNGs.
      const logo = async (r: number, g: number, b: number) => ({
        status: 200,
        body: new Uint8Array(
          await sharp({
            create: { width: 150, height: 150, channels: 4, background: { r, g, b, alpha: 1 } },
          })
            .png()
            .toBuffer(),
        ),
        headers: { 'content-type': 'image/png' },
      });
      h.serve(teamLogoUrl(7001), await logo(200, 0, 0));
      h.serve(teamLogoUrl(7002), await logo(0, 0, 200));
      h.at(new Date(KICKOFF.getTime() - 3 * 3_600_000));

      expect(await runTeamLogos(h.ctx)).toMatchObject({
        candidates: 2,
        matched: 1,
        stored: 2,
        checked: 2,
        failedRequests: 0,
      });
      const logos = await rows<{ name: string; bytes: number; png: boolean }>(
        `SELECT t.name->>'en' AS name, octet_length(l.png) AS bytes,
                substring(l.png from 2 for 3) = 'PNG'::bytea AS png
           FROM team_logos l JOIN teams t ON t.id = l.team_id ORDER BY 1`,
      );
      expect(logos.map((l) => l.name)).toEqual(['Nobody United', 'Nowhere Town']);
      for (const logo of logos) {
        expect(logo.png).toBe(true);
        expect(logo.bytes).toBeLessThan(10_000);
      }
      // The two teams not found are not asked again within the week; nothing is left to do.
      expect(await runTeamLogos(h.ctx)).toMatchObject({ candidates: 0, stored: 0 });
      // The API shows the logo's version on the team.
      const [team] = await rows<{ logo_at: Date | null }>(
        `SELECT logo_at FROM teams WHERE name->>'en' = 'Nobody United'`,
      );
      expect(team?.logo_at).not.toBeNull();
    },
    TEST_TIMEOUT,
  );
});

describe('Hulusport as a second result source (docs/scraper.md R14)', () => {
  const KEY = 'test-api-football-key';
  const MATCH_ID = 801;
  const onBoard: FakeMatch = {
    id: MATCH_ID,
    home: 'Nobody United',
    away: 'Nowhere Town',
    kickoff: KICKOFF,
    league: { id: 99, name: 'Somewhere League', country: 'Somewhereland' },
    markets: [{ type: '1x2', prices: { 1: 2.1, X: 3.3, 2: 3.4 } }],
  };
  /** The API's own document for the match: what it says after the whistle. */
  const afterwards = (over: Partial<FakeMatch>): FakeMatch[] => [{ ...onBoard, ...over }];
  const matchPath = `/player/sport/events/${MATCH_ID}/`;

  /** API-Football's list for the day, with this match as it spells it. */
  const serveApiFootball = (
    status: string,
    fullTime: { home: number; away: number },
    halfTime = { home: 1, away: 0 },
  ) =>
    h.serve(
      apiFootballFixturesUrl(KICKOFF.toISOString().slice(0, 10)),
      JSON.stringify({
        errors: [],
        response: [
          {
            fixture: { id: 9801, date: KICKOFF.toISOString(), status: { short: status } },
            league: { name: 'Somewhere League', country: 'Somewhereland' },
            teams: { home: { name: 'Nobody Utd' }, away: { name: 'Nowhere Town FC' } },
            goals: fullTime,
            score: { halftime: halfTime, fulltime: fullTime },
          },
        ],
      }),
    );

  /** A harness with the board's match listed, an API-Football key, and the clock after the whistle. */
  async function afterTheWhistle(): Promise<{
    api: FakeHuluApi;
    pass: () => ReturnType<typeof runBoardResults>;
  }> {
    h = await createHarness({ secrets: { SCRAPER_SECRET_API_FOOTBALL: KEY } });
    await switchTo(true);
    const api = fakeHuluApi([onBoard]);
    expect((await fakeHuluReader(h.ctx, api).read()).boardEvents.created).toBe(1);
    api.seen.length = 0; // what follows is only what the results task asks for
    h.at(new Date(KICKOFF.getTime() + 2 * 3_600_000 + MINUTE));
    const huluResults = createHulusportResultsReader(h.ctx, fakeHuluClient(api), {
      wanted: () => hulusportReadWanted(h.ctx),
    });
    return { api, pass: () => runBoardResults(h.ctx, { huluResults }) };
  }
  const seenMatch = (api: FakeHuluApi) => api.seen.filter((p) => p === matchPath).length;
  const resulted = async () =>
    (
      await rows<{ status: string; score_home: number | null; score_away: number | null }>(
        `SELECT status, score_home, score_away FROM events WHERE feed_provider = 'hulusport'`,
      )
    )[0];
  const auditOf = async () =>
    (
      await rows<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_log WHERE action = 'scrape.board.result_applied'`,
      )
    ).map((r) => r.metadata);

  it(
    'settles in 5 minutes instead of 10 when both sources give the same score',
    async () => {
      const { api, pass } = await afterTheWhistle();
      serveApiFootball('FT', { home: 2, away: 1 });
      api.setMatches(afterwards({ status: 'ended', score: { home: 2, away: 1 } }));

      // First sight of both scores: nothing is applied yet.
      expect(await pass()).toMatchObject({ pending: 1, confirming: 1, applied: 0, held: 0 });
      // Three minutes on: Hulusport's score has not yet stood for 5 minutes, so the wait is 10.
      h.advance(3 * MINUTE);
      expect(await pass()).toMatchObject({ confirming: 1, applied: 0 });
      expect((await resulted())?.status).toBe('scheduled');
      // Six minutes on: both stood 5 minutes: applied (API-Football alone would need 10).
      h.advance(3 * MINUTE);
      expect(await pass()).toMatchObject({ applied: 1, held: 0 });
      expect(await resulted()).toEqual({ status: 'finished', score_home: 2, score_away: 1 });
      expect(await auditOf()).toEqual([
        expect.objectContaining({
          source: 'api-football',
          mrx: 'agrees',
          score: { home: 2, away: 1 },
        }),
      ]);
      expect(BOARD_RESULT_CONFIRM_MS).toBe(10 * MINUTE);
    },
    TEST_TIMEOUT,
  );

  it(
    'leaves the match to a person when the second source gives another score, until it agrees',
    async () => {
      const { api, pass } = await afterTheWhistle();
      serveApiFootball('FT', { home: 2, away: 1 });
      api.setMatches(afterwards({ status: 'ended', score: { home: 1, away: 1 } }));

      expect(await pass()).toMatchObject({ confirming: 0, applied: 0, held: 1 });
      h.advance(30 * MINUTE);
      expect(await pass()).toMatchObject({ applied: 0, held: 1 });
      expect((await resulted())?.status).toBe('scheduled');
      expect(await auditOf()).toEqual([]);

      // Hulusport corrects its score: from then on the two agree and the match settles.
      api.setMatches(afterwards({ status: 'ended', score: { home: 2, away: 1 } }));
      expect(await pass()).toMatchObject({ held: 0, applied: 0 });
      h.advance(6 * MINUTE);
      expect(await pass()).toMatchObject({ applied: 1 });
      expect(await resulted()).toEqual({ status: 'finished', score_home: 2, score_away: 1 });
    },
    TEST_TIMEOUT,
  );

  it(
    'leaves the match to a person when the second source says it was cancelled or postponed',
    async () => {
      const { api, pass } = await afterTheWhistle();
      serveApiFootball('FT', { home: 2, away: 1 });
      for (const status of ['cancelled', 'postponed']) {
        api.setMatches(afterwards({ status }));
        h.advance(16 * MINUTE);
        expect(await pass()).toMatchObject({ applied: 0, held: 1 });
      }
      expect((await resulted())?.status).toBe('scheduled');
    },
    TEST_TIMEOUT,
  );

  it(
    'is API-Football alone while the second source has not caught up, cannot be read or is paused',
    async () => {
      const { api, pass } = await afterTheWhistle();
      serveApiFootball('FT', { home: 2, away: 1 });

      // Still live there: no dissent; the 10-minute wait of API-Football alone.
      api.setMatches(afterwards({ status: 'live', score: { home: 1, away: 1 } }));
      expect(await pass()).toMatchObject({ confirming: 1, held: 0 });
      h.advance(6 * MINUTE);
      expect(await pass()).toMatchObject({ applied: 0, held: 0 });

      // Its document fails: the pass does not fail, and what was last read (live) still counts.
      api.failWith(matchPath, 500);
      h.advance(5 * MINUTE);
      expect(await pass()).toMatchObject({ applied: 1, held: 0 });
      expect(await resulted()).toEqual({ status: 'finished', score_home: 2, score_away: 1 });
      expect((await auditOf())[0]).toMatchObject({ mrx: 'silent' });
    },
    TEST_TIMEOUT,
  );

  for (const status of [500, 403]) {
    it(
      `is API-Football alone, as before, when the second source answers HTTP ${status}`,
      async () => {
        const { api, pass } = await afterTheWhistle();
        serveApiFootball('FT', { home: 2, away: 1 });
        api.setMatches(afterwards({ status: 'ended', score: { home: 1, away: 1 } }));
        api.failWith(matchPath, status);
        expect(await pass()).toMatchObject({ confirming: 1, held: 0 });
        h.advance(11 * MINUTE);
        expect(await pass()).toMatchObject({ applied: 1, held: 0 });
        expect(await resulted()).toEqual({ status: 'finished', score_home: 2, score_away: 1 });
        expect((await auditOf())[0]).toMatchObject({ mrx: 'absent' });
      },
      TEST_TIMEOUT,
    );
  }

  it(
    'does not compare its score after extra time or penalties (it may include them)',
    async () => {
      const { api, pass } = await afterTheWhistle();
      serveApiFootball('AET', { home: 1, away: 1 });
      api.setMatches(afterwards({ status: 'ended', score: { home: 3, away: 2 } }));
      expect(await pass()).toMatchObject({ confirming: 1, held: 0 });
      h.advance(11 * MINUTE);
      expect(await pass()).toMatchObject({ applied: 1, held: 0 });
      // The 90-minute score, from API-Football; nothing from the second source.
      expect(await resulted()).toEqual({ status: 'finished', score_home: 1, score_away: 1 });
      expect((await auditOf())[0]).toMatchObject({ mrx: 'not compared' });
    },
    TEST_TIMEOUT,
  );

  it(
    "never settles on its own, and is not called while the switch is off or for another board's id",
    async () => {
      const { api, pass } = await afterTheWhistle();
      // API-Football has nothing about the match; Hulusport says it ended 2-1: still a person.
      h.serve(
        apiFootballFixturesUrl(KICKOFF.toISOString().slice(0, 10)),
        JSON.stringify({ errors: [], response: [] }),
      );
      api.setMatches(afterwards({ status: 'ended', score: { home: 2, away: 1 } }));
      h.advance(60 * MINUTE);
      expect(await pass()).toMatchObject({ matched: 0, applied: 0 });
      expect(seenMatch(api)).toBe(0); // asked only once API-Football has finished the match
      expect((await resulted())?.status).toBe('scheduled');

      // The switch off: API-Football alone, and Hulusport's API is not called.
      serveApiFootball('FT', { home: 2, away: 1 });
      await switchTo(false);
      expect(await pass()).toMatchObject({ confirming: 1, held: 0 });
      h.advance(11 * MINUTE);
      expect(await pass()).toMatchObject({ applied: 1 });
      expect(seenMatch(api)).toBe(0);
      expect((await auditOf())[0]).toMatchObject({ mrx: 'absent' });
    },
    TEST_TIMEOUT,
  );

  it(
    "does not ask about a match whose ref is a retired board's number",
    async () => {
      const { api, pass } = await afterTheWhistle();
      await h.pool.query(`UPDATE events SET feed_ref = '801' WHERE feed_provider = 'hulusport'`);
      serveApiFootball('FT', { home: 2, away: 1 });
      api.setMatches(afterwards({ status: 'ended', score: { home: 0, away: 0 } }));
      expect(await pass()).toMatchObject({ confirming: 1, held: 0 });
      expect(seenMatch(api)).toBe(0);
    },
    TEST_TIMEOUT,
  );
});
