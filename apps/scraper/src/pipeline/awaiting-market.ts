import { closeReviewItemsBySubject, type DbExecutor, type DbTransaction } from '@vamos/db';
import { scrapeReviewItems } from '@vamos/db/schema';
import { and, eq, gte, inArray } from 'drizzle-orm';

/**
 * Fix 4 Dec 2026 (owner: no review item while a match only waits for bookmaker prices). In a
 * competition priced from the market, a match whose teams have no calibrated ratings opens only
 * once fresh bookmaker prices back it (O1m); a person has nothing to do until then. Its F7
 * `ratings_uncalibrated` item is therefore parked: resolved by the scraper at once with this
 * resolution, so it never waits in the queue. The re-pricing pass's hand-over treats a parked item
 * like an open one: when the market backs the match it asks for the opening (`odds_approval`,
 * reason `market_priced`), which F7b opens by itself once the kickoff is confirmed. Betting is
 * never opened here, and nothing else about the match changes.
 */
export const AWAITING_MARKET_RESOLUTION = JSON.stringify({ decision: 'awaiting_market' });

/** Subjects are read this many per query (one SQL parameter each). */
const CHUNK = 200;

/** Parks the open `ratings_uncalibrated` item of `feedRef`; how many were parked (0 or 1). */
export async function parkAwaitingMarket(
  tx: DbTransaction,
  feedRef: string,
  now: Date,
): Promise<number> {
  const closed = await closeReviewItemsBySubject(tx, feedRef, {
    kinds: ['ratings_uncalibrated'],
    resolution: AWAITING_MARKET_RESOLUTION,
    now,
  });
  return closed.length;
}

/**
 * The feed refs among `feedRefs` whose `ratings_uncalibrated` item is parked and not handed over
 * yet, with the moment it was parked: no `odds_approval` on the same subject opened at or after it
 * (an approval a trader dismissed counts too, so a match is asked for once).
 */
export async function parkedSubjects(
  exec: DbExecutor,
  feedRefs: readonly string[],
): Promise<Map<string, Date>> {
  const parked = new Map<string, Date>();
  const unique = [...new Set(feedRefs)];
  for (let from = 0; from < unique.length; from += CHUNK) {
    const chunk = unique.slice(from, from + CHUNK);
    const rows = await exec
      .select({ subjectKey: scrapeReviewItems.subjectKey, at: scrapeReviewItems.resolvedAt })
      .from(scrapeReviewItems)
      .where(
        and(
          eq(scrapeReviewItems.kind, 'ratings_uncalibrated'),
          eq(scrapeReviewItems.status, 'resolved'),
          eq(scrapeReviewItems.resolution, AWAITING_MARKET_RESOLUTION),
          inArray(scrapeReviewItems.subjectKey, chunk),
        ),
      );
    const latest = new Map<string, Date>();
    for (const row of rows) {
      if (row.at === null) continue;
      const before = latest.get(row.subjectKey);
      if (before === undefined || row.at.getTime() > before.getTime()) {
        latest.set(row.subjectKey, row.at);
      }
    }
    if (latest.size === 0) continue;
    const approvals = await exec
      .select({ subjectKey: scrapeReviewItems.subjectKey, at: scrapeReviewItems.createdAt })
      .from(scrapeReviewItems)
      .where(
        and(
          eq(scrapeReviewItems.kind, 'odds_approval'),
          inArray(scrapeReviewItems.subjectKey, [...latest.keys()]),
        ),
      );
    for (const [subjectKey, at] of latest) {
      const asked = approvals.some(
        (a) => a.subjectKey === subjectKey && a.at.getTime() >= at.getTime(),
      );
      if (!asked) parked.set(subjectKey, at);
    }
  }
  return parked;
}

/** True when an `odds_approval` on `feedRef` opened at or after `parkedAt` (read under the event lock). */
export async function askedSinceParked(
  tx: DbTransaction,
  feedRef: string,
  parkedAt: Date,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: scrapeReviewItems.id })
    .from(scrapeReviewItems)
    .where(
      and(
        eq(scrapeReviewItems.kind, 'odds_approval'),
        eq(scrapeReviewItems.subjectKey, feedRef),
        gte(scrapeReviewItems.createdAt, parkedAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}
