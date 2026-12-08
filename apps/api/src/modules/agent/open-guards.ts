import { SCRAPED_FEED_PROVIDER } from '@vamos/core';
import {
  listSourceKickoffFacts,
  loadKickoffEvidence,
  type DbExecutor,
  type DbTransaction,
  type KickoffEvidence,
} from '@vamos/db';
import { auditLog, events as eventsTable, scrapeReviewItems } from '@vamos/db/schema';
import { assessKickoff, kickoffEvidenceOptions, type KickoffAssessment } from '@vamos/scraper';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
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

interface SightingRow extends Record<string, unknown> {
  event_id: string;
  source_id: string;
  enabled: boolean;
  kind: string;
  status: string;
  kickoff: Date | string;
  changed_at: Date | string;
  last_seen_at: Date | string;
  latest_ok: Date | string | null;
}

const iso = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString();

/** At most this many sightings per answer (a pairing has a handful per source). */
const MAX_SIGHTINGS = 400;

/**
 * Why each event's kickoff is or is not confirmed (K2), for a person or an agent looking into a
 * match that does not open: the verdict, the statements K2 counted (listed rows of enabled
 * sources), every source's sighting of the pairing whether counted or not (a source that is off,
 * or whose latest ok run did not see it, is `listed: false`), and the freshness facts (healthy,
 * known, not stale) of each source named. Read only, without locks.
 */
export async function kickoffEvidenceView(
  exec: DbExecutor,
  eventIds: readonly string[],
  now: Date,
  allSources = false,
) {
  const ids = [...new Set(eventIds)];
  const options = kickoffEvidenceOptions(now);
  const [evidence, facts] = await Promise.all([
    loadKickoffEvidence(exec, { eventIds: ids, ...options }),
    listSourceKickoffFacts(exec, options),
  ]);
  const found = ids.filter((id) => evidence.has(id));
  const sightings =
    found.length === 0
      ? []
      : (
          await exec.execute<SightingRow>(sql`
            SELECT e.id AS event_id, o.source_id, s.enabled, o.kind, o.status, o.kickoff,
              o.changed_at, o.last_seen_at,
              (SELECT max(r.started_at) FROM scrape_runs r
                WHERE r.source_id = o.source_id AND r.status = 'ok') AS latest_ok
            FROM events e
            JOIN scrape_observations o
              ON o.competition_id = e.competition_id
             AND o.home_team_id = e.home_team_id
             AND o.away_team_id = e.away_team_id
             AND o.kickoff >= e.start_time - make_interval(secs => ${options.evidenceWindowMs / 1000})
             AND o.kickoff <= e.start_time + make_interval(secs => ${options.evidenceWindowMs / 1000})
            JOIN scrape_sources s ON s.id = o.source_id
            WHERE e.id IN (${sql.join(
              found.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})
            ORDER BY e.id, o.source_id, o.kind, o.kickoff
            LIMIT ${MAX_SIGHTINGS}`)
        ).rows;

  const named = new Set<string>();
  const view = ids.map((id) => {
    const item = evidence.get(id);
    if (item === undefined) return { eventId: id, found: false as const };
    const seen = sightings.filter((row) => row.event_id === id);
    for (const row of seen) named.add(row.source_id);
    return {
      eventId: id,
      found: true as const,
      start: item.event.startTime.toISOString(),
      feedProvider: item.event.feedProvider,
      status: item.event.status,
      bettingOpen: item.event.bettingOpen,
      kickoff: statusOf(item, now),
      statements: item.statements.map((s) => ({
        sourceId: s.sourceId,
        upstream: s.upstream,
        kind: s.kind,
        status: s.status,
        kickoff: s.kickoff.toISOString(),
        changedAt: s.changedAt.toISOString(),
        sourceFresh: s.sourceFresh,
      })),
      sightings: seen.map((row) => {
        const latestOk = iso(row.latest_ok);
        const lastSeen = iso(row.last_seen_at)!;
        return {
          sourceId: row.source_id,
          kind: row.kind,
          status: row.status,
          kickoff: iso(row.kickoff),
          changedAt: iso(row.changed_at),
          lastSeenAt: lastSeen,
          sourceEnabled: row.enabled,
          sourceLatestOkRun: latestOk,
          listed: row.enabled && latestOk !== null && lastSeen >= latestOk,
        };
      }),
      person:
        item.person === null
          ? null
          : {
              startTime: item.person.startTime.toISOString(),
              confirmedAt: item.person.confirmedAt.toISOString(),
            },
    };
  });
  return {
    events: view,
    sources: facts
      .filter((f) => allSources || named.has(f.sourceId))
      .map((f) => ({
        sourceId: f.sourceId,
        upstream: f.upstream,
        healthy: f.healthy,
        known: f.known,
        stale: f.stale,
        fresh: f.fresh,
        latestOkRun: f.latestOkRunStartedAt?.toISOString() ?? null,
      })),
    sightingsCapped: sightings.length >= MAX_SIGHTINGS,
    rules:
      'Confirmed: C1 two independent fresh sources agree (within 5 minutes); C2 within 30 days of kickoff, one fresh source unchanged for 24 hours; C3 a person confirmed this start. Only listed rows count (an enabled source whose latest ok run saw the match). Fresh = healthy (latest run ok) and known (a listed row of it ended at least 50 hours ago) and not stale.',
  };
}

/**
 * K2's reasons an agent's confirmation may answer: our statements are missing, old or too few,
 * but none says anything else about the start. Every other reason (an earlier kickoff, sources
 * disagreeing, a result or a void status reported) leaves the decision to a person.
 */
const AGENT_CONFIRMABLE_REASONS: ReadonlySet<string> = new Set([
  'no_statement',
  'source_not_fresh',
  'not_stable',
  'too_early_for_single_source',
]);

export interface AgentKickoffCheck {
  startTime: Date;
  /** The basis when the kickoff is confirmed already (nothing to write). */
  already: string | null;
  /** The key of the evidence assessed, for the confirmation record. */
  evidenceKey: string;
  /** K2's reasons the confirmation answers. */
  reasons: string[];
}

/**
 * The checks before an AI agent confirms a kickoff for its admin (C3, owner 4 Dec 2026: the agent
 * key fixes any issue in the review queue, after checking reliable sources), under the event lock:
 * a scraped, scheduled match that starts more than MIN_LEAD from now at exactly the start the
 * agent checked, no open kickoff question, and no statement of ours against that start. Throws a
 * DomainError to refuse. A confirmation holds for this start only, and a later disagreeing
 * statement undoes it (assessKickoff), so K1 still closes betting on an earlier kickoff.
 */
export async function agentKickoffCheck(
  tx: DbTransaction,
  eventId: string,
  start: Date,
  now: Date,
  minLeadMs: number,
): Promise<AgentKickoffCheck> {
  const [event] = await tx
    .select({
      feedProvider: eventsTable.feedProvider,
      feedRef: eventsTable.feedRef,
      startTime: eventsTable.startTime,
      status: eventsTable.status,
    })
    .from(eventsTable)
    .where(eq(eventsTable.id, eventId))
    .for('update');
  if (event === undefined) refuse('not_found', 'No match has that id');
  if (event.feedProvider !== SCRAPED_FEED_PROVIDER || event.feedRef === null) {
    refuse('not_scraped', "Only a scraped match's kickoff is confirmed this way");
  }
  if (event.status !== 'scheduled') refuse('not_scheduled', `The match is ${event.status}`);
  if (event.startTime.getTime() !== start.getTime()) {
    refuse(
      'start_differs',
      `Our start is ${event.startTime.toISOString()}, not ${start.toISOString()}: check again, or take a source's kickoff (apply_kickoff)`,
      { start: event.startTime.toISOString() },
    );
  }
  if (event.startTime.getTime() < now.getTime() + minLeadMs) {
    refuse('too_late', 'The match starts within minutes or has started');
  }
  const questions = await tx
    .select({ id: scrapeReviewItems.id })
    .from(scrapeReviewItems)
    .where(
      and(
        eq(scrapeReviewItems.status, 'open'),
        eq(scrapeReviewItems.kind, 'kickoff_change'),
        inArray(scrapeReviewItems.subjectKey, [
          event.feedRef,
          `${event.feedRef}${EARLIER_SUBJECT_SUFFIX}`,
        ]),
      ),
    );
  if (questions.length > 0) {
    refuse('kickoff_question', 'A kickoff change waits in the review queue: decide it first');
  }

  const evidence = (
    await loadKickoffEvidence(tx, { eventIds: [eventId], ...kickoffEvidenceOptions(now) })
  ).get(eventId)!;
  const statements = evidence.statements.map((s) => ({ ...s }));
  const current = assessKickoff({
    start: event.startTime,
    now,
    statements,
    person: evidence.person,
  });
  // The key names exactly the statements assessed, without any earlier confirmation.
  const { evidenceKey, reasons } = assessKickoff({
    start: event.startTime,
    now,
    statements,
    person: null,
  });
  if (current.confirmed) {
    return { startTime: event.startTime, already: current.basis, evidenceKey, reasons: [] };
  }
  const against = reasons.filter((r) => !AGENT_CONFIRMABLE_REASONS.has(r));
  if (against.length > 0) {
    refuse(
      'sources_disagree',
      `A source of ours says otherwise (${against.join(', ')}): a person decides`,
      {
        reasons: [...reasons],
      },
    );
  }
  return { startTime: event.startTime, already: null, evidenceKey, reasons: [...reasons] };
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
