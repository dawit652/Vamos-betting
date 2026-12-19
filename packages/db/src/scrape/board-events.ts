import { createHash } from 'node:crypto';
import { countryCodeOfName, SCRAPED_FEED_PROVIDER } from '@vamos/core';
import { and, asc, eq, gt, gte, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { DbExecutor, DbTransaction } from '../ledger/types';
import { categories, competitions, events, teams } from '../schema/catalog';
import {
  scrapeBoardCompetitions,
  scrapeBoardOdds,
  scrapeBoardResults,
  scrapeBoardTeams,
  scrapeSources,
} from '../schema/scrape';
import { resultEvent, type ResultEventOutcome } from '../catalog/results';
import type { BoardName } from './board-odds';
import { clampLimit } from './common';
import { jackpotDependsOn } from './events';

/**
 * Matches of a competitor board (Narobet, docs/plans/narobet-events.md; pissbett1, docs/plans/
 * mr-p-board.md) that Nahubet does not list itself become events of their own: feed_provider
 * the board's name, in competitions and with teams the scraper creates for them
 * (scrape_board_competitions, scrape_board_teams). These are the catalogue writes; the decisions
 * are in apps/scraper (pipeline/board-events.ts).
 */

/**
 * Every feed provider of a competitor board's own matches: Narobet's (mr-z1), pissbett1's (mr-p) and
 * the past ones of Hulusport (mr-x, removed on 11 Dec 2026; its finished matches stay). Their
 * matches take the board caps (`board_risk_limits`) when a bet is placed.
 */
export const BOARD_FEED_PROVIDERS: readonly string[] = [
  'hulusport',
  'narobet',
  'pissbett',
  'meribets',
];
const SPORT = 'football';
/** Board competitions sort after Nahubet's own. */
const BOARD_SORT_ORDER = 1000;
/**
 * The slug prefix of a board's competitions (their league keys are the board's own ids, which may
 * clash between boards). Categories are shared: one per country, `hl-<country>`, whichever board
 * made it first.
 */
const COMPETITION_SLUG_PREFIX: Readonly<Record<BoardName, string>> = {
  pissbett: 'pb',
  meribets: 'mb',
};

/** ASCII slug: accents dropped, anything else not a letter or digit becomes one dash. */
export function boardSlug(text: string): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug === '' ? 'x' : slug;
}

export interface BoardCatalog {
  /** Board league key -> competition id. */
  competitionByLeague: Map<string, string>;
  /** Raw team name -> team id. */
  teamByName: Map<string, string>;
  competitionIds: Set<string>;
  teamIds: Set<string>;
  /**
   * The teams every board created (this board's and the others'): a board match may use another
   * board's team, so a club both boards list is one team, and one match is never listed twice.
   */
  anyBoardTeamIds: Set<string>;
  /** The competitions every board created: a league one of them names is never "ours". */
  anyBoardCompetitionIds: Set<string>;
}

/** What the board created so far (small tables: read whole once per pass). */
export async function loadBoardCatalog(exec: DbExecutor, board: BoardName): Promise<BoardCatalog> {
  const [comps, teamRows] = await Promise.all([
    exec
      .select({
        board: scrapeBoardCompetitions.board,
        key: scrapeBoardCompetitions.leagueKey,
        id: scrapeBoardCompetitions.competitionId,
      })
      .from(scrapeBoardCompetitions),
    exec
      .select({
        board: scrapeBoardTeams.board,
        name: scrapeBoardTeams.rawName,
        id: scrapeBoardTeams.teamId,
      })
      .from(scrapeBoardTeams),
  ]);
  const own = teamRows.filter((r) => r.board === board);
  const ownComps = comps.filter((r) => r.board === board);
  return {
    competitionByLeague: new Map(ownComps.map((r) => [r.key, r.id])),
    teamByName: new Map(own.map((r) => [r.name, r.id])),
    competitionIds: new Set(ownComps.map((r) => r.id)),
    teamIds: new Set(own.map((r) => r.id)),
    anyBoardTeamIds: new Set(teamRows.map((r) => r.id)),
    anyBoardCompetitionIds: new Set(comps.map((r) => r.id)),
  };
}

/**
 * The competition of a board league, created on first sight: in a category named after the league's
 * country or region (`group`; 'Other' when unknown; categories keep the `hl-` prefix they got from
 * the first board, Hulusport, removed on 11 Dec 2026), slug `<board prefix>-<league key>` (`nb-` for
 * Narobet, `pb-` for pissbett1), sorted after ours.
 */
export async function ensureBoardCompetition(
  tx: DbTransaction,
  input: {
    board: BoardName;
    leagueKey: string;
    name: string;
    group: string | null;
  },
): Promise<string> {
  const [mapped] = await tx
    .select({ id: scrapeBoardCompetitions.competitionId })
    .from(scrapeBoardCompetitions)
    .where(
      and(
        eq(scrapeBoardCompetitions.board, input.board),
        eq(scrapeBoardCompetitions.leagueKey, input.leagueKey),
      ),
    );
  if (mapped !== undefined) return mapped.id;
  const groupName = input.group ?? 'Other';
  const categorySlug = `hl-${boardSlug(groupName)}`;
  await tx
    .insert(categories)
    .values({
      sportId: SPORT,
      slug: categorySlug,
      name: { en: groupName },
      countryCode: countryCodeOfName(groupName),
      sortOrder: BOARD_SORT_ORDER,
    })
    .onConflictDoNothing();
  const [category] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.sportId, SPORT), eq(categories.slug, categorySlug)));
  const slug = `${COMPETITION_SLUG_PREFIX[input.board]}-${boardSlug(input.leagueKey)}`;
  // Many leagues share a name ("Premier League"). A second competition with a name the catalogue
  // already has would make that name ambiguous for every source that resolves it by name, so the
  // board's league takes its country, then its key, until the name is free.
  let name = input.name;
  for (const candidate of [
    input.name,
    `${input.name} (${groupName})`,
    `${input.name} (${groupName}, ${input.leagueKey})`,
  ]) {
    name = candidate;
    const [taken] = await tx
      .select({ id: competitions.id })
      .from(competitions)
      .where(
        and(
          eq(competitions.sportId, SPORT),
          sql`lower(${competitions.name}->>'en') = lower(${candidate})`,
        ),
      )
      .limit(1);
    if (taken === undefined) break;
  }
  await tx
    .insert(competitions)
    .values({
      sportId: SPORT,
      categoryId: category!.id,
      slug,
      name: { en: name },
      sortOrder: BOARD_SORT_ORDER,
    })
    .onConflictDoNothing();
  const [competition] = await tx
    .select({ id: competitions.id })
    .from(competitions)
    .where(and(eq(competitions.sportId, SPORT), eq(competitions.slug, slug)));
  await tx
    .insert(scrapeBoardCompetitions)
    .values({ board: input.board, leagueKey: input.leagueKey, competitionId: competition!.id })
    .onConflictDoNothing();
  return competition!.id;
}

/**
 * Gives the board's categories created before they carried a country (slug `hl-...`, no code) the
 * code of the country their name says. Idempotent; returns how many it filled. A name that is not a
 * country (International, Africa) stays without one and is looked at again next time (few rows).
 */
export async function fillBoardCategoryCountries(exec: DbExecutor): Promise<number> {
  const open = await exec
    .select({ id: categories.id, name: sql<string>`${categories.name}->>'en'` })
    .from(categories)
    .where(and(sql`${categories.slug} LIKE 'hl-%'`, isNull(categories.countryCode)));
  let filled = 0;
  for (const row of open) {
    const code = countryCodeOfName(row.name ?? '');
    if (code === null) continue;
    await exec
      .update(categories)
      .set({ countryCode: code })
      .where(and(eq(categories.id, row.id), isNull(categories.countryCode)));
    filled += 1;
  }
  return filled;
}

/**
 * The team of a board team name, created on first sight with the name as given. The short name must
 * be unique per sport: when another team already has it (a spelling the alias rules did not match
 * to it), the new team gets the name with a short tag.
 */
export async function ensureBoardTeam(
  tx: DbTransaction,
  input: { board: BoardName; rawName: string },
): Promise<string> {
  const [mapped] = await tx
    .select({ id: scrapeBoardTeams.teamId })
    .from(scrapeBoardTeams)
    .where(
      and(eq(scrapeBoardTeams.board, input.board), eq(scrapeBoardTeams.rawName, input.rawName)),
    );
  if (mapped !== undefined) return mapped.id;
  const tag = createHash('sha256').update(input.rawName).digest('hex').slice(0, 4);
  let teamId: string | undefined;
  for (const shortName of [input.rawName, `${input.rawName} (${tag})`]) {
    const [row] = await tx
      .insert(teams)
      .values({ sportId: SPORT, name: { en: input.rawName }, shortName })
      .onConflictDoNothing()
      .returning({ id: teams.id });
    if (row !== undefined) {
      teamId = row.id;
      break;
    }
  }
  if (teamId === undefined) throw new Error(`no free short name for board team "${input.rawName}"`);
  await tx.insert(scrapeBoardTeams).values({ board: input.board, rawName: input.rawName, teamId });
  return teamId;
}

export interface BoardEventRow {
  eventId: string;
  feedRef: string;
  startTime: Date;
  bettingOpen: boolean;
}

/** Scheduled, unresulted board events of one feed provider that start after `after`. */
export async function listBoardEvents(
  exec: DbExecutor,
  after: Date,
  feedProvider: string,
): Promise<BoardEventRow[]> {
  return exec
    .select({
      eventId: events.id,
      feedRef: events.feedRef,
      startTime: events.startTime,
      bettingOpen: events.bettingOpen,
    })
    .from(events)
    .where(
      and(
        eq(events.feedProvider, feedProvider),
        eq(events.status, 'scheduled'),
        isNull(events.resultedAt),
        gt(events.startTime, after),
      ),
    )
    .orderBy(asc(events.startTime));
}

/**
 * Moves an upcoming board event to another board (owner, 13 Dec 2026: of two boards listing one
 * match, the one that can price it takes it over; docs/plans/mr-r-board.md, phase 2): its feed
 * provider and ref become the other board's, nothing else changes (teams, competition, markets,
 * bets). False when it is not that board's upcoming event any more, or the other board already has
 * an event under that ref.
 */
export async function moveBoardEvent(
  tx: DbTransaction,
  input: {
    eventId: string;
    from: { feedProvider: string; feedRef: string };
    to: { feedProvider: string; feedRef: string };
  },
): Promise<boolean> {
  const [taken] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(eq(events.feedProvider, input.to.feedProvider), eq(events.feedRef, input.to.feedRef)),
    )
    .limit(1);
  if (taken !== undefined) return false;
  const moved = await tx
    .update(events)
    .set({ feedProvider: input.to.feedProvider, feedRef: input.to.feedRef, updatedAt: sql`now()` })
    .where(
      and(
        eq(events.id, input.eventId),
        eq(events.feedProvider, input.from.feedProvider),
        eq(events.feedRef, input.from.feedRef),
        eq(events.status, 'scheduled'),
        isNull(events.resultedAt),
      ),
    )
    .returning({ id: events.id });
  return moved.length === 1;
}

export interface BoardEventNear {
  eventId: string;
  feedProvider: string;
  feedRef: string;
  homeTeamId: string;
  awayTeamId: string;
  home: string;
  away: string;
  startTime: Date;
  /** Its open markets (0: suspended whole, by the feed or a trader). */
  openMarkets: number;
}

/**
 * Every board's unresulted events (scheduled or live) starting in [from, to]: what a new board
 * match is compared with, so that one match is never listed twice (docs/plans/narobet-events.md).
 */
export async function listBoardEventsBetween(
  exec: DbExecutor,
  window: { from: Date; to: Date },
): Promise<BoardEventNear[]> {
  const home = sql<string>`(SELECT t.name->>'en' FROM teams t WHERE t.id = ${events.homeTeamId})`;
  const away = sql<string>`(SELECT t.name->>'en' FROM teams t WHERE t.id = ${events.awayTeamId})`;
  return exec
    .select({
      eventId: events.id,
      feedProvider: events.feedProvider,
      feedRef: events.feedRef,
      homeTeamId: events.homeTeamId,
      awayTeamId: events.awayTeamId,
      home,
      away,
      startTime: events.startTime,
      // Qualified by hand: inside a subquery drizzle prints a bare "id", which would be markets.id.
      openMarkets: sql<number>`(SELECT count(*) FROM markets m
          WHERE m.event_id = "events"."id" AND m.status = 'open')`.mapWith(Number),
    })
    .from(events)
    .where(
      and(
        inArray(events.feedProvider, [...BOARD_FEED_PROVIDERS]),
        inArray(events.status, ['scheduled', 'live']),
        isNull(events.resultedAt),
        gte(events.startTime, window.from),
        lte(events.startTime, window.to),
      ),
    );
}

/**
 * The API-Football leagues Nahubet follows itself: the `leagueIds` of every enabled API-Football
 * source. A board league with one of these ids is ours, never a board's.
 */
export async function followedApiFootballLeagueIds(exec: DbExecutor): Promise<Set<number>> {
  const rows = await exec
    .select({ config: scrapeSources.config })
    .from(scrapeSources)
    .where(and(eq(scrapeSources.adapter, 'apifootball'), eq(scrapeSources.enabled, true)));
  const ids = new Set<number>();
  for (const row of rows) {
    const list = (row.config as { leagueIds?: unknown }).leagueIds;
    if (!Array.isArray(list)) continue;
    for (const id of list) if (Number.isSafeInteger(id)) ids.add(id as number);
  }
  return ids;
}

export interface BoardEventsSummary {
  /** Upcoming board events. */
  upcoming: number;
  /** Of those, with betting open. */
  bettingOpen: number;
  /** Board events whose kickoff is more than `resultLagMs` ago and that have no result yet. */
  awaitingResult: Array<{
    eventId: string;
    gameId: number;
    competition: string;
    home: string;
    away: string;
    kickoff: Date;
  }>;
  awaitingResultTotal: number;
}

/** What the back office shows about board events: how many, and which wait for a person's result. */
export async function boardEventsSummary(
  exec: DbExecutor,
  options: { now: Date; resultLagMs: number; limit: number; feedProvider: string },
): Promise<BoardEventsSummary> {
  const provider = options.feedProvider;
  const nowIso = options.now.toISOString();
  const [counts] = await exec
    .select({
      upcoming:
        sql<number>`count(*) FILTER (WHERE ${events.startTime} > ${nowIso}::timestamptz)`.mapWith(
          Number,
        ),
      bettingOpen:
        sql<number>`count(*) FILTER (WHERE ${events.startTime} > ${nowIso}::timestamptz AND ${events.bettingOpen})`.mapWith(
          Number,
        ),
    })
    .from(events)
    .where(and(eq(events.feedProvider, provider), eq(events.status, 'scheduled')));
  const overdue = and(
    eq(events.feedProvider, provider),
    inArray(events.status, ['scheduled', 'live']),
    isNull(events.resultedAt),
    lt(events.startTime, new Date(options.now.getTime() - options.resultLagMs)),
  );
  const [total] = await exec
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(events)
    .where(overdue);
  const home = sql<string>`(SELECT t.name->>'en' FROM teams t WHERE t.id = ${events.homeTeamId})`;
  const away = sql<string>`(SELECT t.name->>'en' FROM teams t WHERE t.id = ${events.awayTeamId})`;
  const competition = sql<string>`(SELECT c.name->>'en' FROM competitions c WHERE c.id = ${events.competitionId})`;
  const awaitingResult = await exec
    .select({
      eventId: events.id,
      gameId: events.gameId,
      competition,
      home,
      away,
      kickoff: events.startTime,
    })
    .from(events)
    .where(overdue)
    .orderBy(asc(events.startTime))
    .limit(clampLimit(options.limit, 50, 200));
  return {
    upcoming: counts?.upcoming ?? 0,
    bettingOpen: counts?.bettingOpen ?? 0,
    awaitingResult,
    awaitingResultTotal: total?.n ?? 0,
  };
}

export interface BoardEventPendingResult {
  eventId: string;
  /** Its board: 'pissbett' (mr-p) or 'meribets' (mr-r). */
  feedProvider: string;
  /** The board's own ref of the match. */
  feedRef: string;
  home: string;
  away: string;
  kickoff: Date;
  /** Its competition's name (the board's league), for the side marks it carries ("League 2 Women"). */
  league: string | null;
  /** Its competition's country (the category's flag code), or null when not known. */
  country: string | null;
  /** Its Game ID (what staff and the owner's alerts name it by). */
  gameId: number;
}

/**
 * Board events that should have a result by now: kickoff between `now - maxAgeMs` and
 * `now - lagMs`, not resulted, soonest first: pissbett1's (mr-p) and meribets' (mr-r), matched to
 * API-Football by names and kickoff (Narobet's carry API-Football's ids and go apart).
 */
export async function boardEventsWithoutResult(
  exec: DbExecutor,
  options: {
    now: Date;
    lagMs: number;
    maxAgeMs: number;
    /** Owner, 14 Dec 2026: a match with something at stake (AT_STAKE) is looked for this far back. */
    atStakeMaxAgeMs?: number;
    limit: number;
  },
): Promise<BoardEventPendingResult[]> {
  const home = sql<string>`(SELECT t.name->>'en' FROM teams t WHERE t.id = ${events.homeTeamId})`;
  const away = sql<string>`(SELECT t.name->>'en' FROM teams t WHERE t.id = ${events.awayTeamId})`;
  const league = sql<
    string | null
  >`(SELECT c.name->>'en' FROM competitions c WHERE c.id = ${events.competitionId})`;
  const country = sql<string | null>`(SELECT g.country_code FROM competitions c
    JOIN categories g ON g.id = c.category_id WHERE c.id = ${events.competitionId})`;
  return exec
    .select({
      eventId: events.id,
      feedProvider: events.feedProvider,
      feedRef: events.feedRef,
      home,
      away,
      kickoff: events.startTime,
      league,
      country,
      gameId: events.gameId,
    })
    .from(events)
    .where(
      and(
        inArray(events.feedProvider, ['pissbett', 'meribets']),
        inArray(events.status, ['scheduled', 'live']),
        isNull(events.resultedAt),
        lt(events.startTime, new Date(options.now.getTime() - options.lagMs)),
        lookBack(options),
      ),
    )
    .orderBy(asc(events.startTime))
    .limit(clampLimit(options.limit, 200, 1000));
}

/** One of our own matches as a board lists it (a scrape_board_odds row linked to the event). */
export interface OurEventOnBoard {
  eventId: string;
  kickoff: Date;
  competitionId: string;
  /** Our competition's English name. */
  competition: string;
  homeTeamId: string;
  awayTeamId: string;
  board: BoardName;
  /** The board's own ref of the match (its source key without the board's prefix). */
  ref: string;
  homeRaw: string;
  awayRaw: string;
}

/**
 * Our own matches (feed provider `scraped`) that should have a result by now (kickoff between
 * `now - maxAgeMs` and `now - lagMs`, not resulted), each with every board row linked to it with
 * the same two teams in the same order (a board listing them the other way round is left out: its
 * score would be the wrong way round). Soonest first. Owner, 13 Dec 2026: board results settle our
 * own leagues' matches too (docs/scraper.md R17).
 */
export async function ourEventsOnBoards(
  exec: DbExecutor,
  options: {
    now: Date;
    lagMs: number;
    maxAgeMs: number;
    boards: readonly BoardName[];
    limit: number;
  },
): Promise<OurEventOnBoard[]> {
  if (options.boards.length === 0) return [];
  const rows = await exec
    .select({
      eventId: events.id,
      kickoff: events.startTime,
      competitionId: events.competitionId,
      competition: sql<string>`${competitions.name}->>'en'`,
      homeTeamId: events.homeTeamId,
      awayTeamId: events.awayTeamId,
      board: scrapeBoardOdds.board,
      sourceKey: scrapeBoardOdds.sourceKey,
      homeRaw: scrapeBoardOdds.homeRaw,
      awayRaw: scrapeBoardOdds.awayRaw,
    })
    .from(events)
    .innerJoin(scrapeBoardOdds, eq(scrapeBoardOdds.eventId, events.id))
    .innerJoin(competitions, eq(competitions.id, events.competitionId))
    .where(
      and(
        eq(events.feedProvider, SCRAPED_FEED_PROVIDER),
        inArray(events.status, ['scheduled', 'live']),
        isNull(events.resultedAt),
        lt(events.startTime, new Date(options.now.getTime() - options.lagMs)),
        gt(events.startTime, new Date(options.now.getTime() - options.maxAgeMs)),
        inArray(scrapeBoardOdds.board, [...options.boards]),
        eq(scrapeBoardOdds.homeTeamId, events.homeTeamId),
        eq(scrapeBoardOdds.awayTeamId, events.awayTeamId),
      ),
    )
    .orderBy(asc(events.startTime), asc(scrapeBoardOdds.sourceKey))
    .limit(clampLimit(options.limit, 500, 2000));
  return rows.flatMap((r) => {
    const prefix = `${r.board}:`;
    if (
      r.competitionId === null ||
      r.homeTeamId === null ||
      r.awayTeamId === null ||
      !r.sourceKey.startsWith(prefix)
    ) {
      return [];
    }
    return [
      {
        eventId: r.eventId,
        kickoff: r.kickoff,
        competitionId: r.competitionId,
        competition: r.competition,
        homeTeamId: r.homeTeamId,
        awayTeamId: r.awayTeamId,
        board: r.board as BoardName,
        ref: r.sourceKey.slice(prefix.length),
        homeRaw: r.homeRaw,
        awayRaw: r.awayRaw,
      },
    ];
  });
}

export interface StuckBoardEvent {
  eventId: string;
  feedProvider: string;
  kickoff: Date;
}

/** Nobody bet on the event: no bet leg (online or shop ticket) and no jackpot game. */
const NOBODY_BET = sql`NOT EXISTS (SELECT 1 FROM bet_legs l WHERE l.event_id = "events"."id")
  AND NOT EXISTS (SELECT 1 FROM jackpot_games j WHERE j.event_id = "events"."id")`;

/**
 * Something is at stake (owner, 14 Dec 2026): an open bet has a leg on the event, or a jackpot round
 * depends on it (`jackpotDependsOn`: still taking entries, or with an open entry; 15 Dec 2026).
 */
const AT_STAKE = sql`(EXISTS (SELECT 1 FROM bet_legs l JOIN bets b ON b.id = l.bet_id
    WHERE l.event_id = "events"."id" AND b.status IN ('open', 'pending_acceptance'))
  OR ${jackpotDependsOn(sql`"events"."id"`)})`;

/**
 * How far back a results pass looks: `maxAgeMs`, and `atStakeMaxAgeMs` for a match an open bet or a
 * jackpot game depends on (owner, 14 Dec 2026: such a match is settled from API-Football even days later).
 */
function lookBack(options: { now: Date; maxAgeMs: number; atStakeMaxAgeMs?: number }) {
  const since = (ms: number) => gt(events.startTime, new Date(options.now.getTime() - ms));
  return options.atStakeMaxAgeMs === undefined || options.atStakeMaxAgeMs <= options.maxAgeMs
    ? since(options.maxAgeMs)
    : or(since(options.maxAgeMs), and(since(options.atStakeMaxAgeMs), AT_STAKE));
}

export interface OverdueBoardEvent {
  eventId: string;
  feedProvider: string;
  feedRef: string;
  gameId: number;
  home: string;
  away: string;
  kickoff: Date;
}

/**
 * Board-only matches (mr-p's, mr-r's, mr-z's left) with an open bet or a jackpot game (AT_STAKE) and still no result
 * `olderThanMs` after kickoff (and at most `maxAgeMs`), oldest first (owner, 13 Dec 2026: "for more
 * than 1 hours unsettle results should be alerted through telegram bot").
 */
export async function overdueBoardEventsWithBets(
  exec: DbExecutor,
  options: { now: Date; olderThanMs: number; maxAgeMs: number; limit: number },
): Promise<OverdueBoardEvent[]> {
  const home = sql<string>`(SELECT t.name->>'en' FROM teams t WHERE t.id = ${events.homeTeamId})`;
  const away = sql<string>`(SELECT t.name->>'en' FROM teams t WHERE t.id = ${events.awayTeamId})`;
  return exec
    .select({
      eventId: events.id,
      feedProvider: events.feedProvider,
      feedRef: events.feedRef,
      gameId: events.gameId,
      home,
      away,
      kickoff: events.startTime,
    })
    .from(events)
    .where(
      and(
        inArray(events.feedProvider, ['pissbett', 'meribets', 'narobet']),
        inArray(events.status, ['scheduled', 'live']),
        isNull(events.resultedAt),
        lte(events.startTime, new Date(options.now.getTime() - options.olderThanMs)),
        gt(events.startTime, new Date(options.now.getTime() - options.maxAgeMs)),
        AT_STAKE,
      ),
    )
    .orderBy(asc(events.startTime))
    .limit(clampLimit(options.limit, 200, 1000));
}

/**
 * Board events (board-only matches) still without a result `olderThanMs`
 * after kickoff that nobody bet on, oldest first (owner's decision of 23 Nov 2026, O-F1 of
 * docs/plans/feed-gaps-2026-11-23.md: they are cancelled; a match with a bet stays with a person).
 */
export async function stuckBoardEventsWithoutBets(
  exec: DbExecutor,
  options: { now: Date; olderThanMs: number; limit: number },
): Promise<StuckBoardEvent[]> {
  return exec
    .select({ eventId: events.id, feedProvider: events.feedProvider, kickoff: events.startTime })
    .from(events)
    .where(
      and(
        inArray(events.feedProvider, [...BOARD_FEED_PROVIDERS]),
        inArray(events.status, ['scheduled', 'live', 'postponed']),
        isNull(events.resultedAt),
        lt(events.startTime, new Date(options.now.getTime() - options.olderThanMs)),
        NOBODY_BET,
      ),
    )
    .orderBy(asc(events.startTime))
    .limit(clampLimit(options.limit, 100, 1000));
}

/**
 * Cancels one stuck board event (resultEvent with `cancelled`: every market void), after checking
 * again under the event's lock that it is still a board event with no result, kicked off more
 * than `olderThanMs` ago, that nobody bet on. Null when it no longer qualifies (left as it is). No
 * money moves: there is no bet to settle.
 */
export async function cancelStuckBoardEvent(
  tx: DbTransaction,
  eventId: string,
  options: { now: Date; olderThanMs: number },
): Promise<ResultEventOutcome | null> {
  const [still] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.id, eventId),
        inArray(events.feedProvider, [...BOARD_FEED_PROVIDERS]),
        inArray(events.status, ['scheduled', 'live', 'postponed']),
        isNull(events.resultedAt),
        lt(events.startTime, new Date(options.now.getTime() - options.olderThanMs)),
        NOBODY_BET,
      ),
    )
    .for('update');
  if (still === undefined) return null;
  return resultEvent(tx, eventId, { status: 'cancelled' });
}

/** A board-only match whose result the results tasks did not apply this long after kickoff: a miss (R20). */
export const BOARD_RESULT_DUE_MS = 3 * 60 * 60_000;
/** How far back R20 weighs a board league's matches. */
export const BOARD_LEAGUE_RECORD_MS = 14 * 24 * 60 * 60_000;
/** A league is held back once at least this share of its matches in the record missed (R20). */
export const BOARD_LEAGUE_MISSED_SHARE = 0.1;

export interface BoardLeagueRecord {
  competitionId: string;
  /** Its board-only matches that kicked off within the record, at least BOARD_RESULT_DUE_MS ago. */
  matches: number;
  /** Those the results tasks gave no result (a person's, a cancellation, or none yet). */
  missed: number;
}

/** Whether a league's record holds it back (R20): a miss, on at least BOARD_LEAGUE_MISSED_SHARE. */
export const leagueMissesResults = (record: { matches: number; missed: number }): boolean =>
  record.missed >= 1 && record.missed >= record.matches * BOARD_LEAGUE_MISSED_SHARE;

/**
 * R20 (owner, 14 Dec 2026: "fix unsettled issues permanently"; "make nahubet adaptable: issues that
 * frequently occur, learn and handle them"): the board competitions whose board-only matches went
 * without the result the results tasks apply. A match kicked off between `recordMs` and `dueMs`
 * ago (any board, any state) is a miss unless a board results pass applied its score
 * (scrape_board_results.applied_at): no source had it, it waited for a person, or it was cancelled
 * with no result (O-F1). A result applied late is no miss once applied (a pass after a scraper
 * outage catches up). Only the leagues leagueMissesResults holds back are returned, with their
 * counts. Pure read.
 */
export async function boardLeaguesMissingResults(
  exec: DbExecutor,
  options: { now: Date; recordMs?: number; dueMs?: number },
): Promise<BoardLeagueRecord[]> {
  const now = options.now.getTime();
  const rows = await exec
    .select({
      competitionId: events.competitionId,
      matches: sql<number>`count(*)`.mapWith(Number),
      missed: sql<number>`count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM scrape_board_results r
        WHERE r.event_id = "events"."id" AND r.applied_at IS NOT NULL))`.mapWith(Number),
    })
    .from(events)
    .where(
      and(
        inArray(events.feedProvider, [...BOARD_FEED_PROVIDERS]),
        gt(events.startTime, new Date(now - (options.recordMs ?? BOARD_LEAGUE_RECORD_MS))),
        lte(events.startTime, new Date(now - (options.dueMs ?? BOARD_RESULT_DUE_MS))),
      ),
    )
    .groupBy(events.competitionId);
  return rows.filter(leagueMissesResults);
}

/**
 * G2 (4 Dec 2026): cancels one scraped event (feed_provider `scraped`) that no running source ever
 * listed (the caller's F5 `never_listed`: typically created by a source switched off since, or a twin
 * whose names now resolve elsewhere), kicking off in the next `leadMs`, that nobody bet on
 * (resultEvent `cancelled`: every market void, no money moves). The rest is checked again under
 * the event's lock. Null when it no longer qualifies (left as it is).
 */
export async function retireUnlistedScrapedEvent(
  tx: DbTransaction,
  eventId: string,
  options: { now: Date; leadMs: number },
): Promise<ResultEventOutcome | null> {
  const [still] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.id, eventId),
        eq(events.feedProvider, 'scraped'),
        eq(events.status, 'scheduled'),
        isNull(events.resultedAt),
        gt(events.startTime, options.now),
        lte(events.startTime, new Date(options.now.getTime() + options.leadMs)),
        NOBODY_BET,
      ),
    )
    .for('update');
  if (still === undefined) return null;
  return resultEvent(tx, eventId, { status: 'cancelled' });
}

export interface NarobetEventPendingResult {
  eventId: string;
  /** Narobet's id of the match (the event's feed_ref). */
  feedRef: string;
  kickoff: Date;
  /** API-Football's fixture id from the match's board row; null: unknown (a person decides). */
  fixtureId: number | null;
}

/**
 * Narobet-only events that should have a result by now (docs/plans/narobet-events.md): kickoff
 * between `now - maxAgeMs` and `now - lagMs`, not resulted, soonest first, each with its fixture id.
 */
export async function narobetEventsWithoutResult(
  exec: DbExecutor,
  options: {
    now: Date;
    lagMs: number;
    maxAgeMs: number;
    /** Owner, 14 Dec 2026: a match with something at stake (AT_STAKE) is looked for this far back. */
    atStakeMaxAgeMs?: number;
    limit: number;
  },
): Promise<NarobetEventPendingResult[]> {
  // Qualified by hand: inside a subquery drizzle prints bare column names.
  const fixtureId = sql<number | null>`(SELECT o.fixture_id FROM scrape_board_odds o
      WHERE o.source_key = 'narobet:' || "events"."feed_ref")`;
  return exec
    .select({ eventId: events.id, feedRef: events.feedRef, kickoff: events.startTime, fixtureId })
    .from(events)
    .where(
      and(
        eq(events.feedProvider, 'narobet'),
        inArray(events.status, ['scheduled', 'live']),
        isNull(events.resultedAt),
        lt(events.startTime, new Date(options.now.getTime() - options.lagMs)),
        lookBack(options),
      ),
    )
    .orderBy(asc(events.startTime))
    .limit(clampLimit(options.limit, 200, 1000));
}

export interface BoardResultSighting {
  eventId: string;
  fixtureId: number;
  status: string;
  home: number;
  away: number;
  htHome: number | null;
  htAway: number | null;
  seenAt: Date;
}

/**
 * Records a reported final score; returns since when it has stood unchanged (the same fixture,
 * score and half-time score; a change restarts the clock).
 */
export async function recordBoardResultSighting(
  tx: DbTransaction,
  s: BoardResultSighting,
): Promise<{ firstSeenAt: Date; appliedAt: Date | null }> {
  const [row] = await tx
    .insert(scrapeBoardResults)
    .values({
      eventId: s.eventId,
      fixtureId: s.fixtureId,
      status: s.status,
      home: s.home,
      away: s.away,
      htHome: s.htHome,
      htAway: s.htAway,
      firstSeenAt: s.seenAt,
      lastSeenAt: s.seenAt,
    })
    .onConflictDoUpdate({
      target: scrapeBoardResults.eventId,
      set: {
        firstSeenAt: sql`CASE WHEN ${scrapeBoardResults.fixtureId} = excluded.fixture_id
            AND ${scrapeBoardResults.home} = excluded.home AND ${scrapeBoardResults.away} = excluded.away
            AND ${scrapeBoardResults.htHome} IS NOT DISTINCT FROM excluded.ht_home
            AND ${scrapeBoardResults.htAway} IS NOT DISTINCT FROM excluded.ht_away
          THEN ${scrapeBoardResults.firstSeenAt} ELSE excluded.first_seen_at END`,
        fixtureId: sql`excluded.fixture_id`,
        status: sql`excluded.status`,
        home: sql`excluded.home`,
        away: sql`excluded.away`,
        htHome: sql`excluded.ht_home`,
        htAway: sql`excluded.ht_away`,
        lastSeenAt: sql`excluded.last_seen_at`,
      },
    })
    .returning({
      firstSeenAt: scrapeBoardResults.firstSeenAt,
      appliedAt: scrapeBoardResults.appliedAt,
    });
  return row!;
}

/** Marks the reported score of an event as applied. */
export async function markBoardResultApplied(
  tx: DbTransaction,
  eventId: string,
  at: Date,
): Promise<void> {
  await tx
    .update(scrapeBoardResults)
    .set({ appliedAt: at })
    .where(eq(scrapeBoardResults.eventId, eventId));
}

/**
 * R27 (19 Dec 2026): a board's own event (pissbett1's, meribets') takes API-Football's kickoff of the
 * match when its result is applied on it (the board's kickoff was wrong). Only a scheduled event
 * without a result; returns the start it had, or null when nothing was moved.
 */
export async function moveBoardEventStart(
  tx: DbTransaction,
  eventId: string,
  startTime: Date,
): Promise<Date | null> {
  const [row] = await tx
    .select({ startTime: events.startTime })
    .from(events)
    .where(
      and(
        eq(events.id, eventId),
        inArray(events.feedProvider, ['pissbett', 'meribets']),
        eq(events.status, 'scheduled'),
        isNull(events.resultedAt),
      ),
    )
    .for('update');
  if (row === undefined || row.startTime.getTime() === startTime.getTime()) return null;
  await tx
    .update(events)
    .set({ startTime, updatedAt: sql`now()` })
    .where(eq(events.id, eventId));
  return row.startTime;
}
