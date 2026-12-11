import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../ledger/types';
import type { BoardMarketJson } from '../schema/scrape';
import type { BoardName } from './board-odds';
import { clampLimit } from './common';

/**
 * What the scraper last read from a competitor board (mr-z1's Narobet, mr-p's pissbett1), for the
 * agent key (owner, 11 Dec 2026: "the agent key should have the capability of reading mr-z1 and mr-p
 * live"). Read from the database only: the API never calls a board proxy itself (CLAUDE.md, the
 * architecture rule for scraped feeds), so this is as fresh as the scraper's last read, and each row
 * says when that was.
 */

export interface BoardMatchEvent {
  eventId: string;
  gameId: number;
  status: string;
  bettingOpen: boolean;
  /** Markets open for betting now. */
  openMarkets: number;
}

export interface BoardMatchRow {
  /** The board's own id of the match. */
  ref: string;
  competition: string;
  home: string;
  away: string;
  kickoff: Date;
  /** The board's own prices, margin included. */
  markets: BoardMarketJson[];
  /** When the board's proxy last confirmed these prices upstream. */
  pricesAt: Date;
  /** When the scraper last read the row. */
  observedAt: Date;
  /** Both team names resolved to teams of ours (aliases, catalogue names). */
  teamsResolved: boolean;
  /** Our own match it is linked to: the board then prices our markets (boardRule). */
  linked: BoardMatchEvent | null;
  /** The board-only match it is listed as on the site (a league we do not list). */
  listed: BoardMatchEvent | null;
}

export type BoardMatchFilter = 'all' | 'linked' | 'listed' | 'unlinked';

/** The board's events: its own matches (feed_provider = the board), by the board's ref. */
const listedJoin = (board: BoardName) => sql`LEFT JOIN events l
  ON l.feed_provider = ${board} AND l.feed_ref = substr(o.source_key, ${board.length + 2})`;

const eventJson = (alias: 'e' | 'l') =>
  sql.raw(
    `CASE WHEN ${alias}.id IS NULL THEN NULL ELSE json_build_object(
     'eventId', ${alias}.id, 'gameId', ${alias}.game_id, 'status', ${alias}.status,
     'bettingOpen', ${alias}.betting_open,
     'openMarkets', (SELECT count(*)::int FROM markets m WHERE m.event_id = ${alias}.id AND m.status = 'open')
   ) END`,
  );

/**
 * The upcoming matches of a board's last reads (kickoff after `now`), soonest first, with what each
 * became at Nahubet. `q` matches the league or a team (case-insensitive); `from`/`to` bound the
 * kickoff.
 */
export async function listBoardMatches(
  exec: DbExecutor,
  options: {
    board: BoardName;
    now: Date;
    filter?: BoardMatchFilter;
    q?: string;
    from?: Date;
    to?: Date;
    limit?: number;
    offset?: number;
  },
): Promise<{ total: number; rows: BoardMatchRow[] }> {
  const filter = options.filter ?? 'all';
  const needle = options.q === undefined || options.q === '' ? null : `%${options.q}%`;
  const where = sql`o.board = ${options.board}
    AND o.kickoff > ${options.now.toISOString()}::timestamptz
    ${options.from === undefined ? sql`` : sql`AND o.kickoff >= ${options.from.toISOString()}::timestamptz`}
    ${options.to === undefined ? sql`` : sql`AND o.kickoff < ${options.to.toISOString()}::timestamptz`}
    ${
      needle === null
        ? sql``
        : sql`AND (o.competition_raw ILIKE ${needle} OR o.home_raw ILIKE ${needle} OR o.away_raw ILIKE ${needle})`
    }
    ${
      filter === 'linked'
        ? sql`AND e.id IS NOT NULL`
        : filter === 'listed'
          ? sql`AND l.id IS NOT NULL`
          : filter === 'unlinked'
            ? sql`AND e.id IS NULL AND l.id IS NULL`
            : sql``
    }`;
  const from = sql`FROM scrape_board_odds o
    LEFT JOIN events e ON e.id = o.event_id
    ${listedJoin(options.board)}`;
  const counted = await exec.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n ${from} WHERE ${where}`,
  );
  const rows = await exec.execute<{
    ref: string;
    competition: string;
    home: string;
    away: string;
    kickoff: string | Date;
    markets: BoardMarketJson[];
    prices_at: string | Date;
    observed_at: string | Date;
    teams_resolved: boolean;
    linked: BoardMatchEvent | null;
    listed: BoardMatchEvent | null;
  }>(sql`SELECT substr(o.source_key, ${options.board.length + 2}) AS ref,
      o.competition_raw AS competition, o.home_raw AS home, o.away_raw AS away, o.kickoff,
      o.markets, o.prices_at, o.observed_at,
      (o.home_team_id IS NOT NULL AND o.away_team_id IS NOT NULL) AS teams_resolved,
      ${eventJson('e')} AS linked,
      ${eventJson('l')} AS listed
    ${from}
    WHERE ${where}
    ORDER BY o.kickoff, o.source_key
    LIMIT ${clampLimit(options.limit, 30, 100)} OFFSET ${Math.max(0, options.offset ?? 0)}`);
  return {
    total: counted.rows[0]?.n ?? 0,
    rows: rows.rows.map((r) => ({
      ref: r.ref,
      competition: r.competition,
      home: r.home,
      away: r.away,
      kickoff: new Date(r.kickoff),
      markets: r.markets,
      pricesAt: new Date(r.prices_at),
      observedAt: new Date(r.observed_at),
      teamsResolved: r.teams_resolved,
      linked: r.linked,
      listed: r.listed,
    })),
  };
}

export interface BoardLeagueRow {
  competition: string;
  /** Upcoming matches of the board in the league. */
  matches: number;
  /** Linked to our own matches (the league is then one of ours). */
  linked: number;
  /** Listed on the site as board-only matches. */
  listed: number;
  /** Of those, open for betting now. */
  bettingOpen: number;
  /** The soonest kickoff. */
  nextKickoff: Date;
}

/** Every league of a board's upcoming matches, the most matches first. */
export async function listBoardLeagues(
  exec: DbExecutor,
  options: { board: BoardName; now: Date; q?: string; limit?: number },
): Promise<{ total: number; rows: BoardLeagueRow[] }> {
  const needle = options.q === undefined || options.q === '' ? null : `%${options.q}%`;
  const result = await exec.execute<{
    competition: string;
    matches: number;
    linked: number;
    listed: number;
    betting_open: number;
    next_kickoff: string | Date;
    total: number;
  }>(sql`SELECT o.competition_raw AS competition, count(*)::int AS matches,
      count(o.event_id)::int AS linked, count(l.id)::int AS listed,
      count(l.id) FILTER (WHERE l.betting_open AND l.status = 'scheduled')::int AS betting_open,
      min(o.kickoff) AS next_kickoff, (count(*) OVER ())::int AS total
    FROM scrape_board_odds o
    ${listedJoin(options.board)}
    WHERE o.board = ${options.board} AND o.kickoff > ${options.now.toISOString()}::timestamptz
      ${needle === null ? sql`` : sql`AND o.competition_raw ILIKE ${needle}`}
    GROUP BY o.competition_raw
    ORDER BY count(*) DESC, o.competition_raw
    LIMIT ${clampLimit(options.limit, 100, 500)}`);
  return {
    total: result.rows[0]?.total ?? 0,
    rows: result.rows.map((r) => ({
      competition: r.competition,
      matches: r.matches,
      linked: r.linked,
      listed: r.listed,
      bettingOpen: r.betting_open,
      nextKickoff: new Date(r.next_kickoff),
    })),
  };
}

export interface BoardResultRow {
  eventId: string;
  gameId: number;
  competition: string;
  home: string;
  away: string;
  kickoff: Date;
  status: string;
  /** Our result (90 minutes) once applied; null before. */
  score: { home: number; away: number; htHome: number | null; htAway: number | null } | null;
  resultedAt: Date | null;
  /** API-Football's finished score as the results task saw it (it settles after it stands). */
  apiFootball: {
    fixtureId: number;
    status: string;
    home: number;
    away: number;
    htHome: number | null;
    htAway: number | null;
    firstSeenAt: Date;
    appliedAt: Date | null;
  } | null;
}

/** A board's own matches that kicked off within `withinMs` before `now`, the latest first. */
export async function listBoardResults(
  exec: DbExecutor,
  options: { board: BoardName; now: Date; withinMs: number; limit?: number },
): Promise<BoardResultRow[]> {
  const result = await exec.execute<{
    event_id: string;
    game_id: number;
    competition: string;
    home: string;
    away: string;
    kickoff: string | Date;
    status: string;
    score_home: number | null;
    score_away: number | null;
    ht_score_home: number | null;
    ht_score_away: number | null;
    resulted_at: string | Date | null;
    fixture_id: number | null;
    af_status: string | null;
    af_home: number | null;
    af_away: number | null;
    af_ht_home: number | null;
    af_ht_away: number | null;
    first_seen_at: string | Date | null;
    applied_at: string | Date | null;
  }>(sql`SELECT e.id AS event_id, e.game_id, c.name->>'en' AS competition,
      h.name->>'en' AS home, a.name->>'en' AS away, e.start_time AS kickoff, e.status,
      e.score_home, e.score_away, e.ht_score_home, e.ht_score_away, e.resulted_at,
      r.fixture_id, r.status AS af_status, r.home AS af_home, r.away AS af_away,
      r.ht_home AS af_ht_home, r.ht_away AS af_ht_away, r.first_seen_at, r.applied_at
    FROM events e
    JOIN competitions c ON c.id = e.competition_id
    JOIN teams h ON h.id = e.home_team_id
    JOIN teams a ON a.id = e.away_team_id
    LEFT JOIN scrape_board_results r ON r.event_id = e.id
    WHERE e.feed_provider = ${options.board}
      AND e.start_time <= ${options.now.toISOString()}::timestamptz
      AND e.start_time > ${new Date(options.now.getTime() - options.withinMs).toISOString()}::timestamptz
    ORDER BY e.start_time DESC, e.game_id
    LIMIT ${clampLimit(options.limit, 50, 200)}`);
  const at = (v: string | Date | null) => (v === null ? null : new Date(v));
  return result.rows.map((r) => ({
    eventId: r.event_id,
    gameId: r.game_id,
    competition: r.competition,
    home: r.home,
    away: r.away,
    kickoff: new Date(r.kickoff),
    status: r.status,
    score:
      r.score_home === null || r.score_away === null
        ? null
        : {
            home: r.score_home,
            away: r.score_away,
            htHome: r.ht_score_home,
            htAway: r.ht_score_away,
          },
    resultedAt: at(r.resulted_at),
    apiFootball:
      r.fixture_id === null || r.af_status === null || r.af_home === null || r.af_away === null
        ? null
        : {
            fixtureId: r.fixture_id,
            status: r.af_status,
            home: r.af_home,
            away: r.af_away,
            htHome: r.af_ht_home,
            htAway: r.af_ht_away,
            firstSeenAt: new Date(r.first_seen_at!),
            appliedAt: at(r.applied_at),
          },
  }));
}
