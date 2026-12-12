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
  decideBoardResult,
  decideNarobetResult,
  HOUR_MS,
  MARKET_CLOSE_LEAD_MS,
  matchApiFootballFixture,
  MIN_MATCH_DURATION_MS,
  narobetDetailEndpoint,
  narobetResult,
  parseApiFootballFixtures,
  parseNarobetDetail,
  parsePissbettFinished,
  PISSBETT_FINISHED_PAGE,
  pissbettFinishedEndpoint,
  pissbettResultFor,
  RESULTS_WINDOW_END_MS,
  SINGLE_SOURCE_CONFIRM_MS,
  type ApiFootballFixture,
  type MrzResult,
  type PissbettFinished,
} from '@vamos/scraper';
import type { ScraperContext } from '../context';
import { intervalTask, type IntervalTask } from '../lib/interval';
import { publishAfterCommit } from '../lib/publish';
import { auditScraper } from '../pipeline/common';
import { narobetGet, ProxyError } from './narobet';
import { mrpGet, type FetchLike } from './pissbett';

/**
 * Automatic results for the board matches matched by names (mr-p's pissbett1-only matches, docs/
 * plans/mr-p-board.md; before 11 Dec 2026 also Hulusport's) from API-Football, the owner's results
 * subscription (key in SCRAPER_SECRET_API_FOOTBALL, read by the fetcher, never stored), and from
 * pissbett1's own finished matches through mr-p (owner, 12 Dec 2026: "use mr-p as a result source";
 * docs/scraper.md R16).
 *
 * Every BOARD_RESULTS_INTERVAL_MS: the board events whose kickoff is between BOARD_RESULT_LAG_MS and
 * BOARD_RESULT_WINDOW_MS ago and that have no result; one request per kickoff day lists that day's
 * fixtures; each event is matched to exactly one fixture (kickoff and both team names, home as home).
 * mr-p's finished-events are read for the same kickoffs and found by the event's own id.
 * decideBoardResult weighs the two: API-Football's finished score (FT, AET, PEN: the 90-minute and
 * half-time scores) settles after BOARD_RESULT_CONFIRM_MS, after BOARD_RESULT_AGREED_MS when
 * pissbett1 confirmed the same score; a match API-Football does not have (or lists only as not
 * started) settles on pissbett1's confirmed score after BOARD_RESULT_CONFIRM_MS. A score is applied
 * (resultEvent: the bets settle) only once it has stood unchanged that long: the guard against a
 * score corrected minutes after the whistle.
 *
 * Nothing else is decided here: no result from either, a postponed, cancelled or abandoned match,
 * the two disagreeing, a real kickoff before our betting closed, a score pissbett1 may have taken
 * after extra time, or a score the event cannot take (a half-time score missing for a half-time
 * market) stays in the back office's "waiting for a result" list for a person. Once
 * BOARD_RESULT_WINDOW_MS has passed, such a match that nobody bet on is cancelled
 * (cancelStuckBoardEvents, owner's decision O-F1 of 23 Nov 2026).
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
/** API-Football's score that pissbett1 confirmed: two sources wait R4's 5 minutes (R14, R16). */
export const BOARD_RESULT_AGREED_MS = 5 * 60_000;
/** mr-p is asked only about matches that kicked off at most this long ago. */
export const MRP_RESULTS_MAX_AGE_MS = DAY_MS;
/** The fixture id recorded for a score that only pissbett1 gave (scrape_board_results). */
export const MRP_ONLY_FIXTURE_ID = 0;
/** The status recorded for a score that only pissbett1 gave. */
export const MRP_ONLY_STATUS = 'mr-p';

/** Which pending matches a pass asks about: by default all of BOARD_RESULT_WINDOW_MS. */
export interface BoardResultsPassOptions {
  /** Only matches that kicked off at most this long ago (the 2-minute pass: the result window). */
  readonly maxAgeMs?: number;
}
/** Kickoff days asked per pass (each is one request). */
const MAX_DAYS_PER_PASS = 4;
/** finished-events pages read through mr-p per pass at most (each is one call upstream). */
const MAX_MRP_PAGES_PER_PASS = 6;
/** Kickoffs further apart than this are asked in separate ranges (no pages of empty hours). */
const MRP_RANGE_GAP_MS = 2 * HOUR_MS;
/** A range reaches this far before its first and after its last kickoff (a moved match is found). */
const MRP_RANGE_MARGIN_MS = HOUR_MS;

export interface BoardResultsSummary {
  pending: number;
  /** Matched to an API-Football fixture. */
  matched: number;
  /** With a result pissbett1 confirmed (mr-p). */
  mrp: number;
  /** A finished score seen, waiting to stand long enough. */
  confirming: number;
  applied: number;
  /** Of them, on pissbett1's score alone (API-Football does not have the match). */
  appliedFromMrp: number;
  /** Left to a person: the two disagree, a kickoff before our betting closed, a doubtful score. */
  held: number;
  /** Requests that did not give fixtures (key missing or refused, limit, network). */
  failedRequests: number;
}

/** A board match as the results pass sees it: pissbett1's id and our kickoff. */
export interface MrpResultRef {
  feedRef: string;
  kickoff: Date;
}

/** Reads pissbett1's finished matches for these matches; null when mr-p was not read. */
export type MrpResultsReader = (
  refs: readonly MrpResultRef[],
) => Promise<readonly PissbettFinished[] | null>;

/** The kickoff ranges that cover `kickoffs` (ms, sorted), MRP_RANGE_GAP_MS apart at most. */
export function mrpRanges(kickoffs: readonly number[]): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = [];
  for (const at of kickoffs) {
    const last = ranges.at(-1);
    if (last !== undefined && at - MRP_RANGE_MARGIN_MS - last.to <= MRP_RANGE_GAP_MS) {
      last.to = Math.max(last.to, at + MRP_RANGE_MARGIN_MS);
    } else {
      ranges.push({ from: at - MRP_RANGE_MARGIN_MS, to: at + MRP_RANGE_MARGIN_MS });
    }
  }
  return ranges;
}

/**
 * pissbett1's finished matches around the kickoffs of `refs` (only those at most
 * MRP_RESULTS_MAX_AGE_MS old), every page up to MAX_MRP_PAGES_PER_PASS; null when mr-p is not
 * configured or did not answer (the pass then goes on with API-Football alone).
 */
export async function readMrpResults(
  ctx: ScraperContext,
  refs: readonly MrpResultRef[],
  fetchImpl: FetchLike = fetch,
): Promise<PissbettFinished[] | null> {
  if (ctx.config.scraper.pissbett.url === null) return null;
  const now = ctx.clock().getTime();
  const kickoffs = [
    ...new Set(
      refs.map((r) => r.kickoff.getTime()).filter((at) => now - at <= MRP_RESULTS_MAX_AGE_MS),
    ),
  ].sort((a, b) => a - b);
  const out: PissbettFinished[] = [];
  let pages = 0;
  try {
    for (const range of mrpRanges(kickoffs)) {
      for (let offset = 0; pages < MAX_MRP_PAGES_PER_PASS; offset += PISSBETT_FINISHED_PAGE) {
        pages += 1;
        const page = parsePissbettFinished(
          await mrpGet(
            ctx,
            pissbettFinishedEndpoint(range.from / 1000, Math.min(range.to, now) / 1000, offset),
            fetchImpl,
          ),
        );
        if (page === null) throw new Error('mr-p: the answer is not a list of finished matches');
        out.push(...page.events);
        if (page.events.length === 0 || offset + PISSBETT_FINISHED_PAGE >= page.count) break;
      }
    }
    return out;
  } catch (error) {
    ctx.logger.warn({ err: (error as Error).message }, 'mr-p results not read');
    return null;
  }
}

const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

export async function runBoardResults(
  ctx: ScraperContext,
  options: BoardResultsPassOptions = {},
  readMrp: MrpResultsReader = (refs) => readMrpResults(ctx, refs),
): Promise<BoardResultsSummary> {
  const now = ctx.clock();
  const summary: BoardResultsSummary = {
    pending: 0,
    matched: 0,
    mrp: 0,
    confirming: 0,
    applied: 0,
    appliedFromMrp: 0,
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

  /** Each day's fixtures; `complete`: the answer had no errors (a match missing is not listed). */
  const fixturesByDay = new Map<string, { fixtures: ApiFootballFixture[]; complete: boolean }>();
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
    fixturesByDay.set(day, { fixtures: parsed.fixtures, complete: parsed.errors.length === 0 });
  }

  const mrpFinished = await readMrp(pending);
  for (const event of pending) {
    const day = fixturesByDay.get(dayOf(event.kickoff));
    const found = day === undefined ? null : matchApiFootballFixture(event, day.fixtures);
    if (found !== null) summary.matched += 1;
    // A day not read, or read with errors, cannot say API-Football lacks the match.
    const fixture = found ?? (day?.complete === true ? null : 'unknown');
    const mrp = mrpFinished === null ? 'unknown' : pissbettResultFor(event.feedRef, mrpFinished);
    if (mrp !== 'unknown' && mrp !== null) summary.mrp += 1;
    const decision = decideBoardResult({
      startTime: event.kickoff,
      closeLeadMs: MARKET_CLOSE_LEAD_MS,
      fixture,
      mrp,
      singleMs: BOARD_RESULT_CONFIRM_MS,
      twoMs: BOARD_RESULT_AGREED_MS,
    });
    if (decision.kind === 'wait') continue;
    if (decision.kind !== 'apply') {
      summary.held += 1;
      ctx.logger.warn(
        {
          eventId: event.eventId,
          fixtureId: found?.id,
          mrpId: event.feedRef,
          reason: decision.kind,
          why: decision.kind === 'doubtful' ? decision.why : undefined,
        },
        'board result left to a person',
      );
      continue;
    }
    const seen: ResultSighting =
      decision.source === 'mr-p'
        ? {
            source: 'mr-p',
            fixtureId: MRP_ONLY_FIXTURE_ID,
            status: MRP_ONLY_STATUS,
            score: decision.score,
            halfTime: decision.halfTime,
          }
        : apiFootballSighting(found!);
    const done = await settleBoardResult(
      ctx,
      event.eventId,
      seen,
      now,
      { mrp: decision.mrp, mrpId: event.feedRef },
      decision.confirmMs,
    );
    if (done === 'confirming') summary.confirming += 1;
    if (done === 'applied') {
      summary.applied += 1;
      if (decision.source === 'mr-p') summary.appliedFromMrp += 1;
    }
  }
  ctx.logger.info(
    { ...summary, mrpRead: mrpFinished !== null },
    'board results from api-football and mr-p',
  );
  return summary;
}

/** A final score as the results tasks record it (scrape_board_results) before it settles. */
interface ResultSighting {
  source: 'api-football' | 'mr-p';
  /** API-Football's fixture id; MRP_ONLY_FIXTURE_ID for pissbett1's score alone. */
  fixtureId: number;
  status: string;
  score: { home: number; away: number };
  halfTime: { home: number; away: number } | null;
}

const apiFootballSighting = (fixture: ApiFootballFixture): ResultSighting => ({
  source: 'api-football',
  fixtureId: fixture.id,
  status: fixture.status,
  score: fixture.fullTime!,
  halfTime: fixture.halfTime,
});

/**
 * Records a finished score and applies it once it has stood for `confirmMs` (the bets settle),
 * audited as `scrape.board.result_applied`. A score the event cannot take (no half-time score for a
 * half-time market) is left to a person.
 */
async function settleBoardResult(
  ctx: ScraperContext,
  eventId: string,
  seen: ResultSighting,
  now: Date,
  audit: Record<string, unknown>,
  confirmMs: number = BOARD_RESULT_CONFIRM_MS,
): Promise<'confirming' | 'applied' | 'refused'> {
  const score = seen.score;
  const half = seen.halfTime;
  try {
    const outcome = await ctx.db.transaction(async (tx) => {
      const sighting = await recordBoardResultSighting(tx, {
        eventId,
        fixtureId: seen.fixtureId,
        status: seen.status,
        home: score.home,
        away: score.away,
        htHome: half?.home ?? null,
        htAway: half?.away ?? null,
        seenAt: now,
      });
      if (now.getTime() - sighting.firstSeenAt.getTime() < confirmMs) return null;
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
          source: seen.source,
          ...(seen.source === 'api-football'
            ? { fixtureId: seen.fixtureId, status: seen.status }
            : {}),
          score,
          halfTime: half,
          firstSeenAt: sighting.firstSeenAt.toISOString(),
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
      { eventId, source: seen.source, fixtureId: seen.fixtureId, err: error.message },
      'board result not applied',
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
    const done = await settleBoardResult(ctx, event.eventId, apiFootballSighting(fixture), now, {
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
  return intervalTask({
    name: 'board-results',
    intervalMs: BOARD_RESULTS_INTERVAL_MS,
    run: async () => {
      const nowMs = ctx.clock().getTime();
      const full = lastFullAt === null || nowMs - lastFullAt >= BOARD_RESULTS_FULL_PASS_MS;
      if (full) lastFullAt = nowMs;
      const pass: BoardResultsPassOptions = full ? {} : { maxAgeMs: RESULTS_WINDOW_END_MS };
      const named = await runBoardResults(ctx, pass);
      const narobet = await runNarobetResults(ctx, undefined, pass);
      // API-Football's health (service-health task, G7): failed requests, or a pass that asked.
      const failed = named.failedRequests + narobet.failedRequests;
      if (failed > 0) {
        await reportServiceFailure(
          ctx.db,
          'api-football',
          ctx.clock(),
          `${failed} result requests failed`,
        );
      } else if (named.pending + narobet.pending > 0) {
        await reportServiceOk(ctx.db, 'api-football', ctx.clock());
      }
    },
    logger: ctx.logger,
  });
}
