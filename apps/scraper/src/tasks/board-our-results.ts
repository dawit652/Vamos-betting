import type { ScrapeScoreBasis } from '@vamos/core';
import {
  ensurePushedSource,
  finishRun,
  getSource,
  listCompetitionPolicies,
  startRun,
  upsertObservation,
  type BoardName,
  type OurEventOnBoard,
  type UpsertObservationInput,
} from '@vamos/db';
import { pissbettResultDoubt, pissbettResultFor, type PissbettFinished } from '@vamos/scraper';
import type { ScraperContext } from '../context';

/**
 * The boards' final scores of our own matches (owner, 13 Dec 2026: "yes to both, use board results
 * for our leagues too", as API-Football's subscription ends; docs/scraper.md R17).
 *
 * Each board that lists one of our matches (a scrape_board_odds row linked to the event, the same
 * two teams in the same order) is asked for that match's final score by its own id: pissbett1's
 * finished-events through mr-p, meribets' results through mr-r. A confirmed score becomes a result
 * observation of the board's source (adapter `board`, never fetched by the scheduler), so the result
 * rules of our matches weigh it like any other source (decideResult): two agreeing upstreams settle
 * after the R4 wait (5 minutes), one board alone after R6a's 10 minutes (both boards are on
 * SINGLE_SOURCE_RESULT_UPSTREAMS), any disagreement goes to a person, and in a competition with
 * extra time only mr-r's score votes (its two halves; R5a: pissbett1's FT may include extra time).
 * R27 (owner, 18 Dec 2026): pissbett1's score disagreeing with API-Football's is overruled
 * (API-Football's after 20 minutes, the owner told); in a competition with extra time it votes when
 * every goal is listed with a minute up to the 90th (boardScoreBasis) and it was confirmed on time.
 *
 * The first pass with a board configured makes that board's source row, switched on (the owner's
 * decision; ensurePushedSource never touches a row that is there). Nothing is written for a board
 * whose source is switched off (Back office → Feed: the kill switch), whose proxy was not read, or
 * for a score its board has not confirmed. The observation carries our competition and teams (the
 * event's) and the board's own kickoff, so a board whose match started at another time holds the
 * result for a person (R1).
 */

/** The source row of each board's scores of our matches (adapter `board`, migration 0096). */
export const BOARD_RESULT_SOURCES = {
  pissbett: {
    id: 'board-mrp-results',
    name: 'mr-p: final scores of our matches (pissbett1, through mr-p)',
    upstream: 'pissbett',
  },
  meribets: {
    id: 'board-mrr-results',
    name: 'mr-r: final scores of our matches (meribets, through mr-r)',
    upstream: 'meribets',
  },
} as const satisfies Partial<Record<BoardName, { id: string; name: string; upstream: string }>>;

export type ResultBoard = keyof typeof BOARD_RESULT_SOURCES;
export const RESULT_BOARDS: readonly ResultBoard[] = ['pissbett', 'meribets'];
const MAKER = { system: 'board-results' };

/**
 * The boards whose result source is switched on, of those configured here (their proxy's URL set):
 * a missing source row is made, switched on.
 */
export async function enabledResultBoards(ctx: ScraperContext): Promise<ResultBoard[]> {
  const out: ResultBoard[] = [];
  for (const board of RESULT_BOARDS) {
    const url =
      board === 'pissbett' ? ctx.config.scraper.pissbett.url : ctx.config.scraper.meribets.url;
    if (url === null) continue;
    const { id, name, upstream } = BOARD_RESULT_SOURCES[board];
    const source =
      (await getSource(ctx.db, id)) ??
      (await ctx.db.transaction((tx) =>
        ensurePushedSource(tx, { id, name, adapter: 'board', upstream, config: {} }, MAKER),
      ));
    if (source.enabled && source.adapter === 'board') out.push(board);
  }
  return out;
}

/**
 * What a board's score covers. mr-r's is its two halves (always regular time). pissbett1's FT is
 * regular time unless its goal minutes show extra time, or do not add up (then nobody knows). In a
 * competition of ours with extra time (`cup`, R27) it is regular time only when every goal is listed
 * with its minute and none came after the 90th (stoppage time counts); otherwise unknown. (The
 * result gate adds the other half of R27's test: confirmed on time.)
 */
export function boardScoreBasis(
  board: ResultBoard,
  result: PissbettFinished,
  cup = false,
): ScrapeScoreBasis {
  if (board === 'meribets') return 'regular_time';
  // Our competitions say themselves whether extra time is played (R5a): no guess from the name.
  const doubt = pissbettResultDoubt({ ...result, league: cup ? 'Cup' : null });
  return doubt === 'extra_time'
    ? 'includes_extra_time'
    : doubt === null
      ? 'regular_time'
      : 'unknown';
}

export interface OurBoardResultsSummary {
  /** Board listings of our matches waiting for a result. */
  listed: number;
  /** Confirmed board scores written as observations, per board. */
  recorded: Record<ResultBoard, number>;
  /** Of them, new or changed. */
  changed: number;
}

/** The boards' results as the board results pass read them (null: that board was not read). */
export interface BoardFinished {
  pissbett: readonly PissbettFinished[] | null;
  meribets: ReadonlyMap<string, PissbettFinished> | null;
}

/**
 * Writes each confirmed board score of our waiting matches as an observation of that board's
 * result source, one run per board with something to write.
 */
export async function recordOurBoardResults(
  ctx: ScraperContext,
  listed: readonly OurEventOnBoard[],
  finished: BoardFinished,
  boards: readonly ResultBoard[],
  now: Date,
): Promise<OurBoardResultsSummary> {
  const summary: OurBoardResultsSummary = {
    listed: listed.length,
    recorded: { pissbett: 0, meribets: 0 },
    changed: 0,
  };
  // R27: pissbett1's score of a match of ours in a competition with extra time is regular time only
  // when its goal minutes show the whole match ended in 90 minutes.
  const cups = new Set(
    (await listCompetitionPolicies(ctx.db, { sportId: 'football' }))
      .filter((policy) => policy.extraTime)
      .map((policy) => policy.competitionId),
  );
  for (const board of boards) {
    const read = board === 'pissbett' ? finished.pissbett : finished.meribets;
    if (read === null) continue;
    const source = BOARD_RESULT_SOURCES[board];
    const seen = new Set<string>();
    const drafts: Omit<UpsertObservationInput, 'runId'>[] = [];
    for (const match of listed) {
      if (match.board !== board) continue;
      const sourceKey = `${board}:${match.ref}`;
      if (seen.has(sourceKey)) continue;
      const result =
        board === 'pissbett'
          ? pissbettResultFor(match.ref, read as readonly PissbettFinished[])
          : ((read as ReadonlyMap<string, PissbettFinished>).get(match.ref) ?? null);
      if (result === null || !result.confirmed) continue;
      seen.add(sourceKey);
      drafts.push({
        sourceId: source.id,
        kind: 'result',
        sourceKey,
        sport: 'football',
        competitionRaw: match.competition,
        homeRaw: match.homeRaw,
        awayRaw: match.awayRaw,
        kickoff: result.kickoff,
        status: 'finished',
        round: null,
        score: {
          home: result.fullTime.home,
          away: result.fullTime.away,
          htHome: result.halfTime?.home ?? null,
          htAway: result.halfTime?.away ?? null,
        },
        scoreBasis: boardScoreBasis(board, result, cups.has(match.competitionId)),
        observedAt: now,
        rawId: null,
        competitionId: match.competitionId,
        homeTeamId: match.homeTeamId,
        awayTeamId: match.awayTeamId,
      });
    }
    if (drafts.length === 0) continue;
    // A stable order: two writers never lock the same rows in another order.
    drafts.sort((a, b) => a.sourceKey.localeCompare(b.sourceKey));
    const run = await startRun(ctx.db, {
      sourceId: source.id,
      trigger: 'schedule',
      startedAt: now,
    });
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
        recordsSeen: drafts.length,
        recordsAccepted: drafts.length,
        fixtures: 0,
        results: drafts.length,
        finishedAt: ctx.clock(),
      });
      summary.recorded[board] = drafts.length;
      summary.changed += changed;
    } catch (error) {
      await finishRun(ctx.db, run.id, {
        status: 'failed',
        error: error instanceof Error ? error.message.slice(0, 500) : 'failed',
        finishedAt: ctx.clock(),
      });
      throw error;
    }
  }
  return summary;
}
