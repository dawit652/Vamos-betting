import {
  boardOddsTimes,
  findEventByTeams,
  getBoardPricing,
  getNarobetEvents,
  reportServiceFailure,
  reportServiceOk,
  upsertBoardOdds,
  type BoardOddsInput,
} from '@vamos/db';
import {
  MARKET_ODDS_LINK_WINDOW_MS,
  NAROBET_BOARD,
  NAROBET_MAX_PAGES,
  narobetDetailEndpoint,
  narobetListEndpoint,
  narobetMatch,
  narobetProxyPath,
  parseNarobetDetail,
  parseNarobetList,
  type NarobetDetail,
  type NarobetListFixture,
} from '@vamos/scraper';
import type { ScraperContext } from '../context';
import { plain, proxyHealthProblem, proxyProblem } from '../lib/board-proxy';
import { intervalTask, type IntervalTask } from '../lib/interval';
import {
  sweepNarobetEvents,
  syncNarobetEvents,
  type NarobetEntry,
  type NarobetEventsSummary,
} from '../pipeline/board-events';
import { aliasIndexCache, resolveNames, type UnknownName } from '../pipeline/run-source';

/**
 * Reads Narobet's odds through the owner's mr-z1 proxy (owner, 10 Dec 2026, in place of mr-z;
 * docs/plans/narobet-feed.md) and stores each upcoming football match in scrape_board_odds as board
 * `narobet`, linked to the Nahubet event with the same two teams and a kickoff within
 * MARKET_ODDS_LINK_WINDOW_MS. Nothing here changes a price: the pricing step uses Narobet's board
 * only while the back office switch `narobet_pricing` is on, and only for markets Nahubet already
 * prices (event-pricing.ts, boardRule). A match Nahubet does not list becomes an event of its own
 * only while the switch `narobet_events` is on (docs/plans/narobet-events.md;
 * pipeline/board-events.ts). Only mr-z1 talks to Narobet, at its own pace (it spaces and caches its
 * calls and backs off when refused); this asks it for little: the day lists (today and tomorrow
 * every read, later days at most every LATER_DAYS_EVERY_MS) and at most `detailsPerRead` match
 * details, each read again only as often as its kickoff needs (detailEveryMs).
 *
 * Team names resolve as every source's do (rule N2: aliases, catalogue names, the name without its
 * legal form). Narobet's data comes from API-Football, whose names the catalogue mostly uses already;
 * a name that does not resolve leaves the match unlinked.
 */

const FETCH_TIMEOUT_MS = 60_000;
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Days after tomorrow: their list is read again at most this often. */
export const LATER_DAYS_EVERY_MS = 30 * MINUTE_MS;

/** How old a match's detail may get before it is read again, by the time left to its kickoff. */
export function detailEveryMs(untilKickoffMs: number): number {
  if (untilKickoffMs <= 3 * HOUR_MS) return 10 * MINUTE_MS;
  if (untilKickoffMs <= DAY_MS) return 30 * MINUTE_MS;
  return 6 * HOUR_MS;
}

/** What earlier reads brought, kept in memory (a restart reads everything again). */
export interface NarobetReadState {
  /** UTC day → when its list was read and its fixtures. */
  lists: Map<string, { readAt: number; fixtures: NarobetListFixture[] }>;
  /** Narobet's id → its detail (null: Narobet no longer has it) and when it was read. */
  details: Map<string, { detail: NarobetDetail | null; readAt: Date }>;
}

export const newNarobetReadState = (): NarobetReadState => ({
  lists: new Map(),
  details: new Map(),
});

const states = new WeakMap<object, NarobetReadState>();
function stateOf(ctx: ScraperContext): NarobetReadState {
  let state = states.get(ctx);
  if (state === undefined) {
    state = newNarobetReadState();
    states.set(ctx, state);
  }
  return state;
}

export interface NarobetReadSummary {
  /** Upcoming matches with markets read from their detail. */
  matches: number;
  linked: number;
  /** Matches whose team names did not both resolve. */
  unresolved: number;
  /** Matches without a detail yet, without markets, started, or listed past their kickoff. */
  skipped: number;
  /** Fixtures of the lists read this time that could not be read. */
  rejected: number;
  /** Day list pages and match details asked of mr-z1 this time. */
  lists: number;
  details: number;
  /** Matches Nahubet does not list, as events of their own (pipeline/board-events.ts). */
  boardEvents: NarobetEventsSummary;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** An error answer of mr-z1: its status and, when Narobet answered, Narobet's status. */
export class ProxyError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly upstreamStatus: number | null,
  ) {
    super(message);
  }
}

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Narobet's JSON for `endpoint`, through mr-z1 (an error answer throws a ProxyError). */
export async function narobetGet(
  ctx: Pick<ScraperContext, 'config'>,
  endpoint: string,
  fetchImpl: FetchLike = fetch,
): Promise<string> {
  const { url: base, token } = ctx.config.scraper.narobet;
  if (base === null) throw new Error('SCRAPER_NAROBET_URL is not set');
  const response = await fetchImpl(`${base}${narobetProxyPath(endpoint)}`, {
    headers: { accept: 'application/json', ...(token === null ? {} : { 'x-proxy-token': token }) },
    redirect: 'error',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const body = await response.text();
  if (body.length > MAX_BODY_BYTES) {
    throw new Error(`mr-z1: ${body.length} bytes is too large`);
  }
  if (!response.ok) {
    let upstream: number | null = null;
    let why = '';
    try {
      const doc = JSON.parse(body) as unknown;
      if (isRecord(doc)) {
        if (typeof doc.upstreamStatus === 'number') upstream = doc.upstreamStatus;
        if (typeof doc.error === 'string') why = `: ${plain(doc.error)}`;
      }
    } catch {
      // not JSON: the status alone
    }
    throw new ProxyError(`mr-z1: HTTP ${response.status}${why}`, response.status, upstream);
  }
  return body;
}

/** One day's fixtures, every page (NAROBET_MAX_PAGES at most). */
async function readDay(
  ctx: ScraperContext,
  date: string,
  fetchImpl: FetchLike,
): Promise<{ fixtures: NarobetListFixture[]; rejected: number; requests: number }> {
  const fixtures: NarobetListFixture[] = [];
  let rejected = 0;
  for (let page = 1; ; page += 1) {
    const list = parseNarobetList(
      await narobetGet(ctx, narobetListEndpoint('SCHEDULED', date, page), fetchImpl),
    );
    if (list === null) throw new Error(`mr-z1: the list of ${date} is not a fixtures list`);
    fixtures.push(...list.fixtures);
    rejected += list.rejected;
    if (list.fixtures.length === 0 || page >= Math.min(list.totalPages, NAROBET_MAX_PAGES)) {
      return { fixtures, rejected, requests: page };
    }
  }
}

/** One read through mr-z1 (a failed list read throws; the interval task logs it and carries on). */
export async function readNarobetBoard(
  ctx: ScraperContext,
  fetchImpl: FetchLike = fetch,
  state: NarobetReadState = stateOf(ctx),
): Promise<NarobetReadSummary> {
  const { url: base, daysAhead, detailsPerRead } = ctx.config.scraper.narobet;
  const summary: NarobetReadSummary = {
    matches: 0,
    linked: 0,
    unresolved: 0,
    skipped: 0,
    rejected: 0,
    lists: 0,
    details: 0,
    boardEvents: { created: 0, updated: 0, skipped: 0, unchanged: 0, deferred: 0 },
  };
  if (base === null) return summary;
  const now = ctx.clock();

  // 1. The day lists: today and tomorrow every read, later days when theirs has grown old.
  const days = Array.from({ length: daysAhead }, (_, i) => utcDay(now.getTime() + i * DAY_MS));
  for (const [i, date] of days.entries()) {
    const held = state.lists.get(date);
    if (i > 1 && held !== undefined && now.getTime() - held.readAt < LATER_DAYS_EVERY_MS) continue;
    let day: Awaited<ReturnType<typeof readDay>>;
    try {
      day = await readDay(ctx, date, fetchImpl);
    } catch (error) {
      // Today and tomorrow must be read; a later day keeps what it had (or waits for the next read).
      if (i <= 1) throw error;
      ctx.logger.warn({ date, err: (error as Error).message }, 'narobet later day not read: kept');
      continue;
    }
    state.lists.set(date, { readAt: now.getTime(), fixtures: day.fixtures });
    summary.lists += day.requests;
    summary.rejected += day.rejected;
  }
  for (const date of [...state.lists.keys()]) if (!days.includes(date)) state.lists.delete(date);
  const upcoming = new Map<string, NarobetListFixture>();
  for (const { fixtures } of state.lists.values()) for (const f of fixtures) upcoming.set(f.id, f);
  for (const id of [...state.details.keys()]) if (!upcoming.has(id)) state.details.delete(id);

  // 2. The details that are due, soonest kickoff first, `detailsPerRead` at most. A refusal or an
  // outage of mr-z1 ends this step (the matches keep their last detail); a match Narobet no longer
  // has is not asked again before its next turn.
  const due = [...upcoming.values()]
    .filter((f) => f.status === 'SCHEDULED' && f.kickoff.getTime() > now.getTime())
    .filter((f) => {
      const held = state.details.get(f.id);
      return (
        held === undefined ||
        now.getTime() - held.readAt.getTime() >= detailEveryMs(f.kickoff.getTime() - now.getTime())
      );
    })
    .sort((a, b) => a.kickoff.getTime() - b.kickoff.getTime())
    .slice(0, detailsPerRead);
  for (const f of due) {
    summary.details += 1;
    let detail: NarobetDetail | 'gone' | null;
    try {
      detail = parseNarobetDetail(await narobetGet(ctx, narobetDetailEndpoint(f.id), fetchImpl));
    } catch (error) {
      if (!(error instanceof ProxyError && error.upstreamStatus === 404)) {
        ctx.logger.warn({ err: (error as Error).message }, 'narobet details stopped for this read');
        break;
      }
      detail = 'gone';
    }
    if (detail === null) {
      ctx.logger.warn({ id: f.id }, 'narobet detail is not a fixture: skipped');
      continue;
    }
    // Stored under the match asked for, whatever id the answer carries: a wrong answer cannot
    // price another match.
    state.details.set(f.id, {
      detail: detail === 'gone' ? null : { ...detail, id: f.id },
      readAt: ctx.clock(),
    });
  }

  const list = {
    matches: [...upcoming.values()].map((f) => {
      const held = state.details.get(f.id);
      return narobetMatch(
        f,
        held === undefined || held.detail === null
          ? null
          : { detail: held.detail, readAt: held.readAt },
        now,
      );
    }),
  };
  const index = await aliasIndexCache(ctx).get('football');
  // What the last read stored: a match whose detail was not read again since is not re-priced.
  const before = await boardOddsTimes(
    ctx.db,
    list.matches.map((m) => `${NAROBET_BOARD}:${m.id}`),
  );
  const rows: BoardOddsInput[] = [];
  const entries: NarobetEntry[] = [];
  for (const match of list.matches) {
    if (
      match.pricesAt === null ||
      match.markets.length === 0 ||
      match.pastKickoff ||
      match.kickoff.getTime() <= now.getTime()
    ) {
      summary.skipped += 1;
      continue;
    }
    summary.matches += 1;
    const competition =
      match.league === null
        ? `league ${match.leagueApiId ?? '?'}`
        : match.country === null
          ? match.league
          : `${match.country} - ${match.league}`;
    const unknown: UnknownName[] = [];
    const ids = resolveNames(
      index,
      {
        sport: 'football',
        sourceId: NAROBET_BOARD,
        competition,
        home: match.home,
        away: match.away,
        kickoff: match.kickoff,
      },
      unknown,
    );
    let eventId: string | null = null;
    if (ids.homeTeamId !== null && ids.awayTeamId !== null && ids.homeTeamId !== ids.awayTeamId) {
      eventId = await findEventByTeams(
        ctx.db,
        { homeTeamId: ids.homeTeamId, awayTeamId: ids.awayTeamId, kickoff: match.kickoff },
        MARKET_ODDS_LINK_WINDOW_MS,
      );
    } else {
      summary.unresolved += 1;
    }
    if (eventId !== null) summary.linked += 1;
    const sameTeam = ids.homeTeamId !== null && ids.homeTeamId === ids.awayTeamId;
    const sourceKey = `${NAROBET_BOARD}:${match.id}`;
    const previous = before.get(sourceKey);
    entries.push({
      match,
      competitionId: ids.competitionId,
      homeTeamId: sameTeam ? null : ids.homeTeamId,
      awayTeamId: sameTeam ? null : ids.awayTeamId,
      eventId,
      reprice:
        previous === undefined ||
        previous.pricesAt.getTime() !== match.pricesAt.getTime() ||
        previous.kickoff.getTime() !== match.kickoff.getTime(),
    });
    rows.push({
      sourceKey,
      board: 'narobet',
      competitionRaw: competition,
      homeRaw: match.home,
      awayRaw: match.away,
      kickoff: match.kickoff,
      homeTeamId: sameTeam ? null : ids.homeTeamId,
      awayTeamId: sameTeam ? null : ids.awayTeamId,
      eventId,
      markets: match.markets.map((m) => ({ type: m.type, line: m.line, prices: m.prices })),
      pricesAt: match.pricesAt,
      observedAt: now,
      fixtureId: match.apiId,
    });
  }
  await ctx.db.transaction((tx) => upsertBoardOdds(tx, rows));
  summary.boardEvents = await syncNarobetEvents(ctx, entries, now);
  ctx.logger.info({ ...summary }, 'narobet board read');
  return summary;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Why mr-z1 cannot serve Narobet's data now, in its own words (its `/health`), or null when ready. */
export const mrz1HealthProblem = (body: unknown): string | null =>
  proxyHealthProblem('mr-z1', body);

/** Whether mr-z1 can serve Narobet's data now (its `/health`); null when fine or not configured. */
export async function mrz1Problem(
  ctx: Pick<ScraperContext, 'config'>,
  fetchImpl: FetchLike = fetch,
): Promise<string | null> {
  const { url: base, token } = ctx.config.scraper.narobet;
  return base === null ? null : proxyProblem('mr-z1', base, token, fetchImpl);
}

/**
 * A failed read is tried again after these waits before mr-z1 is reported failing (owner, 11 Dec
 * 2026: "down" alerts came while mr-z1 was back within minutes). mr-z1 renewing its session or
 * backing off for a few seconds fails one call; read every 5 minutes, one failed read alone was a
 * 5-minute failure and so a "down" alert (SERVICE_DOWN_AFTER_MS is 3 minutes).
 */
export const NAROBET_RETRY_DELAYS_MS: readonly number[] = [15_000, 45_000];
/** After a good read, mr-z1's /health is asked this many times, this far apart, before its problem counts. */
export const MRZ1_HEALTH_CHECKS = 3;
export const MRZ1_HEALTH_RECHECK_MS = 15_000;

export interface NarobetAttemptDeps {
  read: () => Promise<unknown>;
  problem: () => Promise<string | null>;
  sleep: (ms: number) => Promise<void>;
  warn: (fields: Record<string, unknown>, message: string) => void;
}

/**
 * One read with its retries, then mr-z1's health: null when mr-z1 served and is fine, else why not.
 * A read that fails every try throws its last error. A problem in /health right after a good read
 * counts only when it stays over MRZ1_HEALTH_CHECKS checks (a 5-second backoff after one refusal is
 * not an outage; a 10-minute pause is).
 */
export async function narobetAttempt(deps: NarobetAttemptDeps): Promise<string | null> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await deps.read();
      break;
    } catch (error) {
      const wait = NAROBET_RETRY_DELAYS_MS[attempt];
      if (wait === undefined) throw error;
      deps.warn(
        { err: (error as Error).message, retryInMs: wait },
        'narobet read failed: retrying',
      );
      await deps.sleep(wait);
    }
  }
  let problem: string | null = null;
  for (let check = 0; check < MRZ1_HEALTH_CHECKS; check += 1) {
    if (check > 0) await deps.sleep(MRZ1_HEALTH_RECHECK_MS);
    problem = await deps.problem();
    if (problem === null) return null;
  }
  return problem;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Whether Narobet's board is read: while `narobet_pricing` or `narobet_events` is on (owner, 23 Nov
 * 2026: an API switched off is not called and raises no alert). The results cross-check of
 * Narobet-only matches (board-results.ts) goes on apart.
 */
export async function narobetReadWanted(ctx: Pick<ScraperContext, 'db'>): Promise<boolean> {
  return (
    (await getBoardPricing(ctx.db, 'narobet')).enabled || (await getNarobetEvents(ctx.db)).enabled
  );
}

/**
 * The interval task, or null when SCRAPER_NAROBET_URL is not set. While both Narobet switches are
 * off it does not call mr-z1; it only closes the stale prices of Narobet-only matches. The service
 * status keeps its key `mrz` (Service health, alerts).
 */
export function narobetTask(ctx: ScraperContext): IntervalTask | null {
  const { url, intervalMs } = ctx.config.scraper.narobet;
  if (url === null) return null;
  return intervalTask({
    name: 'narobet',
    intervalMs,
    run: async () => {
      try {
        if (!(await narobetReadWanted(ctx))) return;
        // mr-z1's health (service-health task, docs/plans/counter-codes-and-deposit-recovery.md G7).
        const problem = await narobetAttempt({
          read: () => readNarobetBoard(ctx),
          problem: () => mrz1Problem(ctx),
          sleep,
          warn: (fields, message) => ctx.logger.warn(fields, message),
        });
        if (problem === null) await reportServiceOk(ctx.db, 'mrz', ctx.clock());
        else await reportServiceFailure(ctx.db, 'mrz', ctx.clock(), problem);
      } catch (error) {
        await reportServiceFailure(ctx.db, 'mrz', ctx.clock(), (error as Error).message);
        throw error;
      } finally {
        // Also after a failed read: stale prices must not stay open.
        await sweepNarobetEvents(ctx, ctx.clock());
      }
    },
    logger: ctx.logger,
  });
}
