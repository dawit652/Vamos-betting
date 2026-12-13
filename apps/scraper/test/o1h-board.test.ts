import { isBoardPricedKey } from '@vamos/core';
import { setBoardPricing, upsertBoardOdds, type BoardName } from '@vamos/db';
import { pissbettPricesMaxAgeMs } from '@vamos/scraper';
import { afterEach, describe, expect, it } from 'vitest';
import { backedByMarket, priceEvent } from '../src/pipeline/event-pricing';
import { promoteFixtures } from '../src/pipeline/promote-fixtures';
import { repriceScheduledEvents } from '../src/pipeline/reprice';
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
 * Rule O1h (the owner's locked odds, 16-18 Nov 2026; for mr-p and mr-r since 13 Dec 2026: "if mr-p
 * or mr-r provide price take their price by compare the better one, if one of them have the price
 * take that price"): a match of ours whose teams are not calibrated waits for a person, because the
 * model would price it from empty ratings. With a fresh board linked to it, the whole book is priced
 * from the board's expected goals (the better board when both quote it), the match is handed over
 * for opening like a strong market (O1m), and it is suspended (A2) once the board is no longer
 * fresh. Everything is SYNTHETIC.
 */

const actor = { system: 'test' };

let h: Harness;
afterEach(async () => {
  await h?.close();
}, SETUP_TIMEOUT);

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await h.pool.query<T>(sql, params)).rows;

const book = (type: string, line: string | null, prices: Record<string, number>) => ({
  type,
  line,
  prices: Object.entries(prices).map(([code, odds]) => ({
    code,
    priceMilli: Math.round(odds * 1000),
  })),
});
const X12 = book('1x2', null, { 1: 2.05, X: 3.4, 2: 3.6 });
const OU = book('ou', '2.5', { over: 1.9, under: 1.9 });
const BTTS = book('btts', null, { yes: 1.75, no: 2.0 });

/** Our match Arsenal v Chelsea with teams that are not calibrated: betting closed. */
async function uncalibratedEvent(): Promise<{
  id: string;
  feedRef: string;
  home: string;
  away: string;
}> {
  h = await createHarness({ calibrated: false });
  h.serve(URL_A, ofDoc([ARSENAL_CHELSEA_OF]));
  h.serve(URL_B, jsonDoc([ARSENAL_CHELSEA_JSON]));
  await h.run('src-a');
  await h.run('src-b');
  expect((await promoteFixtures(h.ctx)).created).toBe(1);
  const [event] = await rows<{
    id: string;
    feed_ref: string;
    betting_open: boolean;
    home: string;
    away: string;
  }>(
    `SELECT id, feed_ref, betting_open, home_team_id AS home, away_team_id AS away
       FROM events WHERE feed_provider = 'scraped'`,
  );
  expect(event!.betting_open).toBe(false);
  return { id: event!.id, feedRef: event!.feed_ref, home: event!.home, away: event!.away };
}

/** A board's fresh row of the match, linked to the event (as its reader links it). */
async function link(
  board: BoardName,
  event: { id: string; home: string; away: string },
  markets: ReturnType<typeof book>[],
) {
  await h.ctx.db.transaction((tx) =>
    upsertBoardOdds(tx, [
      {
        sourceKey: `${board}:${board === 'pissbett' ? 8001 : 9001}`,
        board,
        competitionRaw: 'England - Premier League',
        homeRaw: 'Arsenal',
        awayRaw: 'Chelsea',
        kickoff: KICKOFF,
        homeTeamId: event.home,
        awayTeamId: event.away,
        eventId: event.id,
        markets,
        pricesAt: h.now(),
        observedAt: h.now(),
        fixtureId: null,
      },
    ]),
  );
}

const pricing = (board: BoardName, enabled: boolean) =>
  h.ctx.db.transaction((tx) => setBoardPricing(tx, board, enabled, actor));

describe('rule O1h: uncalibrated matches priced from mr-p or mr-r', () => {
  it(
    'prices the whole match from mr-p, hands it over for opening, and suspends it when mr-p goes stale',
    async () => {
      const event = await uncalibratedEvent();
      const waiting = await rows<{ kind: string }>(
        `SELECT kind FROM scrape_review_items WHERE subject_key = $1 AND status = 'open'`,
        [event.feedRef],
      );
      expect(waiting.map((r) => r.kind)).toContain('ratings_uncalibrated');

      // mr-p links to the match; with its pricing switch on the next re-price takes its goals.
      await link('pissbett', event, [X12, OU]);
      await pricing('pissbett', true);
      expect((await repriceScheduledEvents(h.ctx)).failed).toBe(0);
      const [stamp] = await rows<{ ratings_key: string }>(
        `SELECT ratings_key FROM scrape_event_pricing WHERE event_id = $1`,
        [event.id],
      );
      expect(isBoardPricedKey(stamp!.ratings_key)).toBe(true);

      // Handed over: the uncalibrated request is closed and an opening request is open, as for a
      // strong market (a person, or F7b in a league with auto open, opens it); the same check a
      // person's "Open betting" and F7b make holds: board prices back opening.
      const after = await rows<{ kind: string }>(
        `SELECT kind FROM scrape_review_items WHERE subject_key = $1 AND status = 'open'`,
        [event.feedRef],
      );
      expect(after.map((r) => r.kind)).not.toContain('ratings_uncalibrated');
      expect(after.map((r) => r.kind)).toContain('odds_approval');
      const input = {
        competitionPricingSource: 'model' as const,
        eventId: event.id,
        homeRatings: null,
        awayRatings: null,
        minRatingMatches: h.ctx.config.scraper.minRatingMatches,
        now: h.now(),
      };
      expect(await backedByMarket(h.ctx.db, input)).toBe(true);

      // Stale board: the prices made from it stop (A2), and nothing backs opening any more.
      h.advance(pissbettPricesMaxAgeMs(KICKOFF, h.now()) + MINUTE);
      const later = await repriceScheduledEvents(h.ctx);
      expect(later.suspended).toBe(1);
      const statuses = await rows<{ status: string; suspended_by: string | null }>(
        `SELECT status, suspended_by FROM markets WHERE event_id = $1`,
        [event.id],
      );
      expect(statuses.every((m) => m.status === 'suspended' && m.suspended_by === 'feed')).toBe(
        true,
      );
      expect(await backedByMarket(h.ctx.db, { ...input, now: h.now() })).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    'both boards: the better one (more markets) prices it; one board alone prices it; switched off, the model',
    async () => {
      const event = await uncalibratedEvent();
      const input = {
        competitionPricingSource: 'model' as const,
        eventId: event.id,
        homeRatings: null,
        awayRatings: null,
        minRatingMatches: h.ctx.config.scraper.minRatingMatches,
        now: h.now(),
      };
      await link('pissbett', event, [X12, OU]);
      await link('meribets', event, [X12, OU, BTTS]);
      await pricing('pissbett', true);
      await pricing('meribets', true);
      // Both quote it: mr-r covers more markets.
      expect(await priceEvent(h.ctx.db, input)).toMatchObject({
        source: 'market',
        backsOpening: true,
        bookmakers: ['meribets'],
      });
      // Only mr-p's switch on: mr-p alone.
      await pricing('meribets', false);
      expect(await priceEvent(h.ctx.db, input)).toMatchObject({
        source: 'market',
        bookmakers: ['pissbett'],
      });
      expect(isBoardPricedKey((await priceEvent(h.ctx.db, input)).key)).toBe(true);
      // Both off: the model, which cannot open betting for these teams.
      await pricing('pissbett', false);
      const model = await priceEvent(h.ctx.db, input);
      expect(model).toMatchObject({ source: 'model', backsOpening: false });
      expect(isBoardPricedKey(model.key)).toBe(false);
    },
    TEST_TIMEOUT,
  );
});
