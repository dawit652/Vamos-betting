import {
  ensureBoardSource,
  finishRun,
  scrapedEventsOfHomeTeams,
  startRun,
  upsertObservation,
  type ScrapeSource,
} from '@vamos/db';
import { CLUSTER_WINDOW_MS } from '@vamos/scraper';
import type { ScraperContext } from '../context';

/**
 * Hulusport's list as a second match feed for comparison (owner, 8 Dec 2026: "make mr-hulu a second
 * match feed source for comparison"; docs/scraper.md 6.1b). The odds reader (tasks/hulusport.ts)
 * reads the prematch list every 5 minutes anyway; after each fresh read it writes, as fixture
 * observations of the source `mr-x` (adapter 'board', upstream 'mr-x'), every listed match whose two
 * teams resolve and that is one of our scraped events: same home and away, and exactly one such event
 * within CLUSTER_WINDOW_MS of the board's kickoff. The observation takes that event's competition
 * (boards name competitions their own way), so the board's kickoff is compared with the event's
 * sources wherever they are compared: the kickoff evidence of K1 to K6 (an earlier time closes
 * betting at once; with API-Football it confirms a kickoff, C1), F4 and F4d. It never creates a
 * match nor holds a creation (promote-fixtures.ts, withoutBoardOnlyFixtures), never writes a result,
 * and names nothing it cannot link, so it raises no unknown-name item.
 *
 * The source is made disabled (ensureBoardSource); staff switch it on in Back office -> Feed. While
 * it is on, the list is read even with `hulusport_pricing` off (list only: no match documents, no
 * board prices, no board events). A failed list read is a failed run: the board's statements are
 * then not fresh, so they confirm nothing until a read succeeds.
 */

/** The source the board's list is written into: staff see only "mr-x". */
export const MRX_FIXTURE_SOURCE = { id: 'mr-x', name: 'mr-x', upstream: 'mr-x' } as const;

/** One listed match whose two teams resolved. */
export interface HulusportFixtureCandidate {
  /** The board's ref of the match ('e<id>'): the observation's key. */
  ref: string;
  competitionRaw: string;
  homeRaw: string;
  awayRaw: string;
  kickoff: Date;
  homeTeamId: string;
  awayTeamId: string;
}

/** Makes sure the source exists (disabled until staff switch it on) and returns it. */
export function ensureMrxFixtureSource(ctx: Pick<ScraperContext, 'db'>): Promise<ScrapeSource> {
  return ensureBoardSource(ctx.db, MRX_FIXTURE_SOURCE);
}

/** A list read that failed: a failed run of the source, so its statements stop being fresh. */
export async function recordHulusportFixtureFailure(
  ctx: Pick<ScraperContext, 'db' | 'clock'>,
  at: Date,
  error: string,
): Promise<void> {
  const run = await startRun(ctx.db, { sourceId: MRX_FIXTURE_SOURCE.id, startedAt: at });
  await finishRun(ctx.db, run.id, {
    status: 'failed',
    finishedAt: ctx.clock(),
    requests: 1,
    error,
  });
}

/**
 * Writes one fresh list read (`listedAt`, when the list was fetched) as one run of the source:
 * the candidates linked to exactly one scraped event become fixture observations. Returns how many
 * were written.
 */
export async function writeHulusportFixtures(
  ctx: Pick<ScraperContext, 'db' | 'clock'>,
  input: { listedAt: Date; listed: number; candidates: readonly HulusportFixtureCandidate[] },
): Promise<number> {
  const { candidates } = input;
  const kickoffs = candidates.map((c) => c.kickoff.getTime());
  const events =
    candidates.length === 0
      ? []
      : await scrapedEventsOfHomeTeams(ctx.db, {
          homeTeamIds: candidates.map((c) => c.homeTeamId),
          from: new Date(Math.min(...kickoffs) - CLUSTER_WINDOW_MS),
          to: new Date(Math.max(...kickoffs) + CLUSTER_WINDOW_MS),
        });
  const linked = candidates.flatMap((c) => {
    const found = events.filter(
      (e) =>
        e.homeTeamId === c.homeTeamId &&
        e.awayTeamId === c.awayTeamId &&
        Math.abs(e.startTime.getTime() - c.kickoff.getTime()) <= CLUSTER_WINDOW_MS,
    );
    // None or several: nothing is guessed (two teams do not meet twice within a day and a half).
    return found.length === 1 ? [{ candidate: c, competitionId: found[0]!.competitionId }] : [];
  });

  const run = await startRun(ctx.db, {
    sourceId: MRX_FIXTURE_SOURCE.id,
    startedAt: input.listedAt,
  });
  try {
    await ctx.db.transaction(async (tx) => {
      for (const { candidate: c, competitionId } of linked) {
        await upsertObservation(tx, {
          sourceId: MRX_FIXTURE_SOURCE.id,
          kind: 'fixture',
          sourceKey: c.ref,
          sport: 'football',
          competitionRaw: c.competitionRaw,
          homeRaw: c.homeRaw,
          awayRaw: c.awayRaw,
          kickoff: c.kickoff,
          status: 'scheduled',
          round: null,
          score: null,
          scoreBasis: null,
          observedAt: input.listedAt,
          runId: run.id,
          competitionId,
          homeTeamId: c.homeTeamId,
          awayTeamId: c.awayTeamId,
        });
      }
    });
  } catch (error) {
    await finishRun(ctx.db, run.id, {
      status: 'failed',
      finishedAt: ctx.clock(),
      requests: 1,
      recordsSeen: input.listed,
      error: 'the matches could not be stored',
    });
    throw error;
  }
  await finishRun(ctx.db, run.id, {
    status: 'ok',
    finishedAt: ctx.clock(),
    requests: 1,
    recordsSeen: input.listed,
    recordsAccepted: linked.length,
    fixtures: linked.length,
  });
  return linked.length;
}
