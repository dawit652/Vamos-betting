import { scraperUserAgent } from '@vamos/config';
import {
  boardOddsTimes,
  fillBoardCategoryCountries,
  findEventByTeams,
  getBoardPricing,
  reportServiceFailure,
  reportServiceOk,
  upsertBoardOdds,
  type BoardOddsInput,
} from '@vamos/db';
import {
  BOARD_PRICES_MAX_AGE_MS,
  HULUSPORT_SOURCE_ID,
  MARKET_ODDS_LINK_WINDOW_MS,
  hulu,
  hulusportBoardMatch,
  hulusportRef,
  resolveCompetition,
  type BoardMatch,
} from '@vamos/scraper';
import type { ScraperContext } from '../context';
import { intervalTask, type IntervalTask } from '../lib/interval';
import {
  sweepBoardEvents,
  syncBoardEvents,
  type BoardEntry,
  type BoardEventsSummary,
} from '../pipeline/board-events';
import { aliasIndexCache, resolveNames, type UnknownName } from '../pipeline/run-source';
import {
  ensureMrxFixtureSource,
  recordHulusportFixtureFailure,
  writeHulusportFixtures,
  type HulusportFixtureCandidate,
} from './hulusport-fixtures';

/**
 * Reads Hulusport's board from its public sport API with the vendored mr-hulu client
 * (@vamos/scraper `hulu`; docs/plans/hulusport-feed.md; it replaced the owner's mr-x service on
 * 8 Dec 2026) and stores it per match (scrape_board_odds), linked to the Nahubet event with the same
 * two teams and a kickoff within MARKET_ODDS_LINK_WINDOW_MS. Nothing here changes a price: the
 * pricing step uses the stored board only while the back office switch `hulusport_pricing` is on.
 *
 * Every run (HULUSPORT_INTERVAL_MS): the config (sport and country names) every 6 hours, the
 * prematch list (every match, without its markets) every 5 minutes, then the documents of the
 * football matches due a read, at most SCRAPER_HULU_MATCHES_PER_MINUTE a minute: never read first,
 * then the most overdue (hulusportReadEveryMs: 10 minutes within 3 hours of kickoff, 20 within a day,
 * 25 beyond, all under the 30 minutes board prices stay usable). The client starts at most one
 * request a second and stops everything on a 403 or repeated failures (its circuit breaker), which
 * the service health shows as mr-x.
 *
 * Team names resolve as every source's do (rule N2: aliases, catalogue names, the name without its
 * legal form), with no source aliases of its own: a name that does not resolve leaves the match
 * unlinked (listed in the back office), and a global alias added there fixes it on the next read.
 * The competition is not used to link, since boards name competitions their own way.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** Time between the starts of two runs. */
export const HULUSPORT_INTERVAL_MS = 2 * MINUTE_MS;
/** How often the prematch list is read again. */
export const HULUSPORT_LIST_EVERY_MS = 5 * MINUTE_MS;
/** How often the config (sport and country names) is read again. */
export const HULUSPORT_CONFIG_EVERY_MS = 6 * HOUR_MS;
/** Matches kicking off within this are read (14 days, as the mr-x board served). */
export const HULUSPORT_HORIZON_MS = 14 * 24 * HOUR_MS;
/** A list older than this (its reads failing since) is not used any more. */
const LIST_MAX_AGE_MS = 30 * MINUTE_MS;
/** A country the config does not know (a new category) has the config read again, at most this often. */
const CONFIG_RETRY_MS = 30 * MINUTE_MS;

/** How old a match's markets may be before it is due a read, by its time to kickoff. */
export function hulusportReadEveryMs(kickoff: Date, now: Date): number {
  const ahead = kickoff.getTime() - now.getTime();
  const every = ahead <= 3 * HOUR_MS ? 10 : ahead <= 24 * HOUR_MS ? 20 : 25;
  return Math.min(every * MINUTE_MS, BOARD_PRICES_MAX_AGE_MS);
}

/** What one reader keeps between runs (in memory: a restart reads everything again). */
export interface HulusportReaderState {
  config: { at: number; footballId: number; categories: Map<number, string> } | null;
  list: { at: number; matches: hulu.ListedMatch[] } | null;
  /** The last list read that failed (the last list is then used while it is young enough). */
  listError: { at: number; error: unknown } | null;
  /** The latest read of each listed match's markets, by match id. */
  reads: Map<number, BoardMatch>;
}

export function newHulusportReaderState(): HulusportReaderState {
  return { config: null, list: null, listError: null, reads: new Map() };
}

export interface HulusportReadSummary {
  /** Upcoming football matches on the list within the horizon. */
  listed: number;
  /** Of them, those with markets read (stored and offered to the pricing step). */
  matches: number;
  linked: number;
  /** Matches whose team names did not both resolve. */
  unresolved: number;
  /** Match documents read this run, and those that failed (the API answered 404: gone). */
  read: number;
  failed: number;
  gone: number;
  /** Matches due a read that wait for the next run (the budget was spent). */
  waiting: number;
  /** Set when the circuit breaker stopped the reads: until when, and why. */
  paused: { until: Date; reason: string } | null;
  /** Matches Nahubet does not list itself, listed as board events (pipeline/board-events.ts). */
  boardEvents: BoardEventsSummary;
  /**
   * Listed matches written as fixtures of the mr-x source (tasks/hulusport-fixtures.ts) after a
   * fresh list read; null when nothing was written this run.
   */
  fixtures: number | null;
}

/**
 * What staff may read about a failed read (service health, the owner's alerts): never the board's
 * name or address, which the client's own messages carry.
 */
export function describeHuluError(error: unknown): string {
  if (error instanceof hulu.CircuitOpenError) {
    return `mr-x paused until ${error.retryAt.toISOString().slice(11, 16)} UTC (${error.reason})`;
  }
  if (error instanceof hulu.ForbiddenError) return 'mr-x refused us (HTTP 403): paused';
  if (error instanceof hulu.RateLimitError) return 'mr-x asked us to slow down (HTTP 429)';
  if (error instanceof hulu.HttpError) return `mr-x answered HTTP ${error.status}`;
  if (error instanceof hulu.TimeoutError) return 'mr-x did not answer in time';
  if (error instanceof hulu.NetworkError) return 'mr-x could not be reached';
  if (error instanceof hulu.ValidationError) return 'mr-x answered something unexpected';
  return 'mr-x could not be read';
}

const FOOTBALL = /^(soccer|football)$/i;

async function refreshConfig(
  ctx: ScraperContext,
  client: hulu.HuluClient,
  state: HulusportReaderState,
  nowMs: number,
  force = false,
): Promise<NonNullable<HulusportReaderState['config']>> {
  if (!force && state.config !== null && nowMs - state.config.at < HULUSPORT_CONFIG_EVERY_MS) {
    return state.config;
  }
  try {
    const config = await client.getConfig();
    const football = config.sportTypes.find((s) => FOOTBALL.test(s.name.trim()));
    if (football === undefined) throw new Error('the board config lists no football');
    state.config = {
      at: nowMs,
      footballId: football.id,
      categories: new Map(config.categories.map((c) => [c.id, c.name])),
    };
  } catch (error) {
    if (state.config === null) throw error;
    ctx.logger.warn({ err: error }, 'hulusport config not re-read: the last one is used');
  }
  return state.config;
}

async function refreshList(
  ctx: ScraperContext,
  client: hulu.HuluClient,
  state: HulusportReaderState,
  nowMs: number,
): Promise<NonNullable<HulusportReaderState['list']>> {
  if (state.list !== null && nowMs - state.list.at < HULUSPORT_LIST_EVERY_MS) return state.list;
  try {
    state.list = { at: nowMs, matches: await client.getPrematchEvents() };
    state.listError = null;
  } catch (error) {
    state.listError = { at: nowMs, error };
    if (state.list === null || nowMs - state.list.at > LIST_MAX_AGE_MS) throw error;
    ctx.logger.warn({ err: error }, 'hulusport list not re-read: the last one is used');
  }
  return state.list;
}

/**
 * One run of the reader (see the module notes). A failed config or list read with nothing usable
 * kept throws; failed match reads are counted, and stop at once when the circuit breaker opens.
 */
export async function readHulusportBoard(
  ctx: ScraperContext,
  client: hulu.HuluClient,
  state: HulusportReaderState,
  options: {
    matchBudget: number;
    /** Read match documents and keep board prices and events (`hulusport_pricing` on); default true. */
    prices?: boolean;
    /** Write the list into the mr-x source after a fresh read (the source is on); default false. */
    fixtures?: boolean;
  },
): Promise<HulusportReadSummary> {
  const prices = options.prices ?? true;
  const fixtures = options.fixtures ?? false;
  const summary: HulusportReadSummary = {
    listed: 0,
    matches: 0,
    linked: 0,
    unresolved: 0,
    read: 0,
    failed: 0,
    gone: 0,
    waiting: 0,
    paused: null,
    boardEvents: { created: 0, updated: 0, skipped: 0 },
    fixtures: null,
  };
  const startMs = ctx.clock().getTime();
  let config: Awaited<ReturnType<typeof refreshConfig>>;
  let list: Awaited<ReturnType<typeof refreshList>>;
  try {
    config = await refreshConfig(ctx, client, state, startMs);
    list = await refreshList(ctx, client, state, startMs);
  } catch (error) {
    // Nothing usable: a failed run of the mr-x source too, so its statements stop being fresh.
    if (fixtures) {
      await recordHulusportFixtureFailure(ctx, new Date(startMs), describeHuluError(error));
    }
    throw error;
  }
  // A match in a country the config does not know yet has it read again (at most every
  // CONFIG_RETRY_MS); until it knows the country, the match makes no event of its own, whose league
  // would be made without its country and stay so.
  const known = (m: hulu.ListedMatch) => config.categories.has(m.tournament.categoryId);
  if (
    startMs - config.at >= CONFIG_RETRY_MS &&
    list.matches.some((m) => m.sportTypeId === config.footballId && !known(m))
  ) {
    config = await refreshConfig(ctx, client, state, startMs, true);
  }

  const upcoming = list.matches.filter(
    (m) =>
      m.sportTypeId === config.footballId &&
      m.status === 'not_started' &&
      !m.isLive &&
      m.kickoff.getTime() > startMs &&
      m.kickoff.getTime() <= startMs + HULUSPORT_HORIZON_MS &&
      m.home.name.trim() !== '' &&
      m.home.name.trim() !== m.away.name.trim(),
  );
  summary.listed = upcoming.length;
  const listedIds = new Set(upcoming.map((m) => m.id));
  for (const id of state.reads.keys()) if (!listedIds.has(id)) state.reads.delete(id);

  // Due a read: never read (not even before a restart: the stored board), then the most overdue.
  const keyOf = (id: number) => `${HULUSPORT_SOURCE_ID}:${hulusportRef(id)}`;
  const stored = await boardOddsTimes(
    ctx.db,
    upcoming.filter((m) => !state.reads.has(m.id)).map((m) => keyOf(m.id)),
  );
  const start = new Date(startMs);
  const due = upcoming
    .map((m) => {
      const at = state.reads.get(m.id)?.pricesAt ?? stored.get(keyOf(m.id))?.pricesAt ?? null;
      const overdue =
        at === null
          ? Number.POSITIVE_INFINITY
          : (startMs - at.getTime()) / hulusportReadEveryMs(m.kickoff, start);
      return { m, overdue };
    })
    .filter((x) => x.overdue >= 1)
    .sort((a, b) => b.overdue - a.overdue || a.m.kickoff.getTime() - b.m.kickoff.getTime());
  const batch = prices ? due.slice(0, Math.max(0, options.matchBudget)) : [];
  summary.waiting = due.length - batch.length;

  const readNow = new Set<number>();
  let lastError: unknown = null;
  for (const { m } of batch) {
    try {
      const match = await client.getMatch(m.id);
      state.reads.set(
        m.id,
        hulusportBoardMatch(match, {
          categoryName: config.categories.get(match.tournament.categoryId) ?? null,
          pricesAt: ctx.clock(),
        }),
      );
      readNow.add(m.id);
      summary.read += 1;
    } catch (error) {
      if (error instanceof hulu.CircuitOpenError) {
        summary.paused = { until: error.retryAt, reason: error.reason };
        lastError = error;
        break;
      }
      if (error instanceof hulu.NotFoundError) {
        summary.gone += 1;
        state.reads.delete(m.id);
        continue;
      }
      summary.failed += 1;
      lastError = error;
      ctx.logger.warn({ err: error, match: m.id }, 'hulusport match not read');
    }
  }

  const now = ctx.clock();
  if (summary.paused !== null || (summary.read === 0 && summary.failed > 0)) {
    await reportServiceFailure(ctx.db, 'mrx', now, describeHuluError(lastError));
  } else {
    await reportServiceOk(ctx.db, 'mrx', now);
  }

  const index = await aliasIndexCache(ctx).get('football');
  const rows: BoardOddsInput[] = [];
  const entries: BoardEntry[] = [];
  const candidates: HulusportFixtureCandidate[] = [];
  for (const m of upcoming) {
    const read = state.reads.get(m.id);
    // The names, kickoff and league from whichever is newer; the markets from the match's read.
    const listed = hulusportBoardMatch(m, {
      categoryName: config.categories.get(m.tournament.categoryId) ?? null,
      pricesAt: null,
    });
    const match: BoardMatch =
      read === undefined
        ? listed
        : read.pricesAt !== null && read.pricesAt.getTime() >= list.at
          ? read
          : { ...listed, markets: read.markets, dropped: read.dropped, pricesAt: read.pricesAt };
    if (match.expired) continue;
    if (match.pricesAt !== null) summary.matches += 1;
    const competition =
      match.leagueGroup === null ? match.leagueName : `${match.leagueGroup} - ${match.leagueName}`;
    const unknown: UnknownName[] = [];
    const ids = resolveNames(
      index,
      {
        sport: 'football',
        sourceId: HULUSPORT_SOURCE_ID,
        competition,
        home: match.home,
        away: match.away,
        kickoff: match.kickoff,
      },
      unknown,
    );
    let eventId: string | null = null;
    if (ids.homeTeamId !== null && ids.awayTeamId !== null && ids.homeTeamId !== ids.awayTeamId) {
      candidates.push({
        ref: match.id,
        competitionRaw: competition,
        homeRaw: match.home,
        awayRaw: match.away,
        kickoff: match.kickoff,
        homeTeamId: ids.homeTeamId,
        awayTeamId: ids.awayTeamId,
      });
      if (prices) {
        eventId = await findEventByTeams(
          ctx.db,
          { homeTeamId: ids.homeTeamId, awayTeamId: ids.awayTeamId, kickoff: match.kickoff },
          MARKET_ODDS_LINK_WINDOW_MS,
        );
      }
    } else {
      summary.unresolved += 1;
    }
    if (eventId !== null) summary.linked += 1;
    const sameTeam = ids.homeTeamId !== null && ids.homeTeamId === ids.awayTeamId;
    // The league as one of our competitions: by its full name, else by its plain name.
    const plain = resolveCompetition(index, {
      sportId: 'football',
      sourceId: HULUSPORT_SOURCE_ID,
      raw: match.leagueName,
    });
    entries.push({
      match,
      competitionId: ids.competitionId ?? (plain.status === 'resolved' ? plain.id : null),
      homeTeamId: sameTeam ? null : ids.homeTeamId,
      awayTeamId: sameTeam ? null : ids.awayTeamId,
      eventId,
      reprice: readNow.has(m.id),
      excluded: !known(m),
    });
    if (match.pricesAt === null) continue; // never read: nothing to store
    rows.push({
      sourceKey: keyOf(m.id),
      board: 'hulusport',
      competitionRaw: competition,
      homeRaw: match.home,
      awayRaw: match.away,
      kickoff: match.kickoff,
      homeTeamId: sameTeam ? null : ids.homeTeamId,
      awayTeamId: sameTeam ? null : ids.awayTeamId,
      eventId,
      markets: match.markets.map((x) => ({ type: x.type, line: x.line, prices: x.prices })),
      pricesAt: match.pricesAt,
      observedAt: now,
    });
  }
  if (prices) {
    await ctx.db.transaction((tx) => upsertBoardOdds(tx, rows));
    summary.boardEvents = await syncBoardEvents(ctx, entries, now);
    // Categories made before they carried a country code get their flag; never fails the read.
    try {
      const filled = await fillBoardCategoryCountries(ctx.db);
      if (filled > 0) ctx.logger.info({ filled }, 'hulusport board categories got a country');
    } catch (err) {
      ctx.logger.error({ err }, 'could not fill the country of board categories');
    }
  }
  if (fixtures) {
    // Once per fresh list read (every HULUSPORT_LIST_EVERY_MS); a failed read is a failed run.
    try {
      if (list.at === startMs) {
        summary.fixtures = await writeHulusportFixtures(ctx, {
          listedAt: new Date(list.at),
          listed: summary.listed,
          candidates,
        });
      } else if (state.listError?.at === startMs) {
        const reason = describeHuluError(state.listError.error);
        await recordHulusportFixtureFailure(ctx, new Date(startMs), reason);
      }
    } catch (err) {
      ctx.logger.error({ err }, 'mr-x fixtures not stored');
    }
  }
  ctx.logger.info({ ...summary }, 'hulusport board read');
  return summary;
}

/**
 * Whether Hulusport is read at all: only while the back office switch `hulusport_pricing` is on
 * (owner, 23 Nov 2026: an API switched off is not called and raises no alert). Off, nothing would
 * use the board anyway: no price and no Hulusport-only match is made from it.
 */
export async function hulusportReadWanted(ctx: Pick<ScraperContext, 'db'>): Promise<boolean> {
  return (await getBoardPricing(ctx.db, 'hulusport')).enabled;
}

/** The reader's client: our user agent, no response cache (every read is minutes apart). */
export function createHuluClient(
  ctx: ScraperContext,
  overrides: Partial<hulu.HuluClientOptions> = {},
): hulu.HuluClient {
  return new hulu.HuluClient({
    baseUrl: ctx.config.scraper.hulu.url ?? hulu.REAL_API_ORIGIN,
    userAgent: scraperUserAgent(ctx.config.scraper),
    responseCacheSize: 0,
    onWarning: (warning) => ctx.logger.warn({ warning }, 'hulusport: an entry was skipped'),
    onRetry: (info) =>
      ctx.logger.warn(
        { attempt: info.attempt, delayMs: info.delayMs, err: info.error.message },
        'hulusport: retrying a request',
      ),
    circuitBreaker: new hulu.CircuitBreaker({
      onCircuitOpen: (info) =>
        ctx.logger.error(
          {
            reason: info.reason,
            retryAt: info.retryAt.toISOString(),
            failures: info.consecutiveFailures,
            reopened: info.reopened,
          },
          'hulusport: requests paused (circuit open)',
        ),
      onCircuitClose: (info) =>
        ctx.logger.info({ downtimeMs: info.downtimeMs }, 'hulusport: requests resumed'),
    }),
    ...overrides,
  });
}

const sharedClients = new WeakMap<ScraperContext, hulu.HuluClient>();

/**
 * The one client of a scraper process, for the odds reader and the results task: they share its
 * pace (a request a second) and its circuit breaker, so a refusal stops both.
 */
export function sharedHuluClient(ctx: ScraperContext): hulu.HuluClient {
  let client = sharedClients.get(ctx);
  if (client === undefined) {
    client = createHuluClient(ctx);
    sharedClients.set(ctx, client);
  }
  return client;
}

/**
 * The interval task, or null when SCRAPER_HULU_URL is `off`. While `hulusport_pricing` is off and
 * the mr-x source is off (Back office -> Feed) it calls nothing; it only closes the stale prices of
 * Hulusport-only matches. With only the source on, it reads the list and writes it into the source
 * (tasks/hulusport-fixtures.ts): no match document, board price or board event.
 */
export function hulusportTask(ctx: ScraperContext): IntervalTask | null {
  const { url, matchesPerMinute } = ctx.config.scraper.hulu;
  if (url === null) return null;
  const client = sharedHuluClient(ctx);
  const state = newHulusportReaderState();
  const matchBudget = Math.round((matchesPerMinute * HULUSPORT_INTERVAL_MS) / MINUTE_MS);
  return intervalTask({
    name: 'hulusport',
    intervalMs: HULUSPORT_INTERVAL_MS,
    run: async () => {
      try {
        const prices = await hulusportReadWanted(ctx);
        const fixtures = (await ensureMrxFixtureSource(ctx)).enabled;
        if (!prices && !fixtures) return;
        await readHulusportBoard(ctx, client, state, { matchBudget, prices, fixtures });
      } catch (error) {
        await reportServiceFailure(ctx.db, 'mrx', ctx.clock(), describeHuluError(error));
        throw error;
      } finally {
        // Also after a failed read: stale prices must not stay open.
        await sweepBoardEvents(ctx, ctx.clock());
      }
    },
    logger: ctx.logger,
  });
}
