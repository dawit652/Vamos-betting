import {
  boardEventsWithoutResult,
  cancelStuckBoardEvent,
  markBoardResultApplied,
  narobetEventsWithoutResult,
  recordBoardResultSighting,
  reportServiceFailure,
  reportServiceOk,
  resultEvent,
  stuckBoardEventsWithoutBets,
} from '@vamos/db';
import {
  API_FOOTBALL_FINISHED,
  API_FOOTBALL_HOST,
  API_FOOTBALL_KEY_HEADER,
  API_FOOTBALL_MAX_IDS,
  API_FOOTBALL_SECRET,
  apiFootballFixturesByIdsUrl,
  apiFootballFixturesUrl,
  DAY_MS,
  decideHulusportResult,
  decideNarobetResult,
  MARKET_CLOSE_LEAD_MS,
  matchApiFootballFixture,
  MIN_MATCH_DURATION_MS,
  narobetDetailEndpoint,
  narobetResult,
  parseApiFootballFixtures,
  parseNarobetDetail,
  RESULTS_WINDOW_END_MS,
  SINGLE_SOURCE_CONFIRM_MS,
  type ApiFootballFixture,
  type MrzResult,
} from '@vamos/scraper';
import type { ScraperContext } from '../context';
import { intervalTask, type IntervalTask } from '../lib/interval';
import { publishAfterCommit } from '../lib/publish';
import { auditScraper } from '../pipeline/common';
import { hulusportReadWanted, sharedHuluClient } from './hulusport';
import { narobetGet, ProxyError } from './narobet';
import { createHulusportResultsReader, type HulusportResultsReader } from './hulusport-results';

/**
 * Automatic results for the Hulusport-only matches (owner's decision of 14 Nov 2026, docs/plans/
 * hulusport-feed.md) from API-Football, the owner's results subscription (key in
 * SCRAPER_SECRET_API_FOOTBALL, read by the fetcher, never stored).
 *
 * Every BOARD_RESULTS_INTERVAL_MS: the board events whose kickoff is between BOARD_RESULT_LAG_MS and
 * BOARD_RESULT_WINDOW_MS ago and that have no result; one request per kickoff day lists that day's
 * fixtures; each event is matched to exactly one fixture (kickoff and both team names, home as home).
 * A finished fixture (FT, AET, PEN) gives the 90-minute score and the half-time score. It is applied
 * (resultEvent: the bets settle) only once API-Football has reported the same score for at least
 * BOARD_RESULT_CONFIRM_MS. One source settles these matches: that is the owner's choice, and the wait
 * is its guard against a score corrected minutes after the whistle.
 *
 * Nothing else is decided here: no match found, a postponed, cancelled or abandoned match, or a score
 * the event cannot take (a half-time score missing for a half-time market) stays in the back office's
 * "waiting for a result" list for a person. Once BOARD_RESULT_WINDOW_MS has passed, such a match
 * that nobody bet on is cancelled (cancelStuckBoardEvents, owner's decision O-F1 of 23 Nov 2026).
 */

/**
 * Owner, 3 Dec 2026 ("settlement should not take more than 20 minutes"): a pass every 2 minutes
 * that asks only about the matches in their result window (kickoff + BOARD_RESULT_LAG_MS to
 * + RESULTS_WINDOW_END_MS), and a full pass over BOARD_RESULT_WINDOW_MS every
 * BOARD_RESULTS_FULL_PASS_MS. A pass with nothing to ask sends no request.
 */
export const BOARD_RESULTS_INTERVAL_MS = 2 * 60_000;
export const BOARD_RESULTS_FULL_PASS_MS = 15 * 60_000;
/** Do not ask before this long after kickoff: R1's shortest match (it was 2 hours). */
export const BOARD_RESULT_LAG_MS = MIN_MATCH_DURATION_MS;
/** Stop asking after this long: what is still open is left to a person. */
export const BOARD_RESULT_WINDOW_MS = 3 * DAY_MS;
/** A reported score must stand this long before it settles (R6a's wait; it was 15 minutes). */
export const BOARD_RESULT_CONFIRM_MS = SINGLE_SOURCE_CONFIRM_MS;

/** Which pending matches a pass asks about: by default all of BOARD_RESULT_WINDOW_MS. */
export interface BoardResultsPassOptions {
  /** Only matches that kicked off at most this long ago (the 2-minute pass: the result window). */
  readonly maxAgeMs?: number;
  /**
   * Hulusport's API as a second source for Hulusport-only matches (docs/scraper.md R14): asked only
   * about the matches API-Football has finished. Without it, API-Football decides alone.
   */
  readonly huluResults?: HulusportResultsReader;
}
/** Kickoff days asked per pass (each is one request). */
const MAX_DAYS_PER_PASS = 4;

export interface BoardResultsSummary {
  pending: number;
  /** Matched to an API-Football fixture. */
  matched: number;
  /** A finished score seen, waiting to stand for BOARD_RESULT_CONFIRM_MS. */
  confirming: number;
  applied: number;
  /** Left to a person: Hulusport's API gave another score, or says the match was cancelled. */
  held: number;
  /** Requests that did not give fixtures (key missing or refused, limit, network). */
  failedRequests: number;
}

const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

export async function runBoardResults(
  ctx: ScraperContext,
  options: BoardResultsPassOptions = {},
): Promise<BoardResultsSummary> {
  const now = ctx.clock();
  const summary: BoardResultsSummary = {
    pending: 0,
    matched: 0,
    confirming: 0,
    applied: 0,
    held: 0,
    failedRequests: 0,
  };
  const pending = await boardEventsWithoutResult(ctx.db, {
    now,
    lagMs: BOARD_RESULT_LAG_MS,
    maxAgeMs: options.maxAgeMs ?? BOARD_RESULT_WINDOW_MS,
    limit: 500,
  });
  summary.pending = pending.length;
  if (pending.length === 0) return summary;

  const fixturesByDay = new Map<string, ApiFootballFixture[]>();
  for (const day of [...new Set(pending.map((e) => dayOf(e.kickoff)))].slice(
    0,
    MAX_DAYS_PER_PASS,
  )) {
    const url = apiFootballFixturesUrl(day);
    // Always the full body: a 304 would leave nothing to match against.
    await ctx.fetcher.forgetValidators(url);
    const result = await ctx.fetcher.fetch(
      {
        url,
        purpose: 'results',
        auth: { header: API_FOOTBALL_KEY_HEADER, secret: API_FOOTBALL_SECRET },
      },
      { allowedHosts: [API_FOOTBALL_HOST], sourceKey: 'api-football-board-results' },
    );
    if (result.kind !== 'ok') {
      summary.failedRequests += 1;
      ctx.logger.warn(
        { day, result: result.kind, reason: 'reason' in result ? result.reason : undefined },
        'api-football results request failed',
      );
      continue;
    }
    const parsed = parseApiFootballFixtures(new TextDecoder().decode(result.body));
    if (parsed === null || parsed.errors.length > 0) {
      summary.failedRequests += 1;
      ctx.logger.warn(
        { day, errors: parsed?.errors ?? ['not a fixtures response'] },
        'api-football results refused',
      );
      if (parsed === null || parsed.fixtures.length === 0) continue;
    }
    fixturesByDay.set(day, parsed.fixtures);
  }

  const finished: Array<{ event: (typeof pending)[number]; fixture: ApiFootballFixture }> = [];
  for (const event of pending) {
    const fixtures = fixturesByDay.get(dayOf(event.kickoff));
    if (fixtures === undefined) continue;
    const fixture = matchApiFootballFixture(event, fixtures);
    if (fixture === null) continue;
    summary.matched += 1;
    if (
      !(API_FOOTBALL_FINISHED as readonly string[]).includes(fixture.status) ||
      fixture.fullTime === null
    ) {
      continue;
    }
    finished.push({ event, fixture });
  }

  // Hulusport's API as a second source: asked only about what API-Football has finished. A failed
  // read gives no opinion (API-Football alone, as before), never a failed pass.
  let opinions: Awaited<ReturnType<HulusportResultsReader>> = new Map();
  if (options.huluResults !== undefined && finished.length > 0) {
    try {
      opinions = await options.huluResults(
        finished.map((f) => ({
          eventId: f.event.eventId,
          feedRef: f.event.feedRef,
          kickoff: f.event.kickoff,
        })),
      );
    } catch (error) {
      ctx.logger.warn({ err: error }, 'hulusport results: no second opinion this pass');
    }
  }
  for (const { event, fixture } of finished) {
    const decision = decideHulusportResult({
      fixture,
      hulusport: opinions.get(event.eventId) ?? null,
      now,
    });
    if (decision.kind === 'wait') continue;
    if (decision.kind === 'disagrees') {
      summary.held += 1;
      ctx.logger.warn(
        { eventId: event.eventId, fixtureId: fixture.id, mrx: decision.hulusport },
        'hulusport result left to a person: the second source differs',
      );
      continue;
    }
    const done = await settleBoardResult(
      ctx,
      event.eventId,
      fixture,
      now,
      { mrx: decision.opinion },
      decision.confirmMs,
    );
    if (done === 'confirming') summary.confirming += 1;
    if (done === 'applied') summary.applied += 1;
  }
  ctx.logger.info({ ...summary }, 'hulusport results from api-football');
  return summary;
}

/**
 * Records a finished score and applies it once it has stood for BOARD_RESULT_CONFIRM_MS (the bets
 * settle), audited as `scrape.board.result_applied`. A score the event cannot take (no half-time
 * score for a half-time market) is left to a person.
 */
async function settleBoardResult(
  ctx: ScraperContext,
  eventId: string,
  fixture: ApiFootballFixture,
  now: Date,
  audit: Record<string, unknown>,
  confirmMs: number = BOARD_RESULT_CONFIRM_MS,
): Promise<'confirming' | 'applied' | 'refused'> {
  const score = fixture.fullTime!;
  const half = fixture.halfTime;
  try {
    const outcome = await ctx.db.transaction(async (tx) => {
      const seen = await recordBoardResultSighting(tx, {
        eventId,
        fixtureId: fixture.id,
        status: fixture.status,
        home: score.home,
        away: score.away,
        htHome: half?.home ?? null,
        htAway: half?.away ?? null,
        seenAt: now,
      });
      if (now.getTime() - seen.firstSeenAt.getTime() < confirmMs) return null;
      const result = await resultEvent(tx, eventId, {
        status: 'finished',
        score: {
          home: score.home,
          away: score.away,
          htHome: half?.home ?? null,
          htAway: half?.away ?? null,
        },
      });
      await markBoardResultApplied(tx, eventId, now);
      await auditScraper(tx, {
        action: 'scrape.board.result_applied',
        targetType: 'event',
        targetId: eventId,
        metadata: {
          source: 'api-football',
          fixtureId: fixture.id,
          status: fixture.status,
          score,
          halfTime: half,
          firstSeenAt: seen.firstSeenAt.toISOString(),
          outcome: result.outcome,
          ...audit,
        },
      });
      return result;
    });
    if (outcome === null) return 'confirming';
    await publishAfterCommit(ctx.redis, outcome.messages, ctx.channel, ctx.logger);
    return 'applied';
  } catch (error) {
    // A score the event cannot take (no half-time score for a half-time market): a person decides.
    if (!(error instanceof RangeError)) throw error;
    ctx.logger.warn(
      { eventId, fixtureId: fixture.id, err: error.message },
      'api-football result not applied',
    );
    return 'refused';
  }
}

export interface NarobetResultsSummary {
  pending: number;
  /** Found at API-Football by fixture id. */
  matched: number;
  confirming: number;
  applied: number;
  /** Left to a person: started before our betting closed, or mr-z confirmed another score. */
  held: number;
  failedRequests: number;
}

/** Narobet details read per results pass at most, for the cross-check. */
const MAX_RESULT_DETAILS = 50;

/** A Narobet-only match whose result is cross-checked: Narobet's id and API-Football's. */
export interface NarobetResultRef {
  feedRef: string;
  fixtureId: number;
}

/**
 * Narobet's own result of each match (its detail, through mr-z1), by API-Football fixture id, for
 * the cross-check; null when mr-z1 is not configured or did not answer. A match Narobet no longer
 * has, or whose detail names another fixture, is left out.
 */
async function readNarobetResults(
  ctx: ScraperContext,
  refs: readonly NarobetResultRef[],
): Promise<Map<number, MrzResult> | null> {
  if (ctx.config.scraper.narobet.url === null) return null;
  const out = new Map<number, MrzResult>();
  try {
    for (const ref of refs.slice(0, MAX_RESULT_DETAILS)) {
      let body: string;
      try {
        body = await narobetGet(ctx, narobetDetailEndpoint(ref.feedRef));
      } catch (error) {
        if (error instanceof ProxyError && error.upstreamStatus === 404) continue;
        throw error;
      }
      const detail = parseNarobetDetail(body);
      if (detail === null || detail === 'gone' || detail.apiId !== ref.fixtureId) continue;
      out.set(ref.fixtureId, narobetResult(detail, ctx.clock()));
    }
    return out;
  } catch (error) {
    ctx.logger.warn({ err: (error as Error).message }, 'mr-z1 results not read: no cross-check');
    return null;
  }
}

/**
 * Automatic results for the Narobet-only matches (docs/plans/narobet-events.md): each carries
 * API-Football's fixture id, so it is looked up by it (`/fixtures?ids=`, API_FOOTBALL_MAX_IDS per
 * request), never by names. decideNarobetResult decides: wait, apply (after BOARD_RESULT_CONFIRM_MS),
 * or leave to a person (started before our betting closed; Narobet confirmed another 90-minute
 * score). Narobet's result is read through mr-z1, only for matches API-Football says are finished.
 */
export async function runNarobetResults(
  ctx: ScraperContext,
  fetchMrzResults: (refs: readonly NarobetResultRef[]) => Promise<Map<number, MrzResult> | null> = (
    refs,
  ) => readNarobetResults(ctx, refs),
  options: BoardResultsPassOptions = {},
): Promise<NarobetResultsSummary> {
  const now = ctx.clock();
  const summary: NarobetResultsSummary = {
    pending: 0,
    matched: 0,
    confirming: 0,
    applied: 0,
    held: 0,
    failedRequests: 0,
  };
  const pending = await narobetEventsWithoutResult(ctx.db, {
    now,
    lagMs: BOARD_RESULT_LAG_MS,
    maxAgeMs: options.maxAgeMs ?? BOARD_RESULT_WINDOW_MS,
    limit: 500,
  });
  summary.pending = pending.length;
  const ids = [...new Set(pending.flatMap((e) => (e.fixtureId === null ? [] : [e.fixtureId])))];
  if (ids.length === 0) return summary;

  const fixtures = new Map<number, ApiFootballFixture>();
  for (let i = 0; i < ids.length; i += API_FOOTBALL_MAX_IDS) {
    const url = apiFootballFixturesByIdsUrl(ids.slice(i, i + API_FOOTBALL_MAX_IDS));
    await ctx.fetcher.forgetValidators(url);
    const result = await ctx.fetcher.fetch(
      {
        url,
        purpose: 'results',
        auth: { header: API_FOOTBALL_KEY_HEADER, secret: API_FOOTBALL_SECRET },
      },
      { allowedHosts: [API_FOOTBALL_HOST], sourceKey: 'api-football-board-results' },
    );
    if (result.kind !== 'ok') {
      summary.failedRequests += 1;
      ctx.logger.warn(
        { result: result.kind, reason: 'reason' in result ? result.reason : undefined },
        'api-football results request failed',
      );
      continue;
    }
    const parsed = parseApiFootballFixtures(new TextDecoder().decode(result.body));
    if (parsed === null || parsed.errors.length > 0) {
      summary.failedRequests += 1;
      ctx.logger.warn(
        { errors: parsed?.errors ?? ['not a fixtures response'] },
        'api-football results refused',
      );
      if (parsed === null) continue;
    }
    for (const fixture of parsed.fixtures) fixtures.set(fixture.id, fixture);
  }

  // Narobet's own result only where API-Football's says finished (any other match waits anyway).
  const refs = pending.flatMap((e) => {
    const fixture = e.fixtureId === null ? undefined : fixtures.get(e.fixtureId);
    return fixture !== undefined &&
      (API_FOOTBALL_FINISHED as readonly string[]).includes(fixture.status)
      ? [{ feedRef: e.feedRef, fixtureId: fixture.id }]
      : [];
  });
  const mrz = refs.length === 0 ? new Map<number, MrzResult>() : await fetchMrzResults(refs);
  for (const event of pending) {
    if (event.fixtureId === null) continue;
    const fixture = fixtures.get(event.fixtureId);
    if (fixture === undefined) continue;
    summary.matched += 1;
    const decision = decideNarobetResult({
      startTime: event.kickoff,
      closeLeadMs: MARKET_CLOSE_LEAD_MS,
      fixture,
      mrz: mrz?.get(event.fixtureId) ?? null,
    });
    if (decision.kind === 'wait') continue;
    if (decision.kind !== 'apply') {
      summary.held += 1;
      ctx.logger.warn(
        { eventId: event.eventId, fixtureId: fixture.id, reason: decision.kind },
        'narobet result left to a person',
      );
      continue;
    }
    const done = await settleBoardResult(ctx, event.eventId, fixture, now, {
      board: 'narobet',
      mrz: mrz === null ? 'not read' : mrz.has(event.fixtureId) ? 'agrees' : 'absent',
    });
    if (done === 'confirming') summary.confirming += 1;
    if (done === 'applied') summary.applied += 1;
  }
  ctx.logger.info({ ...summary }, 'narobet results from api-football');
  return summary;
}

/** The interval task, or null without an API-Football key in the scraper's environment. */
/** Stuck board matches cancelled per pass at most (the rest wait for the next pass). */
const MAX_STUCK_CANCELS_PER_PASS = 100;

export interface StuckBoardEventsSummary {
  stuck: number;
  cancelled: number;
}

/**
 * Owner's decision of 23 Nov 2026 (O-F1, docs/plans/feed-gaps-2026-11-23.md): a board match
 * (Hulusport-only or Narobet-only) still without a result BOARD_RESULT_WINDOW_MS after kickoff,
 * that nobody bet on (no bet leg, online or shop, and no jackpot game), is cancelled: every market
 * void, no money moves. Audited `scrape.board.stuck_cancelled`. A match with a bet stays in the
 * back office's "waiting for a result" list for a person.
 */
export async function cancelStuckBoardEvents(
  ctx: ScraperContext,
): Promise<StuckBoardEventsSummary> {
  const now = ctx.clock();
  const stuck = await stuckBoardEventsWithoutBets(ctx.db, {
    now,
    olderThanMs: BOARD_RESULT_WINDOW_MS,
    limit: MAX_STUCK_CANCELS_PER_PASS,
  });
  const summary: StuckBoardEventsSummary = { stuck: stuck.length, cancelled: 0 };
  for (const event of stuck) {
    const outcome = await ctx.db.transaction(async (tx) => {
      const result = await cancelStuckBoardEvent(tx, event.eventId, {
        now,
        olderThanMs: BOARD_RESULT_WINDOW_MS,
      });
      if (result === null) return null;
      await auditScraper(tx, {
        action: 'scrape.board.stuck_cancelled',
        targetType: 'event',
        targetId: event.eventId,
        metadata: {
          feedProvider: event.feedProvider,
          kickoff: event.kickoff.toISOString(),
          rule: 'O-F1: no result 3 days after kickoff, no bets',
          marketsVoided: result.marketsVoided,
        },
      });
      return result;
    });
    if (outcome === null) continue;
    summary.cancelled += 1;
    await publishAfterCommit(ctx.redis, outcome.messages, ctx.channel, ctx.logger);
  }
  if (summary.stuck > 0) ctx.logger.info({ ...summary }, 'stuck board matches cancelled');
  return summary;
}

/** Cancels stuck board matches every BOARD_RESULTS_INTERVAL_MS (no key needed: nothing is fetched). */
export function stuckBoardEventsTask(ctx: ScraperContext): IntervalTask {
  return intervalTask({
    name: 'stuck-board-matches',
    intervalMs: BOARD_RESULTS_INTERVAL_MS,
    run: () => cancelStuckBoardEvents(ctx),
    logger: ctx.logger,
  });
}

export function boardResultsTask(ctx: ScraperContext): IntervalTask | null {
  if ((process.env[API_FOOTBALL_SECRET] ?? '').trim() === '') return null;
  /** When the last full pass started (per process: a restart begins with one). */
  let lastFullAt: number | null = null;
  // Hulusport's API as the second source, while SCRAPER_HULU_URL is not `off`.
  const huluResults =
    ctx.config.scraper.hulu.url === null
      ? undefined
      : createHulusportResultsReader(ctx, sharedHuluClient(ctx), {
          wanted: () => hulusportReadWanted(ctx),
        });
  return intervalTask({
    name: 'hulusport-results',
    intervalMs: BOARD_RESULTS_INTERVAL_MS,
    run: async () => {
      const nowMs = ctx.clock().getTime();
      const full = lastFullAt === null || nowMs - lastFullAt >= BOARD_RESULTS_FULL_PASS_MS;
      if (full) lastFullAt = nowMs;
      const pass: BoardResultsPassOptions = full ? {} : { maxAgeMs: RESULTS_WINDOW_END_MS };
      const hulusport = await runBoardResults(ctx, { ...pass, huluResults });
      const narobet = await runNarobetResults(ctx, undefined, pass);
      // API-Football's health (service-health task, G7): failed requests, or a pass that asked.
      const failed = hulusport.failedRequests + narobet.failedRequests;
      if (failed > 0) {
        await reportServiceFailure(
          ctx.db,
          'api-football',
          ctx.clock(),
          `${failed} result requests failed`,
        );
      } else if (hulusport.pending + narobet.pending > 0) {
        await reportServiceOk(ctx.db, 'api-football', ctx.clock());
      }
    },
    logger: ctx.logger,
  });
}
