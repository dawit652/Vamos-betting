import { SCRAPED_FEED_PROVIDER } from '@vamos/core';
import {
  closeReviewItemsOfEvent,
  getEventExposure,
  loadKickoffEvidence,
  lockEvent,
  voidPostponedEvent,
  type KickoffEvidence,
  type ScrapedEvent,
} from '@vamos/db';
import {
  decidePostponedVoid,
  POSTPONED_VOID_AFTER_MS,
  type KickoffStatement,
  type PostponedVoidDecision,
  type ResultObservation,
} from '@vamos/scraper';
import type { ScraperContext } from '../context';
import { publishAfterCommit } from '../lib/publish';
import { auditScraper, type PromoteOptions } from './common';
import { asStatements, loaderOptions } from './kickoff-safety';
import { deferredEvent, listResultEvents, resultObservationsByEvent } from './promote-results';

export interface PostponedVoidsSummary {
  /** Our scheduled matches without a result that kicked off at least 5 hours ago. */
  checked: number;
  /** Voided as postponed (R26). */
  voided: number;
  /** Left for a later pass: the observation read hit its row limit. */
  deferred: number;
  failed: number;
}

/** The items a void answers: every question about the match's result, and its cancellation. */
const VOID_CLOSES = [
  'result_ready',
  'result_unverified',
  'result_conflict',
  'score_basis_unknown',
  'result_overdue',
  'cancellation_proposed',
] as const;

const decide = (
  evidence: KickoffEvidence,
  now: Date,
  resultStatuses: readonly ResultObservation['status'][],
): PostponedVoidDecision =>
  decidePostponedVoid({
    event: evidence.event,
    now,
    statements: asStatements(evidence),
    person: evidence.person,
    resultStatuses,
  });

const reportsJson = (reports: readonly KickoffStatement[]) =>
  reports.map((s) => ({
    sourceId: s.sourceId,
    upstream: s.upstream,
    kind: s.kind,
    status: s.status,
    kickoff: s.kickoff.toISOString(),
    changedAt: s.changedAt.toISOString(),
  }));

/**
 * Rule R26 for our matches (owner, 18 Dec 2026: "postponed matches will be removed after 5 hours on
 * placed bets"; docs/scraper.md R26): a scheduled match without a result that a fresh API-Football
 * source (or a board) still reports postponed POSTPONED_VOID_AFTER_MS after our kickoff, with no
 * source reporting it played, is resulted `postponed` (decidePostponedVoid): every market void,
 * the legs on it count as odds 1.00 and each bet settles on its other legs (the worker, on the
 * `event.resulted` outbox event). With or without bets. Per match, ONE transaction with the event
 * row locked that reads the statements again and decides again, then results it, closes the
 * items about its result and its cancellation, and audits `scrape.result.postponed_voided`. The
 * deltas are published after COMMIT. Before 5 hours nothing happens here (K5v closed betting; F6
 * and R7 asked a person).
 */
export async function voidPostponedEvents(
  ctx: ScraperContext,
  options: PromoteOptions = {},
): Promise<PostponedVoidsSummary> {
  const now = ctx.clock();
  const summary: PostponedVoidsSummary = { checked: 0, voided: 0, deferred: 0, failed: 0 };
  const dueBy = now.getTime() - POSTPONED_VOID_AFTER_MS;
  const all = await listResultEvents(ctx, now);
  const candidates = all.filter(
    (e: ScrapedEvent) =>
      e.status === 'scheduled' &&
      e.resultedAt === null &&
      e.score === null &&
      e.startTime.getTime() <= dueBy,
  );
  if (candidates.length === 0) return summary;
  const evidence = await loadKickoffEvidence(ctx.db, {
    eventIds: candidates.map((e) => e.eventId),
    ...loaderOptions(now),
  });
  // Every current result row of each match, listed or not, matched as the result gate matches them.
  const { byEvent, cutoff } = await resultObservationsByEvent(ctx, all, now, options);

  for (const event of candidates) {
    const facts = evidence.get(event.eventId);
    if (facts === undefined) continue;
    if (deferredEvent(cutoff, event)) {
      summary.deferred += 1;
      continue;
    }
    summary.checked += 1;
    const resultStatuses = (byEvent.get(event.eventId) ?? []).map((o) => o.obs.status);
    if (decide(facts, now, resultStatuses).action !== 'void') continue;
    try {
      const messages = await ctx.db.transaction(async (tx) => {
        await lockEvent(tx, event.eventId);
        // Read again under the lock: the event, its statements and the person's record.
        const locked = (
          await loadKickoffEvidence(tx, { eventIds: [event.eventId], ...loaderOptions(now) })
        ).get(event.eventId);
        if (locked === undefined || locked.event.feedProvider !== SCRAPED_FEED_PROVIDER) {
          return null;
        }
        const decision = decide(locked, now, resultStatuses);
        if (decision.action !== 'void') return null;
        const exposure = await getEventExposure(tx, event.eventId);
        const result = await voidPostponedEvent(tx, event.eventId, {
          now,
          afterMs: POSTPONED_VOID_AFTER_MS,
          feedProviders: [SCRAPED_FEED_PROVIDER],
        });
        if (result === null || result.outcome !== 'resulted') return null;
        await closeReviewItemsOfEvent(
          tx,
          { eventId: event.eventId, feedRef: event.feedRef },
          { kinds: VOID_CLOSES, resolution: 'voided as postponed after 5 hours (R26)', now },
        );
        await auditScraper(tx, {
          action: 'scrape.result.postponed_voided',
          targetType: 'event',
          targetId: event.eventId,
          metadata: {
            feedRef: event.feedRef,
            rule: 'R26',
            start: locked.event.startTime.toISOString(),
            reports: reportsJson(decision.reports),
            openBets: exposure.openBets,
            openStake: exposure.totalStake,
            marketsVoided: result.marketsVoided,
          },
        });
        return result.messages;
      });
      if (messages === null) continue;
      summary.voided += 1;
      await publishAfterCommit(ctx.redis, messages, ctx.channel, ctx.logger);
    } catch (error) {
      summary.failed += 1;
      ctx.logger.error({ err: error, eventId: event.eventId }, 'postponed void failed');
    }
  }
  ctx.logger[summary.voided + summary.failed > 0 ? 'info' : 'debug'](
    { ...summary },
    'postponed matches voided (R26)',
  );
  return summary;
}
