import {
  findEventByTeams,
  getBoardPricing,
  getMeribetsEvents,
  reportServiceFailure,
  reportServiceOk,
  upsertBoardOdds,
  type BoardOddsInput,
} from '@vamos/db';
import {
  foldMrrTopPage,
  MARKET_ODDS_LINK_WINDOW_MS,
  MERIBETS_BOARD,
  meribetsMatches,
  meribetsPricesMaxAgeMs,
  mrrTopPath,
  newMrrTopState,
  parseMrrTopPage,
  type MrrTopState,
} from '@vamos/scraper';
import type { ScraperContext } from '../context';
import { plain, proxyProblem } from '../lib/board-proxy';
import { intervalTask, type IntervalTask } from '../lib/interval';
import {
  sweepMeribetsEvents,
  sweepRetiredBoardEvents,
  syncMeribetsEvents,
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
 * Reads meribets' board through the owner's mr-r proxy (owner, 13 Dec 2026: mr-r in place of mr-z;
 * docs/plans/mr-r-board.md) and stores each upcoming football match of its feed in scrape_board_odds
 * as board `meribets`, linked to the Nahubet event with the same two teams and a kickoff within
 * MARKET_ODDS_LINK_WINDOW_MS. Nothing here changes a price: the pricing step uses the board only
 * while the back office switch `meribets_pricing` is on, and only for markets Nahubet already prices
 * (event-pricing.ts, boardRule). mr-r keeps its feed (`/api/top`) fresh in the background; reading
 * it makes mr-r ask meribets nothing. The first read takes the whole feed, every later one only what
 * changed (its cursor is kept in memory: a restart reads the whole feed again).
 *
 * While the switch `meribets_events` is on, its matches in leagues we do not list become events of
 * their own (board-events.ts), re-priced only when mr-r renewed their prices. Its matches in our
 * leagues are fixtures of the source `board-mrr-fixtures` (board-fixtures.ts, docs/scraper.md F8):
 * ours when we do not have them.
 *
 * Team names resolve as every source's do (rule N2: aliases, catalogue names, the name without its
 * legal form). A match whose one name does not resolve links by its other team when exactly one of
 * our events has that team on the same side at that kickoff and the name is that event's other team
 * (linkByOneTeam, 13 Dec 2026); otherwise it stays unlinked.
 */

/** A whole read is about 5 MB of JSON (gzipped on the wire). */
const FETCH_TIMEOUT_MS = 60_000;
const MAX_BODY_BYTES = 64 * 1024 * 1024;
/** Answers read per read at most (mr-r serves the whole feed, or all its changes, in one). */
const MAX_PAGES_PER_READ = 5;

/** What earlier reads built (the feed, and what each match's prices were last taken as), in memory. */
export interface MeribetsReaderState {
  top: MrrTopState;
  /** Per match, its prices time and kickoff when last read: the same again needs no re-pricing. */
  read: Map<string, string>;
}

export const newMeribetsReaderState = (): MeribetsReaderState => ({
  top: newMrrTopState(),
  read: new Map(),
});

const states = new WeakMap<object, MeribetsReaderState>();
function stateOf(ctx: ScraperContext): MeribetsReaderState {
  let state = states.get(ctx);
  if (state === undefined) {
    state = newMeribetsReaderState();
    states.set(ctx, state);
  }
  return state;
}

export interface MeribetsReadSummary {
  /** Upcoming football matches of the feed with prices. */
  matches: number;
  linked: number;
  /** Matches whose team names did not both resolve. */
  unresolved: number;
  /** Of them, linked by their one resolved team (linkByOneTeam). */
  linkedByOneTeam: number;
  /** Matches without prices yet, or past their kickoff: not stored. */
  skipped: number;
  /** Matches whose teams or league mr-r has no name for yet. */
  unnamed: number;
  /** Answers read from mr-r this time. */
  pages: number;
  /** When mr-r's feed last changed; null: never read. */
  feedAt: string | null;
  /** True while mr-r says its feed is not ranked anew (just started, or failing for 15 minutes). */
  stale: boolean;
  /** mr-r-only matches (switch `meribets_events`); absent when the feed had none to list. */
  boardEvents?: BoardPassSummary;
  /** Its matches of our leagues written as fixtures (F8); absent when none were written this read. */
  ourFixtures?: BoardFixturesSummary;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

async function mrrBody(
  base: string,
  token: string | null,
  path: string,
  fetchImpl: FetchLike,
): Promise<string> {
  const response = await fetchImpl(`${base}${path}`, {
    headers: { accept: 'application/json', ...(token === null ? {} : { 'x-proxy-token': token }) },
    redirect: 'error',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const body = await response.text();
  if (body.length > MAX_BODY_BYTES) throw new Error(`mr-r: ${body.length} bytes is too large`);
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
    throw new Error(`mr-r: HTTP ${response.status}${why}`);
  }
  return body;
}

/** mr-r's answer to `path` (an error answer throws). */
export async function mrrGet(
  ctx: Pick<ScraperContext, 'config'>,
  path: string,
  fetchImpl: FetchLike = fetch,
): Promise<string> {
  const { url: base, token } = ctx.config.scraper.meribets;
  if (base === null) throw new Error('SCRAPER_MERIBETS_URL is not set');
  return mrrBody(base, token, path, fetchImpl);
}

/** One read of mr-r (a failed read throws; the interval task logs it and carries on). */
export async function readMeribetsBoard(
  ctx: ScraperContext,
  fetchImpl: FetchLike = fetch,
  state: MeribetsReaderState = stateOf(ctx),
): Promise<MeribetsReadSummary> {
  const { url: base, token } = ctx.config.scraper.meribets;
  const summary: MeribetsReadSummary = {
    matches: 0,
    linked: 0,
    unresolved: 0,
    linkedByOneTeam: 0,
    skipped: 0,
    unnamed: 0,
    pages: 0,
    feedAt: null,
    stale: true,
  };
  if (base === null) return summary;

  for (let i = 0; i < MAX_PAGES_PER_READ; i++) {
    const whole = state.top.next === null;
    const page = parseMrrTopPage(await mrrBody(base, token, mrrTopPath(state.top.next), fetchImpl));
    if (page === null) throw new Error('mr-r: the answer is not its feed');
    state.top = foldMrrTopPage(state.top, page, whole);
    summary.pages += 1;
    if (!page.more) break;
  }

  const now = ctx.clock();
  summary.feedAt = state.top.updatedAt?.toISOString() ?? null;
  summary.stale = state.top.stale;
  const { matches, unnamed } = meribetsMatches(state.top, now);
  summary.unnamed = unnamed;
  const index = await aliasIndexCache(ctx).get('football');
  const enabledCompetitions = await enabledCompetitionIds(ctx);
  const rows: BoardOddsInput[] = [];
  const entries: BoardEntry[] = [];
  const read = new Map<string, string>();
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
        sourceId: MERIBETS_BOARD,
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
    const readAs = `${match.pricesAt.toISOString()}|${match.kickoff.toISOString()}`;
    read.set(match.id, readAs);
    entries.push({
      match,
      // "Europe - UEFA Champions League" is our Champions League by its bare name (international only).
      competitionId:
        ids.competitionId ??
        internationalCompetition(index, MERIBETS_BOARD, match, enabledCompetitions),
      homeTeamId,
      awayTeamId,
      eventId,
      reprice: state.read.get(match.id) !== readAs,
    });
    rows.push({
      sourceKey: `${MERIBETS_BOARD}:${match.id}`,
      board: 'meribets',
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
  summary.boardEvents = await syncMeribetsEvents(ctx, entries, now);
  try {
    const fixtures = await recordBoardFixtures(
      ctx,
      'meribets',
      entries,
      now,
      meribetsPricesMaxAgeMs,
    );
    if (fixtures !== null) summary.ourFixtures = fixtures;
  } catch (error) {
    // The prices are stored: the fixtures are tried again with a later read.
    ctx.logger.warn({ err: (error as Error).message }, 'mr-r fixtures of our leagues not written');
  }
  state.read = read;
  ctx.logger.info({ ...summary }, 'meribets board read');
  return summary;
}

/** Whether mr-r can serve meribets' data now (its `/health`); null when fine or not configured. */
export async function mrrProblem(
  ctx: Pick<ScraperContext, 'config'>,
  fetchImpl: FetchLike = fetch,
): Promise<string | null> {
  const { url: base, token } = ctx.config.scraper.meribets;
  return base === null ? null : proxyProblem('mr-r', base, token, fetchImpl);
}

/**
 * Whether meribets' board is read: while `meribets_pricing` or `meribets_events` is on (owner, 23 Nov
 * 2026: an API switched off is not called and raises no alert).
 */
export async function meribetsReadWanted(ctx: Pick<ScraperContext, 'db'>): Promise<boolean> {
  return (
    (await getBoardPricing(ctx.db, 'meribets')).enabled || (await getMeribetsEvents(ctx.db)).enabled
  );
}

/**
 * The interval task, or null when SCRAPER_MERIBETS_URL is not set. While both its switches are off
 * it calls nothing; it only closes the stale prices of mr-r-only matches. The service status key is
 * `mrr` (Service health, alerts).
 */
export function meribetsTask(ctx: ScraperContext): IntervalTask | null {
  const { url, intervalMs } = ctx.config.scraper.meribets;
  if (url === null) return null;
  return intervalTask({
    name: 'meribets',
    intervalMs,
    run: async () => {
      try {
        if (!(await meribetsReadWanted(ctx))) return;
        await readMeribetsBoard(ctx);
        const problem = await mrrProblem(ctx);
        if (problem === null) await reportServiceOk(ctx.db, 'mrr', ctx.clock());
        else await reportServiceFailure(ctx.db, 'mrr', ctx.clock(), problem);
      } catch (error) {
        await reportServiceFailure(ctx.db, 'mrr', ctx.clock(), (error as Error).message);
        throw error;
      } finally {
        // Also after a failed read: stale prices must not stay open.
        await sweepMeribetsEvents(ctx, ctx.clock());
        await sweepRetiredBoardEvents(ctx, ctx.clock());
      }
    },
    logger: ctx.logger,
  });
}
