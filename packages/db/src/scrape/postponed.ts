import { and, eq, inArray, isNull, lte } from 'drizzle-orm';
import type { DbTransaction } from '../ledger/types';
import { events } from '../schema/catalog';
import { resultEvent, type ResultEventOutcome } from '../catalog/results';

/**
 * Rule R26 (owner, 18 Dec 2026: "postponed matches will be removed after 5 hours on placed bets";
 * docs/scraper.md R26): results one event `postponed` (resultEvent: every market void, so settlement
 * counts the legs on it as odds 1.00 and each bet settles on its other legs), after checking again
 * under the event's row lock that it is still `scheduled`, without a result or score, of one of
 * `feedProviders`, and that it kicked off at least `afterMs` before `now`. Null when it no longer
 * qualifies (left as it is). The caller has decided that a trusted source reports it postponed
 * (`decidePostponedVoid`, `boardPostponedVoid` in @vamos/scraper) and audits; no money moves here
 * (the worker settles the bets on the `event.resulted` outbox event).
 */
export async function voidPostponedEvent(
  tx: DbTransaction,
  eventId: string,
  options: { now: Date; afterMs: number; feedProviders: readonly string[] },
): Promise<ResultEventOutcome | null> {
  if (options.feedProviders.length === 0) return null;
  const [still] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.id, eventId),
        inArray(events.feedProvider, [...options.feedProviders]),
        eq(events.status, 'scheduled'),
        isNull(events.resultedAt),
        isNull(events.scoreHome),
        lte(events.startTime, new Date(options.now.getTime() - options.afterMs)),
      ),
    )
    .for('update');
  if (still === undefined) return null;
  return resultEvent(tx, eventId, { status: 'postponed' });
}
