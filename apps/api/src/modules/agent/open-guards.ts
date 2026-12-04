import { SCRAPED_FEED_PROVIDER } from '@vamos/core';
import {
  loadKickoffEvidence,
  type DbExecutor,
  type DbTransaction,
  type KickoffEvidence,
} from '@vamos/db';
import { auditLog, events as eventsTable, scrapeReviewItems } from '@vamos/db/schema';
import { assessKickoff, kickoffEvidenceOptions, type KickoffAssessment } from '@vamos/scraper';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { unprocessable } from '../../lib/errors';

/**
 * What an AI agent needs on top of the back office's bulk open before it may open betting
 * (trading_write, owner 3 Dec 2026). A person who opens betting by hand has looked at the kickoff;
 * an agent has not, so it gets the kickoff rules of the automatic opening (F7b,
 * apps/scraper/src/pipeline/auto-open.ts): the kickoff confirmed (K2: C1 two independent fresh
 * sources, C2 one source unchanged for 24 hours, C3 a person's confirmation of this evidence), no
 * open question about it (F4 `kickoff_change`), and no person's decision to close the betting.
 */

/** The audit actions that change an event's betting (as auto-open.ts reads them). */
const BETTING_CHANGES = [
  'catalog.event.betting_opened',
  'catalog.event.betting_closed',
  'scrape.fixture.betting_closed',
  'scrape.fixture.betting_opened',
] as const;
/** K1's automatic closure (an earlier kickoff reported): not a person's decision. */
const K1_CLOSURE = 'scrape.fixture.betting_closed';
/** The subject suffix of K1's earlier-kickoff item (apps/scraper kickoff-safety.ts). */
const EARLIER_SUBJECT_SUFFIX = '|earlier';

export interface KickoffStatus {
  confirmed: boolean;
  /** C1, C2 or C3 when confirmed. */
  basis: string | null;
  /** Why not (K2's reasons, or `no_evidence` / `not_scraped`). */
  reasons: string[];
}

function statusOf(evidence: KickoffEvidence | undefined, now: Date): KickoffStatus {
  if (evidence === undefined) return { confirmed: false, basis: null, reasons: ['no_evidence'] };
  const assessment: KickoffAssessment = assessKickoff({
    start: evidence.event.startTime,
    now,
    statements: evidence.statements.map((s) => ({ ...s })),
    person: evidence.person,
  });
  return {
    confirmed: assessment.confirmed,
    basis: assessment.basis,
    reasons: assessment.confirmed
      ? []
      : assessment.reasons.length > 0
        ? [...assessment.reasons]
        : ['unconfirmed'],
  };
}

/** K2 for several events at once, without locks: what a dry run shows. */
export async function kickoffStatuses(
  exec: DbExecutor,
  eventIds: readonly string[],
  now: Date,
): Promise<Map<string, KickoffStatus>> {
  const out = new Map<string, KickoffStatus>();
  if (eventIds.length === 0) return out;
  const evidence = await loadKickoffEvidence(exec, {
    eventIds: [...eventIds],
    ...kickoffEvidenceOptions(now),
  });
  for (const id of eventIds) out.set(id, statusOf(evidence.get(id), now));
  return out;
}

function refuse(code: string, message: string, details?: Record<string, unknown>): never {
  throw unprocessable(code, message, details);
}

/**
 * The agent's checks under the event lock (openBettingDecision holds it): throws a DomainError
 * (`kickoff_unconfirmed`, `kickoff_question`, `person_closed`) to refuse; returns what goes into
 * the audit record.
 */
export async function agentOpenGuards(
  tx: DbTransaction,
  eventId: string,
  now: Date,
): Promise<Record<string, unknown>> {
  const [event] = await tx
    .select({ feedProvider: eventsTable.feedProvider, feedRef: eventsTable.feedRef })
    .from(eventsTable)
    .where(eq(eventsTable.id, eventId))
    .limit(1);
  if (
    event === undefined ||
    event.feedProvider !== SCRAPED_FEED_PROVIDER ||
    event.feedRef === null
  ) {
    refuse('kickoff_unconfirmed', 'Only a scraped match with a confirmed kickoff opens this way', {
      reasons: ['not_scraped'],
    });
  }
  const feedRef = event.feedRef;

  const questions = await tx
    .select({ subjectKey: scrapeReviewItems.subjectKey })
    .from(scrapeReviewItems)
    .where(
      and(
        eq(scrapeReviewItems.status, 'open'),
        eq(scrapeReviewItems.kind, 'kickoff_change'),
        inArray(scrapeReviewItems.subjectKey, [feedRef, `${feedRef}${EARLIER_SUBJECT_SUFFIX}`]),
      ),
    );
  if (questions.length > 0) {
    refuse('kickoff_question', 'A kickoff question about this match waits for a person');
  }

  const [latest] = await tx
    .select({ action: auditLog.action })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.targetType, 'event'),
        eq(auditLog.targetId, eventId),
        inArray(auditLog.action, [...BETTING_CHANGES]),
      ),
    )
    // The id is a sequence: insertion order.
    .orderBy(desc(auditLog.id))
    .limit(1);
  if (latest !== undefined && latest.action !== K1_CLOSURE) {
    refuse('person_closed', 'The betting of this match was changed before: a person decides');
  }

  const status = (await kickoffStatuses(tx, [eventId], now)).get(eventId)!;
  if (!status.confirmed) {
    refuse('kickoff_unconfirmed', `The kickoff is not confirmed (${status.reasons.join(', ')})`, {
      reasons: status.reasons,
    });
  }
  return { kickoffBasis: status.basis };
}
