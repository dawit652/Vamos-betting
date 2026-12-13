import {
  ensurePushedSource,
  finishRun,
  getSource,
  listBoardEventsBetween,
  loadBoardCatalog,
  startRun,
  upsertObservation,
  type UpsertObservationInput,
} from '@vamos/db';
import { events } from '@vamos/db/schema';
import {
  MARKET_ODDS_LINK_WINDOW_MS,
  MERIBETS_BOARD,
  PISSBETT_BOARD,
  sameMatchLikely,
} from '@vamos/scraper';
import { inArray } from 'drizzle-orm';
import type { ScraperContext } from '../context';
import { isFriendlyLeague, type BoardEntry } from '../pipeline/board-events';

/**
 * The boards as fixture sources of our own leagues (owner, 13 Dec 2026: "board matches in our leagues
 * are listed", as API-Football's subscription ends; job 2 of docs/plans/handover-2026-12-13-mr-r.md;
 * docs/scraper.md F8).
 *
 * Until now a board match in a league we list became nothing unless one of our sources had the match
 * (the board then prices our event): with API-Football gone, our own fixture list stops growing, and
 * the boards' matches in our leagues - cup ties, the next rounds - were listed by nobody. Now every
 * board match in one of our leagues is written as a fixture observation of that board's source
 * (`board-mrp-fixtures`, upstream pissbett; `board-mrr-fixtures`, upstream meribets; adapter `board`,
 * never fetched by the scheduler), with OUR competition and teams:
 *
 * - a match linked to one of our events: the event's competition and teams - its statement confirms
 *   (or questions) our kickoff like any source's (F3 attaches it to the event, K2 counts it);
 * - a match we do not have, whose two names resolve to two of our teams (rule N2, as now): the
 *   competition its league name resolves to, else the one competition of the league's matches linked
 *   to our events in the same read (the board's "England - EFL Cup" is our EFL Cup when its matches
 *   that we list are ours there). Then fixture promotion decides as for any source (F2: the
 *   competition's policy enabled, the kickoff within the horizon; F7: betting closed; F7b opens it
 *   once the kickoff is confirmed and O1h's board prices back it).
 *
 * Never: a friendly, a match listed twice in one read, a league whose matches point at two of our
 * competitions, a match whose prices are not fresh (a frozen board states nothing), a name that does
 * not resolve (no team is created and no item opened), a match a board already lists as its own
 * event (by its ref, its teams or its names: one match, one event - that board keeps pricing it,
 * board-events.ts). The sources list upcoming matches only, so
 * they are `mode: events` (known once they watched a match end, as The Odds API's /events list).
 * A board's fixtures are written at most every BOARD_FIXTURES_EVERY_MS, each write a run of its
 * source; its source switched off (Back office → Feed) writes nothing.
 */

export const BOARD_FIXTURE_SOURCES = {
  pissbett: {
    id: 'board-mrp-fixtures',
    name: 'mr-p: matches of our leagues (pissbett1, through mr-p)',
    upstream: 'pissbett',
    feedProvider: PISSBETT_BOARD,
  },
  meribets: {
    id: 'board-mrr-fixtures',
    name: 'mr-r: matches of our leagues (meribets, through mr-r)',
    upstream: 'meribets',
    feedProvider: MERIBETS_BOARD,
  },
} as const;

export type FixtureBoard = keyof typeof BOARD_FIXTURE_SOURCES;

/** A board's fixtures are written at most this often (each write is a run of its source). */
export const BOARD_FIXTURES_EVERY_MS = 10 * 60_000;

const MAKER = { system: 'board-fixtures' };

/** Our competition and teams of one board match. */
export interface OurBoardFixture {
  entry: BoardEntry;
  competitionId: string;
  homeTeamId: string;
  awayTeamId: string;
  /** Linked to one of our events (its statement), or a match we do not have (it may create one). */
  linked: boolean;
}

/** Our event's competition and teams, by event id. */
export type OurEvents = ReadonlyMap<
  string,
  { competitionId: string; homeTeamId: string | null; awayTeamId: string | null }
>;

/**
 * The board matches of one read that belong to our leagues, with our competition and teams (see the
 * module notes). Pure: no I/O. `fresh(entry)` says whether the board's prices of the match are fresh;
 * `boardCompetitionIds` are the competitions the boards made for their own matches (never ours);
 * `boardListed(entry, home, away)` says whether a board already lists the match as its own event
 * (then it never becomes ours as well: one match, one event).
 */
export function ourBoardFixtures(
  entries: readonly BoardEntry[],
  ours: OurEvents,
  boardCompetitionIds: ReadonlySet<string>,
  fresh: (entry: BoardEntry) => boolean,
  now: Date,
  boardListed: (entry: BoardEntry, homeTeamId: string, awayTeamId: string) => boolean = () => false,
): OurBoardFixture[] {
  const times = new Map<string, number>();
  for (const e of entries) times.set(e.match.id, (times.get(e.match.id) ?? 0) + 1);
  // The competitions of each board league's matches linked to our events.
  const linkedLeague = new Map<string, Set<string>>();
  for (const e of entries) {
    const event = e.eventId === null ? undefined : ours.get(e.eventId);
    if (event === undefined) continue;
    let set = linkedLeague.get(e.match.leagueKey);
    if (set === undefined) linkedLeague.set(e.match.leagueKey, (set = new Set()));
    set.add(event.competitionId);
  }
  const out: OurBoardFixture[] = [];
  for (const entry of entries) {
    const m = entry.match;
    if (
      (times.get(m.id) ?? 0) > 1 ||
      m.expired ||
      m.kickoff.getTime() <= now.getTime() ||
      isFriendlyLeague(m.leagueName) ||
      !fresh(entry)
    ) {
      continue;
    }
    if (entry.eventId !== null) {
      const event = ours.get(entry.eventId);
      if (event === undefined || event.homeTeamId === null || event.awayTeamId === null) continue;
      out.push({
        entry,
        competitionId: event.competitionId,
        homeTeamId: event.homeTeamId,
        awayTeamId: event.awayTeamId,
        linked: true,
      });
      continue;
    }
    const { homeTeamId, awayTeamId } = entry;
    if (homeTeamId === null || awayTeamId === null || homeTeamId === awayTeamId) continue;
    const named =
      entry.competitionId !== null && !boardCompetitionIds.has(entry.competitionId)
        ? entry.competitionId
        : null;
    const siblings = linkedLeague.get(m.leagueKey);
    if (siblings !== undefined && siblings.size > 1) continue; // two of our competitions: not guessed
    const bySiblings = siblings === undefined ? null : [...siblings][0]!;
    if (named !== null && bySiblings !== null && named !== bySiblings) continue;
    const competitionId = named ?? bySiblings;
    if (competitionId === null || boardListed(entry, homeTeamId, awayTeamId)) continue;
    out.push({ entry, competitionId, homeTeamId, awayTeamId, linked: false });
  }
  return out;
}

export interface BoardFixturesSummary {
  /** Matches of our leagues written: linked to our events, and not (they may create one). */
  linked: number;
  unlinked: number;
  /** Of them, new or changed. */
  changed: number;
}

const lastWrites = new WeakMap<object, Map<FixtureBoard, number>>();

/**
 * Writes the board's matches of our leagues as fixture observations of its source (see the module
 * notes), at most every BOARD_FIXTURES_EVERY_MS. Null when it was not its time, the source is
 * switched off, or there was nothing to write.
 */
export async function recordBoardFixtures(
  ctx: ScraperContext,
  board: FixtureBoard,
  entries: readonly BoardEntry[],
  now: Date,
  maxAgeMs: (kickoff: Date, now: Date) => number,
): Promise<BoardFixturesSummary | null> {
  let last = lastWrites.get(ctx);
  if (last === undefined) lastWrites.set(ctx, (last = new Map<FixtureBoard, number>()));
  if (now.getTime() - (last.get(board) ?? -Infinity) < BOARD_FIXTURES_EVERY_MS) return null;
  if (entries.length === 0) return null;
  const { id, name, upstream, feedProvider } = BOARD_FIXTURE_SOURCES[board];
  const source =
    (await getSource(ctx.db, id)) ??
    (await ctx.db.transaction((tx) =>
      ensurePushedSource(
        tx,
        { id, name, adapter: 'board', upstream, config: { mode: 'events' } },
        MAKER,
      ),
    ));
  last.set(board, now.getTime());
  if (!source.enabled || source.adapter !== 'board') return null;

  const eventIds = [...new Set(entries.flatMap((e) => (e.eventId === null ? [] : [e.eventId])))];
  const ours = new Map<
    string,
    { competitionId: string; homeTeamId: string | null; awayTeamId: string | null }
  >();
  for (let i = 0; i < eventIds.length; i += 500) {
    const rows = await ctx.db
      .select({
        id: events.id,
        competitionId: events.competitionId,
        homeTeamId: events.homeTeamId,
        awayTeamId: events.awayTeamId,
      })
      .from(events)
      .where(inArray(events.id, eventIds.slice(i, i + 500)));
    for (const { id: eventId, ...row } of rows) ours.set(eventId, row);
  }
  const catalog = await loadBoardCatalog(ctx.db, board);
  // Every board's own events around these kickoffs: a match one of them lists stays theirs.
  let latest = now.getTime();
  for (const e of entries) latest = Math.max(latest, e.match.kickoff.getTime());
  const near = await listBoardEventsBetween(ctx.db, {
    from: new Date(now.getTime() - MARKET_ODDS_LINK_WINDOW_MS),
    to: new Date(latest + MARKET_ODDS_LINK_WINDOW_MS),
  });
  const fixtures = ourBoardFixtures(
    entries,
    ours,
    catalog.anyBoardCompetitionIds,
    (e) =>
      e.match.pricesAt !== null &&
      now.getTime() - e.match.pricesAt.getTime() <= maxAgeMs(e.match.kickoff, now),
    now,
    (entry, homeTeamId, awayTeamId) => {
      const m = entry.match;
      return near.some(
        (e) =>
          (e.feedProvider === feedProvider && e.feedRef === m.id) ||
          (e.homeTeamId === homeTeamId &&
            e.awayTeamId === awayTeamId &&
            Math.abs(e.startTime.getTime() - m.kickoff.getTime()) <= MARKET_ODDS_LINK_WINDOW_MS) ||
          sameMatchLikely(
            { home: m.home, away: m.away, kickoff: m.kickoff },
            { home: e.home, away: e.away, kickoff: e.startTime },
          ),
      );
    },
  );
  if (fixtures.length === 0) return null;

  const drafts: Omit<UpsertObservationInput, 'runId'>[] = fixtures.map((f) => {
    const m = f.entry.match;
    return {
      sourceId: id,
      kind: 'fixture',
      sourceKey: `${board}:${m.id}`,
      sport: 'football',
      competitionRaw: m.leagueGroup === null ? m.leagueName : `${m.leagueGroup} - ${m.leagueName}`,
      homeRaw: m.home,
      awayRaw: m.away,
      kickoff: m.kickoff,
      status: 'scheduled',
      round: null,
      observedAt: now,
      rawId: null,
      competitionId: f.competitionId,
      homeTeamId: f.homeTeamId,
      awayTeamId: f.awayTeamId,
    };
  });
  // A stable order: two writers never lock the same rows in another order.
  drafts.sort((a, b) => a.sourceKey.localeCompare(b.sourceKey));
  const run = await startRun(ctx.db, { sourceId: id, trigger: 'schedule', startedAt: now });
  try {
    let changed = 0;
    await ctx.db.transaction(async (tx) => {
      for (const draft of drafts) {
        const stored = await upsertObservation(tx, { ...draft, runId: run.id });
        if (stored.changed) changed += 1;
      }
    });
    await finishRun(ctx.db, run.id, {
      status: 'ok',
      requests: 0,
      recordsSeen: entries.length,
      recordsAccepted: drafts.length,
      fixtures: drafts.length,
      results: 0,
      finishedAt: ctx.clock(),
    });
    const linked = fixtures.filter((f) => f.linked).length;
    return { linked, unlinked: fixtures.length - linked, changed };
  } catch (error) {
    await finishRun(ctx.db, run.id, {
      status: 'failed',
      error: error instanceof Error ? error.message.slice(0, 500) : 'failed',
      finishedAt: ctx.clock(),
    });
    throw error;
  }
}
