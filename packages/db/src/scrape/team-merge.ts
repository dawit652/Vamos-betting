import type { ScrapeReviewKind } from '@vamos/core';
import { and, asc, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import type { LiveMessage } from '../catalog/live';
import { resultEvent } from '../catalog/results';
import { DomainError, domainConflict, domainNotFound, domainUnprocessable } from '../errors';
import type { DbExecutor, DbTransaction } from '../ledger/types';
import { events, teamLogos, teams, type LocalizedName } from '../schema/catalog';
import { scrapeBoardTeams, scrapeReviewItems, teamAliases } from '../schema/scrape';
import { addTeamAlias, localizedNames } from './aliases';
import { BOARD_FEED_PROVIDERS } from './board-events';
import { auditScrape, type ScrapeActor } from './common';
import { closeReviewItemsBySubject } from './review';

/**
 * Fix E (P3, docs/scraper.md "Duplicate teams"): two events of one competition with the same home
 * and away team whose kickoffs are at most this far apart are one match (a twin pair).
 */
export const TWIN_WINDOW_MS = 48 * 3_600_000;

/** The feed provider of the scraper's own events (fixture keys `fx|…`). */
const SCRAPED = 'scraped';
/** Event states a twin copy may be cancelled from (never a live or resulted match). */
const CANCELLABLE: ReadonlySet<string> = new Set(['scheduled', 'postponed']);
const OPEN_STATES = ['scheduled', 'postponed', 'live'] as const;
/** The tag ensureBoardTeam adds to a board team's short name when the plain name was taken. */
const BOARD_SHORT_TAG = / \([0-9a-f]{4}\)$/;

export interface MergeTeamsInput {
  /** The team that stays: a catalogue team, or a board team when the duplicate is one too. */
  keepTeamId: string;
  /** The duplicate: its matches, names and data move to the kept team. */
  dropTeamId: string;
  /** The scraper's normalizeName: the dropped team's names become aliases in this form. */
  normalize: (name: string) => string;
  now: Date;
}

export interface MergedTwin {
  /** The copy nobody bet on, cancelled (every market void, no money moves). */
  cancelledEventId: string;
  cancelledGameId: number;
  /** The event of the same match that stays. */
  keptEventId: string;
  keptGameId: number;
}

export interface MergeTeamsOutcome {
  keep: { id: string; name: LocalizedName; shortName: string };
  drop: { id: string; name: LocalizedName; shortName: string; board: boolean };
  /** Our events moved to the kept team. */
  eventsMoved: number;
  /** A board team's own (board) events, left on it: board events never use our teams. */
  boardEventsLeft: number;
  twins: MergedTwin[];
  observationsMoved: number;
  marketOddsMoved: number;
  aliasesMoved: number;
  /** The dropped team's names, now aliases of the kept team for every source. */
  aliasesAdded: string[];
  /** Names that already map to a third team (left as they are; a person checks them). */
  aliasesSkipped: string[];
  ratingsCopied: boolean;
  logoMoved: boolean;
  /** A catalogue duplicate is deleted; a board team stays for its board events. */
  dropDeleted: boolean;
  /** Deltas of the cancelled copies; publish after COMMIT. */
  messages: LiveMessage[];
}

interface EventRow {
  id: string;
  gameId: number;
  feedProvider: string;
  feedRef: string;
  competitionId: string;
  homeTeamId: string;
  awayTeamId: string;
  startTime: Date;
  status: string;
  resultedAt: Date | null;
  createdAt: Date;
}

const eventColumns = {
  id: events.id,
  gameId: events.gameId,
  feedProvider: events.feedProvider,
  feedRef: events.feedRef,
  competitionId: events.competitionId,
  homeTeamId: events.homeTeamId,
  awayTeamId: events.awayTeamId,
  startTime: events.startTime,
  status: events.status,
  resultedAt: events.resultedAt,
  createdAt: events.createdAt,
};

const isOpen = (e: EventRow): boolean =>
  e.resultedAt === null && (OPEN_STATES as readonly string[]).includes(e.status);

/** The fixture key with one team id replaced, or null when the ref is no fixture key. */
function rekeyed(feedRef: string, dropId: string, keepId: string): string | null {
  const parts = feedRef.split('|');
  if (parts.length !== 5 || parts[0] !== 'fx') return null;
  if (parts[2] === dropId) parts[2] = keepId;
  if (parts[3] === dropId) parts[3] = keepId;
  return parts.join('|');
}

/** A feed ref that no source key can produce: frees the original for the event that stays. */
const retiredRef = (e: EventRow): string => `${e.feedRef}|merged:${e.id.slice(0, 8)}`;

/**
 * The review subjects the scraper builds from an event's fixture key: the key itself (results,
 * fixtures, kickoff changes, odds approval), `|reprice` (REPRICE_SUBJECT_SUFFIX) and `|earlier`
 * (EARLIER_SUBJECT_SUFFIX).
 */
const KEY_SUBJECT_SUFFIXES = ['', '|reprice', '|earlier'] as const;

/** The subject of an event's odds_out_of_line alarm (outOfLineSubject of the scraper, rule O7). */
const outOfLineSubject = (eventId: string): string => `odds_out_of_line|${eventId}`;

/**
 * An event's fixture key changed: its open review items follow it, so the scraper keeps finding
 * (and closing) them. An item of the same kind already open under the new key stays the one; the
 * old one closes.
 */
async function rekeyReviewItems(
  tx: DbTransaction,
  from: string,
  to: string,
  now: Date,
): Promise<void> {
  if (from === to) return;
  for (const suffix of KEY_SUBJECT_SUFFIXES) {
    const open = await tx
      .select({ id: scrapeReviewItems.id, kind: scrapeReviewItems.kind })
      .from(scrapeReviewItems)
      .where(
        and(eq(scrapeReviewItems.status, 'open'), eq(scrapeReviewItems.subjectKey, from + suffix)),
      );
    if (open.length === 0) continue;
    const taken = new Set(
      (
        await tx
          .select({ kind: scrapeReviewItems.kind })
          .from(scrapeReviewItems)
          .where(
            and(
              eq(scrapeReviewItems.status, 'open'),
              eq(scrapeReviewItems.subjectKey, to + suffix),
            ),
          )
      ).map((r) => r.kind),
    );
    const clash = open.filter((o) => taken.has(o.kind)).map((o) => o.kind as ScrapeReviewKind);
    if (clash.length > 0) {
      await closeReviewItemsBySubject(tx, from + suffix, {
        kinds: clash,
        resolution: 'merged: the same item is open under the merged team',
        now,
      });
    }
    const moving = open.filter((o) => !taken.has(o.kind)).map((o) => o.id);
    if (moving.length > 0) {
      await tx
        .update(scrapeReviewItems)
        .set({ subjectKey: to + suffix, updatedAt: now })
        .where(inArray(scrapeReviewItems.id, moving));
    }
  }
}

async function hasBets(tx: DbTransaction, eventId: string): Promise<boolean> {
  const rows = await tx.execute<{ bets: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM bet_legs l WHERE l.event_id = ${eventId})
        OR EXISTS (SELECT 1 FROM jackpot_games j WHERE j.event_id = ${eventId}) AS "bets"`);
  return rows.rows[0]?.bets === true;
}

/** When any source last listed this match under the event's current teams (null: never). */
async function lastListed(tx: DbTransaction, e: EventRow): Promise<number | null> {
  const rows = await tx.execute<{ at: Date | string | null }>(sql`
    SELECT max(o.last_seen_at) AS "at" FROM scrape_observations o
    WHERE o.kind = 'fixture' AND o.competition_id = ${e.competitionId}
      AND o.home_team_id = ${e.homeTeamId} AND o.away_team_id = ${e.awayTeamId}
      AND abs(extract(epoch FROM (o.kickoff - ${e.startTime.toISOString()}::timestamptz))) * 1000
          <= ${TWIN_WINDOW_MS}`);
  const at = rows.rows[0]?.at ?? null;
  return at === null ? null : new Date(at).getTime();
}

/**
 * Which of a twin pair is the copy to cancel: the one nobody bet on (both with bets: a person
 * decides, 409), else the one no source listed last, else the newer one.
 */
async function pickCopy(
  tx: DbTransaction,
  a: EventRow,
  b: EventRow,
): Promise<{ copy: EventRow; kept: EventRow }> {
  const [betsA, betsB] = [await hasBets(tx, a.id), await hasBets(tx, b.id)];
  if (betsA && betsB) {
    throw domainConflict(
      'merge_twin_has_bets',
      'Both events of this match have bets: settle or void one of them first, then merge',
      { gameIds: [a.gameId, b.gameId], eventIds: [a.id, b.id] },
    );
  }
  if (betsA) return { copy: b, kept: a };
  if (betsB) return { copy: a, kept: b };
  const [seenA, seenB] = [await lastListed(tx, a), await lastListed(tx, b)];
  if ((seenA ?? -1) !== (seenB ?? -1)) {
    return (seenA ?? -1) > (seenB ?? -1) ? { copy: b, kept: a } : { copy: a, kept: b };
  }
  const aNewer =
    a.createdAt.getTime() !== b.createdAt.getTime()
      ? a.createdAt.getTime() > b.createdAt.getTime()
      : a.gameId > b.gameId;
  return aNewer ? { copy: a, kept: b } : { copy: b, kept: a };
}

/**
 * Merges a duplicate team into the team that stays (Fix E, P3; docs/scraper.md "Duplicate teams"),
 * in the caller's transaction, audited (`scrape.team.merged`).
 *
 * Our events, the sources' observations and market odds, and the aliases move to the kept team;
 * the dropped team's names become aliases of it for every source (so every source finds the kept
 * team from now on); its ratings and logo are taken when the kept team has none. A catalogue
 * duplicate is then deleted. A board team (scrape_board_teams) keeps its own board events and
 * stays: board events never use a team of our catalogue, and its names now resolve to ours.
 *
 * A twin pair (the same competition and teams, kickoffs within TWIN_WINDOW_MS, both without a
 * result) becomes one event: the copy nobody bet on is cancelled (resultEvent `cancelled`, every
 * market void, no money moves) and its review items are closed. Refused (nothing changes): the
 * same team twice, another sport, a board team to keep over a catalogue team, two teams that met, a twin pair
 * with bets on both, or a copy that is live.
 */
export async function mergeTeams(
  tx: DbTransaction,
  input: MergeTeamsInput,
  actor: ScrapeActor,
): Promise<MergeTeamsOutcome> {
  const { keepTeamId: keepId, dropTeamId: dropId } = input;
  if (keepId === dropId) {
    throw domainUnprocessable('merge_same_team', 'Choose two different teams');
  }
  const locked = await tx
    .select({
      id: teams.id,
      sportId: teams.sportId,
      name: teams.name,
      shortName: teams.shortName,
      ratings: teams.ratings,
      logoAt: teams.logoAt,
    })
    .from(teams)
    .where(inArray(teams.id, [keepId, dropId]))
    .orderBy(asc(teams.id))
    .for('update');
  const keep = locked.find((t) => t.id === keepId);
  const drop = locked.find((t) => t.id === dropId);
  if (keep === undefined || drop === undefined) throw domainNotFound('team');
  if (keep.sportId !== drop.sportId) {
    throw domainUnprocessable('merge_other_sport', 'The two teams belong to different sports');
  }
  const boardRows = await tx
    .select({ teamId: scrapeBoardTeams.teamId })
    .from(scrapeBoardTeams)
    .where(inArray(scrapeBoardTeams.teamId, [keepId, dropId]));
  const dropIsBoard = boardRows.some((r) => r.teamId === dropId);
  // Over a catalogue team the catalogue team stays; one board team may stay over another (both
  // keep their own board matches: a board finds its team by its own spelling first).
  if (boardRows.some((r) => r.teamId === keepId) && !dropIsBoard) {
    throw domainConflict(
      'merge_keep_board',
      'Keep the team of our catalogue: a board team is kept only over another board team',
      { keepTeamId: keepId },
    );
  }
  const involvesDrop = or(eq(events.homeTeamId, dropId), eq(events.awayTeamId, dropId));

  // Our events of the dropped team (a board team's own board events stay on it).
  const moving: EventRow[] = await tx
    .select(eventColumns)
    .from(events)
    .where(
      dropIsBoard
        ? and(involvesDrop, notInArray(events.feedProvider, [...BOARD_FEED_PROVIDERS]))
        : involvesDrop,
    )
    .orderBy(asc(events.id))
    .for('update');
  const met = moving.find(
    (e) =>
      (e.homeTeamId === dropId && e.awayTeamId === keepId) ||
      (e.homeTeamId === keepId && e.awayTeamId === dropId),
  );
  if (met !== undefined) {
    throw domainConflict(
      'merge_teams_met',
      'These two teams played each other: they are different clubs',
      { gameId: met.gameId, eventId: met.id },
    );
  }
  const boardEventsLeft = dropIsBoard
    ? ((
        await tx.execute<{ n: number }>(sql`
          SELECT count(*)::int AS "n" FROM events
          WHERE (home_team_id = ${dropId} OR away_team_id = ${dropId})
            AND feed_provider IN (${sql.join(
              BOARD_FEED_PROVIDERS.map((p) => sql`${p}`),
              sql`, `,
            )})`)
      ).rows[0]?.n ?? 0)
    : 0;

  const movingIds = new Set(moving.map((e) => e.id));
  const twins: MergedTwin[] = [];
  const messages: LiveMessage[] = [];
  const cancelled = new Set<string>();

  for (const e of moving) {
    const homeTeamId = e.homeTeamId === dropId ? keepId : e.homeTeamId;
    const awayTeamId = e.awayTeamId === dropId ? keepId : e.awayTeamId;
    let feedRef =
      e.feedProvider === SCRAPED ? (rekeyed(e.feedRef, dropId, keepId) ?? e.feedRef) : e.feedRef;

    // The same match under the kept team (window, or the very fixture key).
    const others: EventRow[] = await tx
      .select(eventColumns)
      .from(events)
      .where(
        and(
          sql`${events.id} <> ${e.id}`,
          notInArray(events.feedProvider, [...BOARD_FEED_PROVIDERS]),
          or(
            and(eq(events.feedProvider, e.feedProvider), eq(events.feedRef, feedRef)),
            and(
              eq(events.competitionId, e.competitionId),
              eq(events.homeTeamId, homeTeamId),
              eq(events.awayTeamId, awayTeamId),
              isNull(events.resultedAt),
              inArray(events.status, [...OPEN_STATES]),
              sql`abs(extract(epoch FROM (${events.startTime} - ${e.startTime.toISOString()}::timestamptz))) * 1000 <= ${TWIN_WINDOW_MS}`,
            ),
          ),
        ),
      )
      .orderBy(asc(events.id))
      .for('update');

    for (const other of others) {
      if (movingIds.has(other.id) || cancelled.has(other.id) || cancelled.has(e.id)) continue;
      if (isOpen(e) && isOpen(other)) {
        const { copy, kept } = await pickCopy(tx, e, other);
        if (!CANCELLABLE.has(copy.status)) {
          throw domainConflict(
            'merge_twin_live',
            'The copy of this match is live: merge after it ends',
            { gameId: copy.gameId, eventId: copy.id },
          );
        }
        // Free the fixture key first, then cancel: no bet, so no money moves.
        await tx
          .update(events)
          .set({ feedRef: retiredRef(copy) })
          .where(eq(events.id, copy.id));
        const outcome = await resultEvent(tx, copy.id, { status: 'cancelled' });
        messages.push(...outcome.messages);
        const resolution = `merged: the same match as game ${kept.gameId} (duplicate teams merged)`;
        for (const subject of [
          ...KEY_SUBJECT_SUFFIXES.map((suffix) => copy.feedRef + suffix),
          outOfLineSubject(copy.id),
        ]) {
          await closeReviewItemsBySubject(tx, subject, { resolution, now: input.now });
        }
        cancelled.add(copy.id);
        twins.push({
          cancelledEventId: copy.id,
          cancelledGameId: copy.gameId,
          keptEventId: kept.id,
          keptGameId: kept.gameId,
        });
        if (copy.id === e.id) feedRef = retiredRef(e);
      } else if (other.feedRef === feedRef && other.feedProvider === e.feedProvider) {
        // A resulted event already holds the key: the one without a future gives way.
        if (isOpen(e)) {
          await tx
            .update(events)
            .set({ feedRef: retiredRef(other) })
            .where(eq(events.id, other.id));
          await rekeyReviewItems(tx, other.feedRef, retiredRef(other), input.now);
        } else {
          feedRef = retiredRef(e);
        }
      }
    }
    await tx.update(events).set({ homeTeamId, awayTeamId, feedRef }).where(eq(events.id, e.id));
    if (!cancelled.has(e.id)) await rekeyReviewItems(tx, e.feedRef, feedRef, input.now);
  }

  // What the sources stored under the dropped team (board listings of a board team stay).
  const moveTeam = async (
    table: 'scrape_observations' | 'scrape_market_odds' | 'scrape_board_odds',
  ): Promise<number> => {
    const moved = await tx.execute<{ one: number }>(sql`
      UPDATE ${sql.identifier(table)}
      SET home_team_id = CASE WHEN home_team_id = ${dropId} THEN ${keepId}::uuid ELSE home_team_id END,
          away_team_id = CASE WHEN away_team_id = ${dropId} THEN ${keepId}::uuid ELSE away_team_id END
      WHERE home_team_id = ${dropId} OR away_team_id = ${dropId}
      RETURNING 1 AS "one"`);
    return moved.rows.length;
  };
  const observationsMoved = await moveTeam('scrape_observations');
  const marketOddsMoved = await moveTeam('scrape_market_odds');
  if (!dropIsBoard) await moveTeam('scrape_board_odds');

  const aliasesMoved = (
    await tx
      .update(teamAliases)
      .set({ teamId: keepId })
      .where(eq(teamAliases.teamId, dropId))
      .returning({ id: teamAliases.id })
  ).length;

  // Every name of the dropped team finds the kept team from now on, for every source.
  const keepNames = new Set(
    [keep.shortName, ...localizedNames(keep.name)].map((n) => input.normalize(n)),
  );
  const dropNames = [
    ...localizedNames(drop.name),
    ...(BOARD_SHORT_TAG.test(drop.shortName) ? [] : [drop.shortName]),
  ];
  const aliasesAdded: string[] = [];
  const aliasesSkipped: string[] = [];
  for (const norm of new Set(dropNames.map((n) => input.normalize(n)))) {
    if (norm === '' || keepNames.has(norm)) continue;
    try {
      const { created } = await addTeamAlias(
        tx,
        { sportId: keep.sportId, aliasNorm: norm, sourceId: null, teamId: keepId },
        actor,
      );
      if (created) aliasesAdded.push(norm);
    } catch (error) {
      if (!(error instanceof DomainError) || error.status >= 500) throw error;
      aliasesSkipped.push(norm);
    }
  }

  const ratingsCopied = keep.ratings === null && drop.ratings !== null;
  if (ratingsCopied) {
    await tx.update(teams).set({ ratings: drop.ratings }).where(eq(teams.id, keepId));
  }
  let logoMoved = false;
  const logos = await tx
    .select({ teamId: teamLogos.teamId })
    .from(teamLogos)
    .where(inArray(teamLogos.teamId, [keepId, dropId]));
  if (!logos.some((l) => l.teamId === keepId) && logos.some((l) => l.teamId === dropId)) {
    if (dropIsBoard) {
      await tx.execute(sql`
        INSERT INTO team_logos (team_id, api_football_team_id, png, updated_at)
        SELECT ${keepId}, api_football_team_id, png, updated_at FROM team_logos
        WHERE team_id = ${dropId}`);
    } else {
      await tx.update(teamLogos).set({ teamId: keepId }).where(eq(teamLogos.teamId, dropId));
    }
    await tx.update(teams).set({ logoAt: drop.logoAt }).where(eq(teams.id, keepId));
    logoMoved = true;
  }

  // Nothing references a catalogue duplicate any more: a foreign key left would fail the merge.
  if (!dropIsBoard) await tx.delete(teams).where(eq(teams.id, dropId));

  const outcome: MergeTeamsOutcome = {
    keep: { id: keep.id, name: keep.name, shortName: keep.shortName },
    drop: { id: drop.id, name: drop.name, shortName: drop.shortName, board: dropIsBoard },
    eventsMoved: moving.length,
    boardEventsLeft,
    twins,
    observationsMoved,
    marketOddsMoved,
    aliasesMoved,
    aliasesAdded,
    aliasesSkipped,
    ratingsCopied,
    logoMoved,
    dropDeleted: !dropIsBoard,
    messages,
  };
  await auditScrape(tx, actor, {
    action: 'scrape.team.merged',
    targetType: 'team',
    targetId: keepId,
    metadata: {
      dropTeamId: dropId,
      dropName: drop.name,
      dropShortName: drop.shortName,
      dropWasBoardTeam: dropIsBoard,
      eventsMoved: outcome.eventsMoved,
      boardEventsLeft,
      twins,
      observationsMoved,
      marketOddsMoved,
      aliasesMoved,
      aliasesAdded,
      aliasesSkipped,
      ratingsCopied,
      logoMoved,
    },
  });
  return outcome;
}

export interface FindTeamsOptions {
  /** Part of a team's name, short name or alias; normalised with `normalize`. */
  q: string;
  normalize: (name: string) => string;
  limit: number;
}

export interface TeamSearchRow {
  id: string;
  name: string;
  shortName: string;
  countryCode: string | null;
  /** A board match created it: it is kept only over another board team. */
  board: boolean;
  /** Its events not yet resulted and still open (scheduled, postponed, live). */
  openEvents: number;
  events: number;
  aliases: number;
  /** The alias that matched, when none of the team's own names did. */
  matchedAlias: string | null;
}

/**
 * Fix E: football teams whose name, short name or alias contains the search text (normalised),
 * exact names first, then those with the most open events: what a person or the agent reads
 * before merging two teams.
 */
export async function findTeams(
  exec: DbExecutor,
  options: FindTeamsOptions,
): Promise<{ total: number; teams: TeamSearchRow[] }> {
  const key = options.normalize(options.q);
  if (key === '') return { total: 0, teams: [] };
  const rows = await exec
    .select({
      id: teams.id,
      name: teams.name,
      shortName: teams.shortName,
      countryCode: teams.countryCode,
    })
    .from(teams)
    .where(eq(teams.sportId, 'football'));
  const aliasHits = await exec
    .select({ teamId: teamAliases.teamId, alias: teamAliases.aliasNorm })
    .from(teamAliases)
    .where(
      and(eq(teamAliases.sportId, 'football'), sql`strpos(${teamAliases.aliasNorm}, ${key}) > 0`),
    );
  const byAlias = new Map<string, string>();
  for (const hit of aliasHits) if (!byAlias.has(hit.teamId)) byAlias.set(hit.teamId, hit.alias);

  const matched = rows.flatMap((row) => {
    const names = [row.shortName, ...localizedNames(row.name)].map(options.normalize);
    const exact = names.includes(key);
    if (!exact && !names.some((n) => n.includes(key)) && !byAlias.has(row.id)) return [];
    return [{ row, exact, names }];
  });
  if (matched.length === 0) return { total: 0, teams: [] };

  const ids = matched.map((m) => m.row.id);
  const counts = new Map<string, { events: number; open: number }>();
  const openFilter = and(isNull(events.resultedAt), inArray(events.status, [...OPEN_STATES]));
  for (const column of [events.homeTeamId, events.awayTeamId]) {
    const counted = await exec
      .select({
        teamId: column,
        events: sql<number>`count(*)::int`,
        open: sql<number>`(count(*) filter (where ${openFilter}))::int`,
      })
      .from(events)
      .where(inArray(column, ids))
      .groupBy(column);
    for (const c of counted) {
      if (c.teamId === null) continue;
      const seen = counts.get(c.teamId) ?? { events: 0, open: 0 };
      counts.set(c.teamId, { events: seen.events + c.events, open: seen.open + c.open });
    }
  }
  const aliasCounts = new Map(
    (
      await exec
        .select({ teamId: teamAliases.teamId, n: sql<number>`count(*)::int` })
        .from(teamAliases)
        .where(inArray(teamAliases.teamId, ids))
        .groupBy(teamAliases.teamId)
    ).map((a) => [a.teamId, a.n]),
  );
  const boards = new Set(
    (
      await exec
        .select({ teamId: scrapeBoardTeams.teamId })
        .from(scrapeBoardTeams)
        .where(inArray(scrapeBoardTeams.teamId, ids))
    ).map((b) => b.teamId),
  );

  const found = matched.map(({ row, exact, names }) => ({
    exact,
    row: {
      id: row.id,
      name: localizedNames(row.name)[0] ?? row.shortName,
      shortName: row.shortName,
      countryCode: row.countryCode,
      board: boards.has(row.id),
      openEvents: counts.get(row.id)?.open ?? 0,
      events: counts.get(row.id)?.events ?? 0,
      aliases: aliasCounts.get(row.id) ?? 0,
      matchedAlias: names.some((n) => n.includes(key)) ? null : (byAlias.get(row.id) ?? null),
    } satisfies TeamSearchRow,
  }));
  found.sort(
    (a, b) =>
      Number(b.exact) - Number(a.exact) ||
      b.row.openEvents - a.row.openEvents ||
      b.row.events - a.row.events ||
      a.row.name.localeCompare(b.row.name),
  );
  return { total: found.length, teams: found.slice(0, options.limit).map((f) => f.row) };
}
