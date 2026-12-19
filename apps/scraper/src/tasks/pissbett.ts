import {
  findEventByTeams,
  getBoardPricing,
  getPissbettEvents,
  reportServiceFailure,
  reportServiceOk,
  upsertBoardOdds,
  type BoardOddsInput,
} from '@vamos/db';
import {
  foldMrpPage,
  MARKET_ODDS_LINK_WINDOW_MS,
  mrpFetchPath,
  mrpMessagesPath,
  newMrpState,
  parseMrpPage,
  PISSBETT_BOARD,
  pissbettMatches,
  pissbettPricesMaxAgeMs,
  type MrpState,
} from '@vamos/scraper';
import type { ScraperContext } from '../context';
import { plain, proxyProblem } from '../lib/board-proxy';
import { intervalTask, type IntervalTask } from '../lib/interval';
import {
  closeStartedBoardEvents,
  sweepPissbettEvents,
  sweepRetiredBoardEvents,
  syncPissbettEvents,
  type BoardEntry,
  type BoardPassSummary,
} from '../pipeline/board-events';
import {
  enabledCompetitionIds,
  internationalCompetition,
  linkByOneTeam,
} from '../pipeline/board-link';
import { aliasIndexCache, resolveNames, type UnknownName } from '../pipeline/run-source';
import { recordBoardFixtures, type BoardFixturesSummary } from './board-fixtures';

/**
 * Reads pissbett1's board through the owner's mr-p proxy (owner, 10 Dec 2026: mr-p in place of mr-x;
 * docs/plans/mr-p-board.md) and stores each upcoming football match of its latest snapshot in
 * scrape_board_odds as board `pissbett`, linked to the Nahubet event with the same two teams and a
 * kickoff within MARKET_ODDS_LINK_WINDOW_MS. Nothing here changes a price: the pricing step uses the
 * board only while the back office switch `pissbett_pricing` is on, and only for markets Nahubet
 * already prices (event-pricing.ts, boardRule). mr-p records what pissbett1's home page receives over
 * its WebSocket; reading it makes mr-p ask pissbett1 nothing.
 *
 * While the switch `pissbett_events` is on, its matches in leagues we do not list become events of
 * their own (board-events.ts, phase 2 of the plan). Its matches in our leagues are fixtures of the
 * source `board-mrp-fixtures` (board-fixtures.ts, docs/scraper.md F8): ours when we do not have them.
 *
 * Team names resolve as every source's do (rule N2: aliases, catalogue names, the name without its
 * legal form). A match whose one name does not resolve links by its other team when exactly one of
 * our events has that team on the same side at that kickoff and the name is that event's other team
 * (linkByOneTeam, 13 Dec 2026); otherwise it stays unlinked.
 */

const FETCH_TIMEOUT_MS = 30_000;
const MAX_BODY_BYTES = 32 * 1024 * 1024;
/** Pages of messages read per read at most (mr-p answers up to 1000 messages a page). */
const MAX_PAGES_PER_READ = 10;

/** What earlier reads built (the snapshot and the names), kept in memory. */
export interface PissbettReaderState {
  mrp: MrpState;
}

export const newPissbettReaderState = (): PissbettReaderState => ({ mrp: newMrpState() });

const states = new WeakMap<object, PissbettReaderState>();
function stateOf(ctx: ScraperContext): PissbettReaderState {
  let state = states.get(ctx);
  if (state === undefined) {
    state = newPissbettReaderState();
    states.set(ctx, state);
  }
  return state;
}

export interface PissbettReadSummary {
  /** Upcoming football matches of the snapshot with markets. */
  matches: number;
  linked: number;
  /** Matches whose team names did not both resolve. */
  unresolved: number;
  /** Of them, linked by their one resolved team (linkByOneTeam). */
  linkedByOneTeam: number;
  /** Matches without markets, live, blocked or past their kickoff: not stored. */
  skipped: number;
  /** Matches whose teams or league the menu does not name yet. */
  unnamed: number;
  /** Pages of messages read from mr-p this time. */
  pages: number;
  /** When pissbett1 sent the snapshot (its prices hold as of then); null: none yet. */
  snapshotAt: string | null;
  /** mr-p-only matches (switch `pissbett_events`); absent when the snapshot had none to list. */
  boardEvents?: BoardPassSummary;
  /** mr-p-only matches closed at once: started, blocked or moved earlier on the board (M1). */
  closedStarted?: number;
  /** Its matches of our leagues written as fixtures (F8); absent when none were written this read. */
  ourFixtures?: BoardFixturesSummary;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** One read of mr-p (a failed read throws; the interval task logs it and carries on). */
export async function readPissbettBoard(
  ctx: ScraperContext,
  fetchImpl: FetchLike = fetch,
  state: PissbettReaderState = stateOf(ctx),
): Promise<PissbettReadSummary> {
  const { url: base, token } = ctx.config.scraper.pissbett;
  const summary: PissbettReadSummary = {
    matches: 0,
    linked: 0,
    unresolved: 0,
    linkedByOneTeam: 0,
    skipped: 0,
    unnamed: 0,
    pages: 0,
    snapshotAt: null,
  };
  if (base === null) return summary;

  for (let i = 0; i < MAX_PAGES_PER_READ; i++) {
    const response = await fetchImpl(
      `${base}${mrpMessagesPath(state.mrp.next, state.mrp.sessionId)}`,
      {
        headers: {
          accept: 'application/json',
          ...(token === null ? {} : { 'x-proxy-token': token }),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );
    const body = await response.text();
    if (body.length > MAX_BODY_BYTES) throw new Error(`mr-p: ${body.length} bytes is too large`);
    if (!response.ok) {
      let why = '';
      try {
        const doc = JSON.parse(body) as unknown;
        if (doc && typeof doc === 'object' && 'error' in doc && typeof doc.error === 'string') {
          why = `: ${plain(doc.error)}`;
        }
      } catch {
        // not JSON: the status alone
      }
      throw new Error(`mr-p: HTTP ${response.status}${why}`);
    }
    const page = parseMrpPage(body);
    if (page === null) throw new Error('mr-p: the answer is not a messages page');
    state.mrp = foldMrpPage(state.mrp, page);
    summary.pages += 1;
    if (!page.more) break;
  }

  const now = ctx.clock();
  summary.snapshotAt = state.mrp.snapshotAt?.toISOString() ?? null;
  const { matches, unnamed } = pissbettMatches(state.mrp, now);
  summary.unnamed = unnamed;
  const index = await aliasIndexCache(ctx).get('football');
  const enabledCompetitions = await enabledCompetitionIds(ctx);
  const rows: BoardOddsInput[] = [];
  const entries: BoardEntry[] = [];
  for (const match of matches) {
    if (match.pricesAt === null || match.markets.length === 0 || match.expired) {
      summary.skipped += 1;
      continue;
    }
    summary.matches += 1;
    const competition =
      match.leagueGroup === null ? match.leagueName : `${match.leagueGroup} - ${match.leagueName}`;
    const unknown: UnknownName[] = [];
    const ids = resolveNames(
      index,
      {
        sport: 'football',
        sourceId: PISSBETT_BOARD,
        competition,
        home: match.home,
        away: match.away,
        kickoff: match.kickoff,
      },
      unknown,
    );
    let eventId: string | null = null;
    const sameTeam = ids.homeTeamId !== null && ids.homeTeamId === ids.awayTeamId;
    let homeTeamId = sameTeam ? null : ids.homeTeamId;
    let awayTeamId = sameTeam ? null : ids.awayTeamId;
    if (homeTeamId !== null && awayTeamId !== null) {
      eventId = await findEventByTeams(
        ctx.db,
        { homeTeamId, awayTeamId, kickoff: match.kickoff },
        MARKET_ODDS_LINK_WINDOW_MS,
      );
    } else {
      summary.unresolved += 1;
      const link = await linkByOneTeam(ctx, index, match, { homeTeamId, awayTeamId });
      if (link !== null) {
        ({ eventId, homeTeamId, awayTeamId } = link);
        summary.linkedByOneTeam += 1;
      }
    }
    if (eventId !== null) summary.linked += 1;
    // "Europe - UEFA Champions League" is our Champions League by its bare name (international only).
    const competitionId =
      ids.competitionId ??
      internationalCompetition(index, PISSBETT_BOARD, match, enabledCompetitions);
    entries.push({ match, competitionId, homeTeamId, awayTeamId, eventId });
    rows.push({
      sourceKey: `${PISSBETT_BOARD}:${match.id}`,
      board: 'pissbett',
      competitionRaw: competition,
      homeRaw: match.home,
      awayRaw: match.away,
      kickoff: match.kickoff,
      homeTeamId,
      awayTeamId,
      eventId,
      markets: match.markets.map((m) => ({ type: m.type, line: m.line, prices: m.prices })),
      pricesAt: match.pricesAt,
      observedAt: now,
      fixtureId: null,
    });
  }
  await ctx.db.transaction((tx) => upsertBoardOdds(tx, rows));
  summary.boardEvents = await syncPissbettEvents(ctx, entries, now);
  // M1: a match pissbett1 shows started or blocked, or moved earlier than our start at the last
  // minute, closes for betting at once (its start stays: late bets are for a person).
  const closed = await closeStartedBoardEvents(
    ctx,
    PISSBETT_BOARD,
    matches.map((m) => ({
      id: m.id,
      kickoff: m.kickoff,
      live: m.expired && m.kickoff.getTime() > now.getTime(),
    })),
    now,
  );
  if (closed > 0) summary.closedStarted = closed;
  try {
    const fixtures = await recordBoardFixtures(
      ctx,
      'pissbett',
      entries,
      now,
      pissbettPricesMaxAgeMs,
    );
    if (fixtures !== null) summary.ourFixtures = fixtures;
  } catch (error) {
    // The prices are stored: the fixtures are tried again with a later read.
    ctx.logger.warn({ err: (error as Error).message }, 'mr-p fixtures of our leagues not written');
  }
  ctx.logger.info({ ...summary }, 'pissbett board read');
  return summary;
}

/** Whether mr-p can serve pissbett1's data now (its `/health`); null when fine or not configured. */
export async function mrpProblem(
  ctx: Pick<ScraperContext, 'config'>,
  fetchImpl: FetchLike = fetch,
): Promise<string | null> {
  const { url: base, token } = ctx.config.scraper.pissbett;
  return base === null ? null : proxyProblem('mr-p', base, token, fetchImpl);
}

/** pissbett1's JSON for an API `endpoint`, through mr-p's `/api/fetch` (an error answer throws). */
export async function mrpGet(
  ctx: Pick<ScraperContext, 'config'>,
  endpoint: string,
  fetchImpl: FetchLike = fetch,
): Promise<string> {
  const { url: base, token } = ctx.config.scraper.pissbett;
  if (base === null) throw new Error('SCRAPER_PISSBETT_URL is not set');
  const response = await fetchImpl(`${base}${mrpFetchPath(endpoint)}`, {
    headers: { accept: 'application/json', ...(token === null ? {} : { 'x-proxy-token': token }) },
    redirect: 'error',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const body = await response.text();
  if (body.length > MAX_BODY_BYTES) throw new Error(`mr-p: ${body.length} bytes is too large`);
  if (!response.ok) {
    let why = '';
    try {
      const doc = JSON.parse(body) as unknown;
      if (doc && typeof doc === 'object' && 'error' in doc && typeof doc.error === 'string') {
        why = `: ${plain(doc.error)}`;
      }
    } catch {
      // not JSON: the status alone
    }
    throw new Error(`mr-p: HTTP ${response.status}${why}`);
  }
  return body;
}

/**
 * Whether pissbett1's board is read: while `pissbett_pricing` or `pissbett_events` is on (owner, 23 Nov 2026: an API
 * switched off is not called and raises no alert).
 */
export async function pissbettReadWanted(ctx: Pick<ScraperContext, 'db'>): Promise<boolean> {
  return (
    (await getBoardPricing(ctx.db, 'pissbett')).enabled || (await getPissbettEvents(ctx.db)).enabled
  );
}

/**
 * The interval task, or null when SCRAPER_PISSBETT_URL is not set. While both its switches are off it
 * calls nothing; it only closes the stale prices of mr-p-only matches. The service status key is `mrp` (Service health, alerts).
 */
export function pissbettTask(ctx: ScraperContext): IntervalTask | null {
  const { url, intervalMs } = ctx.config.scraper.pissbett;
  if (url === null) return null;
  return intervalTask({
    name: 'pissbett',
    intervalMs,
    run: async () => {
      try {
        if (!(await pissbettReadWanted(ctx))) return;
        await readPissbettBoard(ctx);
        const problem = await mrpProblem(ctx);
        if (problem === null) await reportServiceOk(ctx.db, 'mrp', ctx.clock());
        else await reportServiceFailure(ctx.db, 'mrp', ctx.clock(), problem);
      } catch (error) {
        await reportServiceFailure(ctx.db, 'mrp', ctx.clock(), (error as Error).message);
        throw error;
      } finally {
        // Also after a failed read: stale prices must not stay open.
        await sweepPissbettEvents(ctx, ctx.clock());
        await sweepRetiredBoardEvents(ctx, ctx.clock());
      }
    },
    logger: ctx.logger,
  });
}
