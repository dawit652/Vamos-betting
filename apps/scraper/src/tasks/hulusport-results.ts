import { hulu, type HulusportSighting } from '@vamos/scraper';
import type { ScraperContext } from '../context';

/**
 * Hulusport's API as a second source for the result of a Hulusport-only match (owner, 8 Dec 2026;
 * docs/scraper.md R14, docs/plans/hulusport-feed.md). The results task (board-results.ts) asks it
 * only about matches API-Football has already finished: each one's own document tells whether the
 * match ended there and with which score, which `decideHulusportResult` weighs.
 *
 * Reads go through the one client of the odds reader (its pace of a request a second and its circuit
 * breaker are shared), only while the back office switch `hulusport_pricing` is on: an API that is
 * switched off is not called (owner, 23 Nov 2026). What a read finds is kept in memory with the time
 * the same status and score were first seen, so a restart only makes the wait longer.
 */

const MINUTE_MS = 60_000;
/** Most match documents read by one pass of the results task. */
export const HULUSPORT_RESULT_READS_PER_PASS = 40;
/** Matches that kicked off less than this long ago are read every pass, the others less often. */
const FAST_POLL_WITHIN_MS = 6 * 60 * MINUTE_MS;
const SLOW_POLL_EVERY_MS = 30 * MINUTE_MS;
/** What was read longer ago than this is forgotten (a failing or paused API gives no opinion). */
const REMEMBER_MS = 30 * MINUTE_MS;

const REF = /^e(\d+)$/;

/** A match of ours that API-Football has finished, to ask Hulusport about. */
export interface HulusportResultQuery {
  eventId: string;
  /** The event's feed ref (`e<match id>`); anything else (a retired board's id) is not asked. */
  feedRef: string;
  kickoff: Date;
}

/** Hulusport's word about each match asked, by event id; a match not in the map has no opinion. */
export type HulusportResultsReader = (
  queries: readonly HulusportResultQuery[],
) => Promise<Map<string, HulusportSighting>>;

interface Remembered {
  /** Status and score, to tell a change. */
  key: string;
  sighting: HulusportSighting;
  polledAt: number;
}

export function createHulusportResultsReader(
  ctx: ScraperContext,
  client: hulu.HuluClient,
  options: { maxReads?: number; wanted: () => Promise<boolean> },
): HulusportResultsReader {
  const remembered = new Map<number, Remembered>();
  const maxReads = options.maxReads ?? HULUSPORT_RESULT_READS_PER_PASS;
  return async (queries) => {
    const found = new Map<string, HulusportSighting>();
    if (queries.length === 0 || !(await options.wanted())) return found;
    const nowMs = ctx.clock().getTime();
    const asked = queries.flatMap((q) => {
      const id = REF.exec(q.feedRef)?.[1];
      return id === undefined ? [] : [{ q, id: Number(id) }];
    });

    // The matches due a read, the longest unread first; the rest keep what was read lately.
    const due: typeof asked = [];
    for (const item of asked) {
      const last = remembered.get(item.id);
      if (last !== undefined && nowMs - last.polledAt > REMEMBER_MS) remembered.delete(item.id);
      const every =
        nowMs - item.q.kickoff.getTime() <= FAST_POLL_WITHIN_MS ? 0 : SLOW_POLL_EVERY_MS;
      const known = remembered.get(item.id);
      if (known === undefined || nowMs - known.polledAt >= every) due.push(item);
    }
    due.sort(
      (a, b) =>
        (remembered.get(a.id)?.polledAt ?? 0) - (remembered.get(b.id)?.polledAt ?? 0) ||
        a.q.kickoff.getTime() - b.q.kickoff.getTime(),
    );
    for (const { q, id } of due.slice(0, Math.max(0, maxReads))) {
      try {
        const match = await client.getMatch(id);
        const key = `${match.status}|${match.score.home}-${match.score.away}`;
        const before = remembered.get(id);
        remembered.set(id, {
          key,
          polledAt: nowMs,
          sighting: {
            status: match.status,
            score: { home: match.score.home, away: match.score.away },
            stableSince: before?.key === key ? before.sighting.stableSince : ctx.clock(),
          },
        });
      } catch (error) {
        if (error instanceof hulu.CircuitOpenError) {
          ctx.logger.warn('hulusport results: requests are paused, no second opinion this pass');
          break;
        }
        if (error instanceof hulu.NotFoundError) {
          remembered.delete(id);
          continue;
        }
        ctx.logger.warn({ err: error, eventId: q.eventId }, 'hulusport result not read');
      }
    }
    for (const { q, id } of asked) {
      const last = remembered.get(id);
      if (last !== undefined && nowMs - last.polledAt <= REMEMBER_MS) {
        found.set(q.eventId, last.sighting);
      }
    }
    return found;
  };
}
