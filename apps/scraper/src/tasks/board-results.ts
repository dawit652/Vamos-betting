import type { OwnerAlertInput } from '@vamos/core';
import {
  boardEventsWithoutResult,
  cancelStuckBoardEvent,
  closeReviewItemsOfEvent,
  enqueueOwnerAlert,
  getEventExposure,
  markBoardResultApplied,
  moveBoardEventStart,
  narobetEventsWithoutResult,
  ourEventsOnBoards,
  recordBoardResultSighting,
  apiFootballSwitchedOn,
  reportServiceFailure,
  reportServiceOk,
  halfTimeMarketsOf,
  resultEvent,
  stuckBoardEventsWithoutBets,
  voidPostponedEvent,
} from '@vamos/db';
import {
  API_FOOTBALL_HOST,
  API_FOOTBALL_KEY_HEADER,
  API_FOOTBALL_MAX_IDS,
  API_FOOTBALL_SECRET,
  apiFootballFixturesByIdsUrl,
  apiFootballFixturesUrl,
  BOARD_OVERRULED_CONFIRM_MS,
  boardPostponedVoid,
  DAY_MS,
  decideBoardResult,
  decideNarobetResult,
  HOUR_MS,
  MARKET_CLOSE_LEAD_MS,
  matchApiFootballFixture,
  meribetsFinished,
  mrrResultsPath,
  parseMrrResultsPage,
  MIN_MATCH_DURATION_MS,
  parseApiFootballFixtures,
  parsePissbettFinished,
  PISSBETT_FINISHED_PAGE,
  pissbettFinishedEndpoint,
  pissbettNotPlayedFor,
  pissbettResultFor,
  pissbettUnconfirmedFor,
  POSTPONED_VOID_AFTER_MS,
  RESULTS_WINDOW_END_MS,
  sameMatchLikely,
  SINGLE_SOURCE_CONFIRM_MS,
  type ApiFootballFixture,
  type BoardPostponedReport,
  type MrrResult,
  type PissbettFinished,
  type PissbettNotPlayed,
} from '@vamos/scraper';
import type { ScraperContext } from '../context';
import { intervalTask, type IntervalTask } from '../lib/interval';
import { publishAfterCommit } from '../lib/publish';
import { auditScraper } from '../pipeline/common';
import {
  enabledResultBoards,
  recordOurBoardResults,
  type OurBoardResultsSummary,
} from './board-our-results';
import { mrrGet } from './meribets';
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
 * R27 (owner, 18 Dec 2026: "mr-p should settle results for matches it priced, api football is main
 * supporter for results"): pissbett1 confirming another score than API-Football's final one no
 * longer goes to a person: API-Football's score settles once it has stood BOARD_OVERRULED_CONFIRM_MS
 * and the owner hears of it on Telegram (alarm `result_board_overruled`), never pissbett1's. A match
 * whose board kickoff was wrong is found at API-Football by its two teams on the same day and takes
 * API-Football's kickoff when it settles (a real kickoff before our betting closed stays with a
 * person: late bets). A cup match on pissbett1's score alone settles only when its score was first
 * seen within CUP_CONFIRMED_ON_TIME_MS of the kickoff (it ended in 90 minutes).
 *
 * Nothing else is decided here: no result from either, a cancelled or abandoned match, the two
 * disagreeing where API-Football has no final score, a real kickoff before our betting closed, a
 * score pissbett1 may have taken after extra time, or a score the event cannot take (a half-time
 * score missing for a half-time market) stays in the back office's "waiting for a result" list for
 * a person. A postponed match is voided 5 hours after kickoff (R26) on API-Football's PST or on
 * pissbett1 closing it without a score (M1). Once BOARD_RESULT_WINDOW_MS has passed, such a match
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
/** A match an open bet or a jackpot game depends on is looked for this far back (owner, 14 Dec 2026). */
export const BOARD_RESULT_AT_STAKE_WINDOW_MS = 14 * DAY_MS;
/** A reported score must stand this long before it settles (R6a's wait; it was 15 minutes). */
export const BOARD_RESULT_CONFIRM_MS = SINGLE_SOURCE_CONFIRM_MS;
/** API-Football's score that pissbett1 confirmed: two sources wait R4's 5 minutes (R14, R16). */
export const BOARD_RESULT_AGREED_MS = 5 * 60_000;
/**
 * pissbett1's UNCONFIRMED score alone, with nothing against it (no other entry of the match with
 * another score, no other source disagreeing), settles once it has stood this long (owner, 13 Dec
 * 2026: "entering score results should be the last solution, the system should handle it 100% by
 * itself"). On 12 Dec about 9% of its finished matches never got confirmed.
 */
export const BOARD_RESULT_UNCONFIRMED_MS = 2 * 60 * 60_000;
/** mr-p is asked only about matches that kicked off at most this long ago. */
export const MRP_RESULTS_MAX_AGE_MS = DAY_MS;
/** The fixture id recorded for a score that only pissbett1 gave (scrape_board_results). */
export const MRP_ONLY_FIXTURE_ID = 0;
/** The status recorded for a score that only pissbett1 gave. */
export const MRP_ONLY_STATUS = 'mr-p';
/** The status recorded for a score that only meribets gave. */
export const MRR_ONLY_STATUS = 'mr-r';

/** Which pending matches a pass asks about: by default all of BOARD_RESULT_WINDOW_MS. */
export interface BoardResultsPassOptions {
  /** Only matches that kicked off at most this long ago (the 2-minute pass: the result window). */
  readonly maxAgeMs?: number;
  /**
   * False without API-Football's key (owner, 13 Dec 2026: the subscription ends): it is not asked,
   * and has no match at all, so each board's own score decides. Default true.
   */
  apiFootball?: boolean;
}
/** Kickoff days asked per pass (each is one request). */
const MAX_DAYS_PER_PASS = 4;
/**
 * finished-events pages read through mr-p per pass at most (each is one call upstream). pissbett1
 * lists the newest kickoff first, so a cap the day outgrows hides the oldest matches for good: on
 * Saturday 12 Dec 2026 it listed 786 finished matches between 09:00 and 20:00 UTC, and the cap of 6
 * pages (600) left matches like Trinity Starlets (position 748) without a result. 20 pages cover a
 * full Saturday.
 */
const MAX_MRP_PAGES_PER_PASS = 20;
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
  /** With a final score meribets gave (mr-r). */
  mrr: number;
  /** A finished score seen, waiting to stand long enough. */
  confirming: number;
  applied: number;
  /** Of them, on pissbett1's score alone (API-Football does not have the match). */
  appliedFromMrp: number;
  /** Of them, on meribets' score alone. */
  appliedFromMrr: number;
  /** Of them, on API-Football's score over pissbett1's other one (R27; the owner is told). */
  overruled?: number;
  /** Of them, with API-Football's kickoff in place of the board's (R27). */
  kickoffsMoved?: number;
  /**
   * Left to a person: the two disagree where API-Football has no final score, a kickoff before our
   * betting closed, a doubtful score, a cup match's score not confirmed on time.
   */
  held: number;
  /**
   * Voided as postponed 5 hours after kickoff (R26): API-Football still says postponed, or (M1)
   * pissbett1 closed the match without a score.
   */
  postponedVoided: number;
  /** Requests that did not give fixtures (key missing or refused, limit, network). */
  failedRequests: number;
  /** Our own matches the boards list: their confirmed scores written as observations (R17). */
  ours?: OurBoardResultsSummary;
}

/** A board match as the results pass sees it: pissbett1's id and our kickoff. */
export interface MrpResultRef {
  feedRef: string;
  kickoff: Date;
}

/**
 * pissbett1's finished-events as read through mr-p: the matches with a score, and those it closed
 * without one (M1: not played there).
 */
export interface MrpResults {
  finished: PissbettFinished[];
  notPlayed: PissbettNotPlayed[];
}

/** Reads pissbett1's finished matches for these matches; null when mr-p was not read. */
export type MrpResultsReader = (refs: readonly MrpResultRef[]) => Promise<MrpResults | null>;

/** Reads meribets' final scores (by its match id); null when mr-r is not configured or did not answer. */
export type MrrResultsReader = () => Promise<ReadonlyMap<string, PissbettFinished> | null>;

/** mr-r's results read so far (its cursor and every result it kept), per scraper context. */
const mrrStates = new WeakMap<object, { next: number | null; results: Map<string, MrrResult> }>();
/** Results older than this (by kickoff) are forgotten (mr-r keeps them 48 hours). */
const MRR_RESULTS_KEEP_MS = 4 * DAY_MS;

/**
 * meribets' confirmed final scores through mr-r (`/api/results`, read on from its cursor; a reset
 * starts over), as meribetsFinished makes them: the 90-minute score of its two halves.
 */
export async function readMrrResults(
  ctx: ScraperContext,
  fetchImpl?: FetchLike,
): Promise<ReadonlyMap<string, PissbettFinished> | null> {
  if (ctx.config.scraper.meribets.url === null) return null;
  let state = mrrStates.get(ctx);
  if (state === undefined) {
    state = { next: null, results: new Map() };
    mrrStates.set(ctx, state);
  }
  try {
    for (let pages = 0; pages < 5; pages++) {
      const page = parseMrrResultsPage(await mrrGet(ctx, mrrResultsPath(state.next), fetchImpl));
      if (page === null) throw new Error('mr-r: the answer is not its results');
      if (state.next === null || page.reset) state.results = new Map();
      for (const result of page.results) state.results.set(result.id, result);
      state.next = page.next;
      if (!page.more) break;
    }
  } catch (error) {
    ctx.logger.warn({ err: (error as Error).message }, 'mr-r results not read');
    return null;
  }
  const oldest = ctx.clock().getTime() - MRR_RESULTS_KEEP_MS;
  const out = new Map<string, PissbettFinished>();
  for (const [id, result] of state.results) {
    if (result.kickoff !== null && result.kickoff.getTime() < oldest) {
      state.results.delete(id);
      continue;
    }
    const finished = meribetsFinished(result);
    if (finished !== null && finished.confirmed) out.set(id, finished);
  }
  return out;
}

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
): Promise<MrpResults | null> {
  if (ctx.config.scraper.pissbett.url === null) return null;
  const now = ctx.clock().getTime();
  const kickoffs = [
    ...new Set(
      refs.map((r) => r.kickoff.getTime()).filter((at) => now - at <= MRP_RESULTS_MAX_AGE_MS),
    ),
  ].sort((a, b) => a - b);
  const out: MrpResults = { finished: [], notPlayed: [] };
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
        out.finished.push(...page.events);
        out.notPlayed.push(...page.notPlayed);
        if (page.listed === 0 || offset + PISSBETT_FINISHED_PAGE >= page.count) break;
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
  readMrr: MrrResultsReader = () => readMrrResults(ctx),
): Promise<BoardResultsSummary> {
  const now = ctx.clock();
  const summary: BoardResultsSummary = {
    pending: 0,
    matched: 0,
    mrp: 0,
    mrr: 0,
    confirming: 0,
    applied: 0,
    appliedFromMrp: 0,
    appliedFromMrr: 0,
    held: 0,
    postponedVoided: 0,
    failedRequests: 0,
  };
  const pending = await boardEventsWithoutResult(ctx.db, {
    now,
    lagMs: BOARD_RESULT_LAG_MS,
    maxAgeMs: options.maxAgeMs ?? BOARD_RESULT_WINDOW_MS,
    // A full pass also looks for older matches an open bet depends on (owner, 14 Dec 2026).
    ...(options.maxAgeMs === undefined ? { atStakeMaxAgeMs: BOARD_RESULT_AT_STAKE_WINDOW_MS } : {}),
    limit: 500,
  });
  summary.pending = pending.length;
  // Our own matches the boards list, for the boards whose result source is on (R17).
  const resultBoards = await enabledResultBoards(ctx);
  const ours = await ourEventsOnBoards(ctx.db, {
    now,
    lagMs: BOARD_RESULT_LAG_MS,
    maxAgeMs: options.maxAgeMs ?? BOARD_RESULT_WINDOW_MS,
    boards: resultBoards,
    limit: 1000,
  });
  if (pending.length === 0 && ours.length === 0) return summary;

  /** Each day's fixtures; `complete`: the answer had no errors (a match missing is not listed). */
  const fixturesByDay = new Map<string, { fixtures: ApiFootballFixture[]; complete: boolean }>();
  // Without API-Football's key (owner, 13 Dec 2026: the subscription ends) it has no match at all:
  // each board's own score decides, as for a match API-Football does not have.
  const apiFootball = options.apiFootball ?? true;
  for (const day of (apiFootball ? [...new Set(pending.map((e) => dayOf(e.kickoff)))] : []).slice(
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

  // Each board's own scores, for its own matches only (asked only when it has some pending).
  // Both boards are asked about every pending match: a match both list is compared (owner, 13 Dec).
  // mr-p is asked about the kickoffs of its own matches and of ours it lists (one read for both).
  const mrpRefs: MrpResultRef[] = [
    ...pending,
    ...ours.flatMap((o) =>
      o.board === 'pissbett' ? [{ feedRef: o.ref, kickoff: o.kickoff }] : [],
    ),
  ];
  const mrpRead = ctx.config.scraper.pissbett.url === null ? null : await readMrp(mrpRefs);
  const mrpFinished = mrpRead?.finished ?? null;
  const mrpNotPlayed = mrpRead?.notPlayed ?? [];
  const mrrFinished = await readMrr();
  /** The other board's confirmed score of this match, found by names and kickoff. */
  const otherOf = (
    event: { home: string; away: string; kickoff: Date },
    results: Iterable<PissbettFinished> | null,
  ): PissbettFinished | null => {
    if (results === null) return null;
    for (const r of results) {
      if (!r.confirmed || !r.home || !r.away) continue;
      if (sameMatchLikely(event, { home: r.home, away: r.away, kickoff: r.kickoff })) return r;
    }
    return null;
  };
  for (const event of pending) {
    const day = fixturesByDay.get(dayOf(event.kickoff));
    // R27: the same two teams on the same day count too (a board's kickoff can be wrong).
    const found =
      day === undefined ? null : matchApiFootballFixture(event, day.fixtures, { sameDay: true });
    if (found !== null) summary.matched += 1;
    // A day not read, or read with errors, cannot say API-Football lacks the match.
    const fixture = !apiFootball ? null : (found ?? (day?.complete === true ? null : 'unknown'));
    const board = event.feedProvider === 'meribets' ? 'mr-r' : 'mr-p';
    const own =
      board === 'mr-r'
        ? mrrFinished === null
          ? 'unknown'
          : (mrrFinished.get(event.feedRef) ?? null)
        : mrpFinished === null
          ? 'unknown'
          : pissbettResultFor(event.feedRef, mrpFinished);
    if (own !== 'unknown' && own !== null) summary[board === 'mr-r' ? 'mrr' : 'mrp'] += 1;
    const otherResult =
      board === 'mr-r'
        ? otherOf(event, mrpFinished)
        : otherOf(event, mrrFinished === null ? null : mrrFinished.values());
    const other =
      otherResult === null
        ? null
        : board === 'mr-r'
          ? { result: otherResult, board: 'mr-p' as const, scoreIs90: false }
          : { result: otherResult, board: 'mr-r' as const, scoreIs90: true };
    // mr-p's unconfirmed score when it has no confirmed one (owner, 13 Dec 2026: settle by itself).
    const unconfirmed =
      board === 'mr-p' && own === null && mrpFinished !== null
        ? pissbettUnconfirmedFor(event.feedRef, mrpFinished)
        : null;
    // R26 (owner, 18 Dec 2026): API-Football still says postponed 5 hours after our kickoff, or (M1,
    // 19 Dec 2026) pissbett1 closed the match without a score, and no board has a score of it: every
    // market void, each bet settles on its other legs.
    const apiFixture = fixture !== null && fixture !== 'unknown' ? fixture : null;
    const postponed = boardPostponedVoid({
      startTime: event.kickoff,
      now,
      apiFootballStatus: apiFixture?.status ?? null,
      apiFootballRead: fixture !== 'unknown',
      boardScore: (own !== 'unknown' && own !== null) || other !== null || unconfirmed !== null,
      boardClosed:
        board === 'mr-p' &&
        mrpFinished !== null &&
        pissbettNotPlayedFor(event.feedRef, mrpFinished, mrpNotPlayed),
    });
    if (postponed.action === 'void') {
      const report = { fixture: apiFixture, reports: postponed.reports };
      if (await voidPostponedBoardEvent(ctx, event, report, now)) summary.postponedVoided += 1;
      continue;
    }
    const decision = decideBoardResult({
      startTime: event.kickoff,
      closeLeadMs: MARKET_CLOSE_LEAD_MS,
      fixture,
      mrp: own,
      singleMs: BOARD_RESULT_CONFIRM_MS,
      twoMs: BOARD_RESULT_AGREED_MS,
      board,
      scoreIs90: board === 'mr-r',
      other,
      unconfirmed,
      unconfirmedMs: BOARD_RESULT_UNCONFIRMED_MS,
      overruledMs: BOARD_OVERRULED_CONFIRM_MS,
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
      decision.source !== 'api-football'
        ? {
            source: decision.source,
            fixtureId: MRP_ONLY_FIXTURE_ID,
            status: decision.source === 'mr-r' ? MRR_ONLY_STATUS : MRP_ONLY_STATUS,
            score: decision.score,
            halfTime: decision.halfTime,
          }
        : apiFootballSighting(found!);
    const done = await settleBoardResult(
      ctx,
      event.eventId,
      seen,
      now,
      {
        ...(board === 'mr-r'
          ? { mrr: decision.mrp, mrrId: event.feedRef }
          : { mrp: decision.mrp, mrpId: event.feedRef }),
        ...(decision.overruled === undefined ? {} : { overruled: decision.overruled }),
      },
      decision.confirmMs,
      {
        ...(decision.seenBy === undefined ? {} : { seenBy: decision.seenBy }),
        ...(decision.kickoff === undefined ? {} : { kickoff: decision.kickoff }),
        // R27: API-Football's score over pissbett1's: the owner's Telegram hears of it once.
        ...(decision.overruled === undefined
          ? {}
          : {
              alert: {
                alarm: 'result_board_overruled' as const,
                eventId: event.eventId,
                gameId: String(event.gameId),
                match: `${event.home} v ${event.away}`,
                board,
                applied: `${decision.score.home}-${decision.score.away}`,
                overruled: `${decision.overruled.home}-${decision.overruled.away}`,
              },
            }),
      },
    );
    if (done === 'confirming') summary.confirming += 1;
    if (done === 'not_on_time') summary.held += 1;
    if (done === 'applied') {
      summary.applied += 1;
      if (decision.source === 'mr-p') summary.appliedFromMrp += 1;
      if (decision.source === 'mr-r') summary.appliedFromMrr += 1;
      if (decision.overruled !== undefined) summary.overruled = (summary.overruled ?? 0) + 1;
      if (decision.kickoff !== undefined) {
        summary.kickoffsMoved = (summary.kickoffsMoved ?? 0) + 1;
      }
    }
  }
  // Our own matches: the boards' confirmed scores become observations; decideResult settles them.
  if (ours.length > 0) {
    summary.ours = await recordOurBoardResults(
      ctx,
      ours,
      { pissbett: mrpFinished, meribets: mrrFinished },
      resultBoards,
      now,
    );
  }
  ctx.logger.info(
    { ...summary, mrpRead: mrpFinished !== null },
    'board results from api-football and mr-p',
  );
  return summary;
}

/** A final score as the results tasks record it (scrape_board_results) before it settles. */
interface ResultSighting {
  source: 'api-football' | 'mr-p' | 'mr-r';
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
 * R26 (owner, 18 Dec 2026; docs/scraper.md R26) for a board's own match (pissbett1's, meribets',
 * mr-z's left) that API-Football still reports postponed 5 hours after our kickoff, or that its
 * board closed without a score (M1; boardPostponedVoid): resulted `postponed` once
 * `voidPostponedEvent` checked it again under the event's lock (every market void; the worker settles
 * each bet on its other legs), its overdue item closed, audited `scrape.board.postponed_voided` (who
 * reported it); the deltas are published after COMMIT. False when it no longer qualifies, or on an
 * error (logged; the pass goes on).
 */
async function voidPostponedBoardEvent(
  ctx: ScraperContext,
  event: { eventId: string; feedProvider: string; feedRef: string; kickoff: Date },
  report: { fixture: ApiFootballFixture | null; reports: readonly BoardPostponedReport[] },
  now: Date,
): Promise<boolean> {
  const { fixture } = report;
  try {
    const outcome = await ctx.db.transaction(async (tx) => {
      const result = await voidPostponedEvent(tx, event.eventId, {
        now,
        afterMs: POSTPONED_VOID_AFTER_MS,
        feedProviders: [event.feedProvider],
      });
      if (result === null || result.outcome !== 'resulted') return null;
      const exposure = await getEventExposure(tx, event.eventId);
      await closeReviewItemsOfEvent(
        tx,
        { eventId: event.eventId, feedRef: `${event.feedProvider}|${event.feedRef}` },
        { kinds: ['result_overdue'], resolution: 'voided as postponed after 5 hours (R26)', now },
      );
      await auditScraper(tx, {
        action: 'scrape.board.postponed_voided',
        targetType: 'event',
        targetId: event.eventId,
        metadata: {
          rule: 'R26',
          feedProvider: event.feedProvider,
          feedRef: event.feedRef,
          kickoff: event.kickoff.toISOString(),
          fixtureId: fixture?.id ?? null,
          status: fixture?.status ?? null,
          reports: report.reports,
          openBets: exposure.openBets,
          openStake: exposure.totalStake,
          marketsVoided: result.marketsVoided,
        },
      });
      return result;
    });
    if (outcome === null) return false;
    await publishAfterCommit(ctx.redis, outcome.messages, ctx.channel, ctx.logger);
    return true;
  } catch (error) {
    ctx.logger.error({ err: error, eventId: event.eventId }, 'postponed board match not voided');
    return false;
  }
}

/** What settleBoardResult may also do (R27). */
interface SettleOptions {
  /** Apply only when the score was first seen by then (a cup match on a board's score alone). */
  seenBy?: Date;
  /** API-Football's kickoff, which the event takes when the score is applied. */
  kickoff?: Date;
  /** The owner alert to raise with the result (API-Football's score over the board's). */
  alert?: OwnerAlertInput;
}

/**
 * Records a finished score and applies it once it has stood for `confirmMs` (the bets settle),
 * audited as `scrape.board.result_applied`. A score the event cannot take (no half-time score for a
 * half-time market) is left to a person, as is one that had to be seen by `seenBy` and was not
 * (`not_on_time`). With `kickoff` the event's start becomes API-Football's, with `alert` the owner
 * is told, both in the result's transaction.
 */
async function settleBoardResult(
  ctx: ScraperContext,
  eventId: string,
  seen: ResultSighting,
  now: Date,
  audit: Record<string, unknown>,
  confirmMs: number = BOARD_RESULT_CONFIRM_MS,
  options: SettleOptions = {},
): Promise<'confirming' | 'applied' | 'refused' | 'not_on_time'> {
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
      // R27: a cup match's score first seen too late may include extra time: a person.
      if (options.seenBy !== undefined && sighting.firstSeenAt > options.seenBy) {
        return 'not_on_time' as const;
      }
      if (now.getTime() - sighting.firstSeenAt.getTime() < confirmMs) return null;
      const movedFrom =
        options.kickoff === undefined
          ? null
          : await moveBoardEventStart(tx, eventId, options.kickoff);
      // R21: no source gave the half-time score. The half-time markets nobody bet on are void and
      // the rest settles; a bet on one leaves the match to a person (resultEvent refuses).
      const halfTimeOnly = half === null ? await halfTimeMarketsOf(tx, eventId, score) : [];
      const voidMarketIds =
        halfTimeOnly.length > 0 && halfTimeOnly.every((m) => !m.bets)
          ? new Set(halfTimeOnly.map((m) => m.marketId))
          : undefined;
      const result = await resultEvent(
        tx,
        eventId,
        {
          status: 'finished',
          score: {
            home: score.home,
            away: score.away,
            htHome: half?.home ?? null,
            htAway: half?.away ?? null,
          },
        },
        voidMarketIds === undefined ? {} : { voidMarketIds },
      );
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
          ...(voidMarketIds === undefined ? {} : { halfTimeMarketsVoided: voidMarketIds.size }),
          ...(movedFrom === null || options.kickoff === undefined
            ? {}
            : {
                kickoffMovedFrom: movedFrom.toISOString(),
                kickoffMovedTo: options.kickoff.toISOString(),
              }),
          firstSeenAt: sighting.firstSeenAt.toISOString(),
          outcome: result.outcome,
          ...audit,
        },
      });
      if (options.alert !== undefined && result.outcome === 'resulted') {
        await enqueueOwnerAlert(tx, ctx.config.ownerAlerts, options.alert, now);
      }
      return result;
    });
    if (outcome === null) return 'confirming';
    if (outcome === 'not_on_time') {
      ctx.logger.warn(
        { eventId, source: seen.source, seenBy: options.seenBy?.toISOString() },
        'board result left to a person: a cup score not confirmed on time',
      );
      return 'not_on_time';
    }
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
  /** Left to a person: started before our betting closed. */
  held: number;
  /** Voided as postponed: API-Football still says postponed 5 hours after kickoff (R26). */
  postponedVoided: number;
  failedRequests: number;
}

/**
 * Automatic results for the Narobet-only matches left from mr-z (docs/plans/narobet-events.md; mr-z
 * was removed on 13 Dec 2026, docs/plans/mr-r-board.md): each carries API-Football's fixture id, so
 * it is looked up by it (`/fixtures?ids=`, API_FOOTBALL_MAX_IDS per request), never by names.
 * decideNarobetResult decides on API-Football alone: wait, apply (after BOARD_RESULT_CONFIRM_MS), or
 * leave to a person (started before our betting closed).
 */
export async function runNarobetResults(
  ctx: ScraperContext,
  options: BoardResultsPassOptions = {},
): Promise<NarobetResultsSummary> {
  const now = ctx.clock();
  const summary: NarobetResultsSummary = {
    pending: 0,
    matched: 0,
    confirming: 0,
    applied: 0,
    held: 0,
    postponedVoided: 0,
    failedRequests: 0,
  };
  const pending = await narobetEventsWithoutResult(ctx.db, {
    now,
    lagMs: BOARD_RESULT_LAG_MS,
    maxAgeMs: options.maxAgeMs ?? BOARD_RESULT_WINDOW_MS,
    // A full pass also looks for older matches an open bet depends on (owner, 14 Dec 2026).
    ...(options.maxAgeMs === undefined ? { atStakeMaxAgeMs: BOARD_RESULT_AT_STAKE_WINDOW_MS } : {}),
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

  for (const event of pending) {
    if (event.fixtureId === null) continue;
    const fixture = fixtures.get(event.fixtureId);
    if (fixture === undefined) continue;
    summary.matched += 1;
    // R26 (owner, 18 Dec 2026): still postponed 5 hours after our kickoff (mr-z gives no score).
    const postponed = boardPostponedVoid({
      startTime: event.kickoff,
      now,
      apiFootballStatus: fixture.status,
      boardScore: false,
    });
    if (postponed.action === 'void') {
      const board = { ...event, feedProvider: 'narobet' };
      const report = { fixture, reports: postponed.reports };
      if (await voidPostponedBoardEvent(ctx, board, report, now)) summary.postponedVoided += 1;
      continue;
    }
    const decision = decideNarobetResult({
      startTime: event.kickoff,
      closeLeadMs: MARKET_CLOSE_LEAD_MS,
      fixture,
      mrz: null,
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

/**
 * The board matches' results every BOARD_RESULTS_INTERVAL_MS. Also without API-Football's key (owner,
 * 13 Dec 2026: the subscription ends): each board's own score then decides its matches, and mr-z's
 * matches left (looked up by API-Football's fixture id) wait for a person.
 */
export function boardResultsTask(ctx: ScraperContext): IntervalTask | null {
  /** When the last full pass started (per process: a restart begins with one). */
  let lastFullAt: number | null = null;
  return intervalTask({
    name: 'board-results',
    intervalMs: BOARD_RESULTS_INTERVAL_MS,
    run: async () => {
      const nowMs = ctx.clock().getTime();
      const full = lastFullAt === null || nowMs - lastFullAt >= BOARD_RESULTS_FULL_PASS_MS;
      if (full) lastFullAt = nowMs;
      // The key, and the owner's switch on (docs/plans/apifootball-modes.md): off, nothing asks
      // API-Football and its health is not reported (no outage message once unsubscribed).
      const apiFootball =
        (process.env[API_FOOTBALL_SECRET] ?? '').trim() !== '' &&
        (await apiFootballSwitchedOn(ctx.db));
      const pass: BoardResultsPassOptions = {
        ...(full ? {} : { maxAgeMs: RESULTS_WINDOW_END_MS }),
        apiFootball,
      };
      const named = await runBoardResults(ctx, pass);
      if (!apiFootball) return;
      const narobet = await runNarobetResults(ctx, pass);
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
