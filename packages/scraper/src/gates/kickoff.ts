import { sha256Hex } from '../archive/file-archive';
import {
  DAY_MS,
  KICKOFF_CONFIRM_LEAD_MS,
  KICKOFF_EVIDENCE_WINDOW_MS,
  KICKOFF_STABLE_MS,
  KICKOFF_TOLERANCE_MS,
  LATER_SUPPORT_MAX_MS,
  PAST_START_MOVE_MAX_MS,
  MIN_INDEPENDENT_SOURCES,
  MIN_LEAD_MS,
  MIN_MATCH_DURATION_MS,
  SOURCE_STALE_AFTER_MS,
} from '../constants';
import type { ExistingEvent, FixtureObservation, ResultObservation } from '../types';
import { countIndependent } from './confirmation';
import { instant, isoOrNull, requireNow } from './internal';

/**
 * The options of the database's kickoff evidence read (`loadKickoffEvidence`) that K2 assumes:
 * one definition for the scraper's automatic opening (F7b) and the agent MCP's opening.
 */
export const kickoffEvidenceOptions = (now: Date) => ({
  now,
  minMatchDurationMs: MIN_MATCH_DURATION_MS,
  staleAfterMs: SOURCE_STALE_AFTER_MS,
  evidenceWindowMs: KICKOFF_EVIDENCE_WINDOW_MS,
});

/**
 * Kickoff safety, the pure part (rules K1 to K6, docs/scraper.md 6.1a;
 * docs/scraper-plan/kickoff-safety.md). Prematch betting on a scraped event
 * closes by itself at `start_time` and the event never goes live, so the only
 * exposure is "betting is open and the real kickoff is earlier than our start".
 *
 * Two pure questions are answered here, from the same evidence:
 * - `assessKickoff`: is the kickoff of an event CONFIRMED right now (C1 two
 *   independent upstreams, C2 close and stable on one fresh source, C3 a
 *   person looked), why not, which statements say it starts earlier, and the
 *   evidence key that names exactly what was assessed;
 * - `earlierKickoffAction`: may the scraper close betting (K1)?
 *
 * Fail closed by construction: the action type has no "open"; every doubt (an
 * invalid date, an unknown status, a source not known to be fresh) makes a
 * kickoff less confirmed and never more. Nothing here reads a clock, the
 * database or the network: `now`, the statements and the person's record are
 * inputs (freshness is decided by the caller and arrives as `sourceFresh`).
 */

/** What one source says about the match of an event (docs/scraper.md 6.1a, "statement"). */
export interface KickoffStatement {
  readonly sourceId: string;
  /** Who produces the source's data (independence, as everywhere: `scrape_sources.upstream`). */
  readonly upstream: string;
  readonly kind: 'fixture' | 'result';
  readonly status: FixtureObservation['status'] | ResultObservation['status'];
  /** The kickoff the source gives. May be in the past. */
  readonly kickoff: Date;
  /** When the observation last took its current value (moves on any payload change). */
  readonly changedAt: Date;
  /** The source is healthy, its freshness is known and it is not stale (computed by the loader). */
  readonly sourceFresh: boolean;
}

/** The latest person confirmation of an event (audit `scrape.fixture.kickoff_confirmed`). */
export interface KickoffPersonRecord {
  /** The start the person confirmed; any other start voids the record. */
  readonly startTime: Date;
  readonly confirmedAt: Date;
  readonly evidenceKey: string;
}

export type KickoffBasis = 'C1' | 'C2' | 'C3';

/** Why a kickoff is not confirmed (`kickoff_unconfirmed`, sorted, all that apply). */
export type KickoffReason =
  | 'earlier_kickoff_reported'
  | 'no_statement'
  | 'not_stable'
  | 'result_reported'
  | 'source_not_fresh'
  | 'sources_disagree'
  | 'too_early_for_single_source'
  | 'void_status_reported';

export interface KickoffAssessment {
  readonly confirmed: boolean;
  /** Which confirmation holds (the strongest first: C1, C2, C3), null when not confirmed. */
  readonly basis: KickoffBasis | null;
  /** Empty when confirmed. Acknowledged dissent (C3) is not listed. */
  readonly reasons: readonly KickoffReason[];
  /** The earlier-kickoff statements a person has not acknowledged (K1), in a fixed order. */
  readonly earlier: readonly KickoffStatement[];
  /**
   * H4 (K5v): the postponed, cancelled or abandoned statements of fresh sources a person has not
   * acknowledged, in a fixed order. They close open betting; they never void or change a status.
   */
  readonly voided: readonly KickoffStatement[];
  /** SHA-256 hex of what was assessed: the start and every statement. */
  readonly evidenceKey: string;
}

export interface KickoffAssessmentInput {
  readonly start: Date;
  readonly now: Date;
  /** Candidate statements; those whose kickoff is outside the evidence window are ignored. */
  readonly statements: readonly KickoffStatement[];
  /** The latest person confirmation of the event, or null. */
  readonly person: KickoffPersonRecord | null;
}

const VOID_STATUSES: ReadonlySet<string> = new Set(['postponed', 'cancelled', 'abandoned']);

type Class = 'agreeing' | 'earlier' | 'later' | 'other';

interface Classified {
  readonly statement: KickoffStatement;
  readonly cls: Class;
  /** The statement's kickoff minus the start, null for an invalid kickoff. */
  readonly deltaMs: number | null;
  /** A person confirmed this start at or after the statement took its value. */
  readonly acknowledged: boolean;
}

/** Total order on statements (every field), so results never depend on input order. */
function compareStatements(a: KickoffStatement, b: KickoffStatement): number {
  const keys = (s: KickoffStatement): string[] => [
    s.sourceId,
    s.kind,
    isoOrNull(s.kickoff) ?? '',
    s.status,
    isoOrNull(s.changedAt) ?? '',
    s.upstream,
    s.sourceFresh === true ? '1' : '0',
  ];
  const ka = keys(a);
  const kb = keys(b);
  for (let i = 0; i < ka.length; i++) {
    const x = ka[i]!;
    const y = kb[i]!;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * The evidence key: SHA-256 (hex) of the canonical JSON array
 * `[startISO, statements]`, the statements sorted by source id, kind and
 * kickoff, each `[sourceId, kind, status, kickoffISO, changedAtISO]`. It
 * identifies exactly what a person was shown: an input that is not a valid
 * date is written as null.
 */
export function kickoffEvidenceKey(start: Date, statements: readonly KickoffStatement[]): string {
  const rows = [...statements]
    .sort(compareStatements)
    .map((s) => [s.sourceId, s.kind, s.status, isoOrNull(s.kickoff), isoOrNull(s.changedAt)]);
  return sha256Hex(new TextEncoder().encode(JSON.stringify([isoOrNull(start), rows])));
}

/**
 * Decides whether the kickoff `start` of an event is confirmed at `now`
 * (rules K2 and K3, definitions in docs/scraper.md 6.1a):
 *
 * - statements are the given ones within `KICKOFF_EVIDENCE_WINDOW_MS` of the
 *   start (a statement with an invalid kickoff cannot be placed, so it counts
 *   as dissent);
 * - agreeing: a `scheduled` fixture within `KICKOFF_TOLERANCE_MS` of the start;
 *   every other statement dissents (a result before kickoff contradicts it);
 * - blocking dissent: every dissenting statement but a later scheduled fixture (the
 *   owner's decision D3, 23 Nov 2026: betting closes at the start, before the time
 *   such a statement gives, so it cannot keep betting open past the real kickoff; it
 *   is still named, `sources_disagree`, among the reasons of an unconfirmed kickoff);
 * - supporting (H1, owner, 5 Dec 2026): an agreeing statement, or a later scheduled fixture at
 *   most `LATER_SUPPORT_MAX_MS` after a start that is not date-only (00:00 UTC) and that an
 *   agreeing statement (fresh or not) still states: betting closes at the start, before the time
 *   it gives;
 * - C1: no blocking dissent, and fresh supporting statements from at least
 *   `MIN_INDEPENDENT_SOURCES` independent upstreams;
 * - C2: no blocking dissent, `now >= start - KICKOFF_CONFIRM_LEAD_MS`, and a fresh
 *   supporting statement unchanged for `KICKOFF_STABLE_MS`;
 * - C3: the person's record names this exact start and acknowledges every
 *   blocking dissenting statement (`changedAt <= confirmedAt`).
 *
 * Throws RangeError for an invalid `start` or `now` (programmer errors).
 */
export function assessKickoff(input: KickoffAssessmentInput): KickoffAssessment {
  const startMs = requireNow(input.start);
  const nowMs = requireNow(input.now);
  const person = input.person;
  const personStart = person === null ? null : instant(person.startTime);
  const personAt = person === null ? null : instant(person.confirmedAt);
  const personHolds = personStart === startMs && personAt !== null;

  const classified: Classified[] = [];
  for (const statement of input.statements) {
    const ms = instant(statement.kickoff);
    if (ms !== null && Math.abs(ms - startMs) > KICKOFF_EVIDENCE_WINDOW_MS) continue;
    const changedMs = instant(statement.changedAt);
    classified.push({
      statement,
      cls: ms === null ? 'other' : classOf(statement, ms - startMs),
      deltaMs: ms === null ? null : ms - startMs,
      acknowledged: personHolds && changedMs !== null && changedMs <= personAt,
    });
  }
  classified.sort((a, b) => compareStatements(a.statement, b.statement));

  const statements = classified.map((c) => c.statement);
  const dissent = classified.filter((c) => c.cls !== 'agreeing');
  const unacknowledged = dissent.filter((c) => !c.acknowledged);
  const agreeing = classified.filter((c) => c.cls === 'agreeing');
  // H1: a later scheduled fixture within LATER_SUPPORT_MAX_MS supports the start like an agreeing
  // one (betting closes before the time it gives), while a source still states the start (an
  // agreeing statement, fresh or not: openfootball's static time). A start no source states is
  // moved (F4a) or decided by a person, never confirmed on later times. Not for a date-only start
  // (00:00 UTC): F4e moves that one to the time its sources give, which needs betting closed.
  const laterSupports = agreeing.length > 0 && startMs % DAY_MS !== 0;
  const supporting = classified.filter(
    (c) =>
      c.cls === 'agreeing' ||
      (laterSupports &&
        c.cls === 'later' &&
        c.deltaMs !== null &&
        c.deltaMs <= LATER_SUPPORT_MAX_MS),
  );
  const freshSupporting = supporting.filter((c) => c.statement.sourceFresh === true);
  const earlier = classified.filter((c) => c.cls === 'earlier' && !c.acknowledged);
  const voided = classified.filter(
    (c) =>
      VOID_STATUSES.has(c.statement.status) && c.statement.sourceFresh === true && !c.acknowledged,
  );

  // Independence over the fresh supporting statements, and never more than over all supporting
  // ones: a source cannot widen it through a stale row that names another upstream (fail closed).
  const voices = (list: readonly Classified[]) =>
    list.map((c) => ({ sourceId: c.statement.sourceId, upstream: c.statement.upstream }));
  const independent = Math.min(
    countIndependent(voices(freshSupporting)),
    countIndependent(voices(supporting)),
  );
  // D3: a later scheduled fixture does not block (see above).
  const blocking = dissent.filter((c) => c.cls !== 'later');
  const noDissent = blocking.length === 0;
  const c1 = noDissent && independent >= MIN_INDEPENDENT_SOURCES;
  const close = nowMs >= startMs - KICKOFF_CONFIRM_LEAD_MS;
  const stable = freshSupporting.filter((c) => {
    const changed = instant(c.statement.changedAt);
    return changed !== null && changed <= nowMs - KICKOFF_STABLE_MS;
  });
  const c2 = noDissent && close && stable.length > 0;
  const c3 = personHolds && blocking.every((c) => c.acknowledged);
  const basis: KickoffBasis | null = c1 ? 'C1' : c2 ? 'C2' : c3 ? 'C3' : null;

  const reasons = new Set<KickoffReason>();
  if (basis === null) {
    if (statements.length === 0) reasons.add('no_statement');
    for (const { statement, cls } of unacknowledged) {
      for (const reason of dissentReasons(statement, cls)) reasons.add(reason);
    }
    if (supporting.length > 0) {
      if (freshSupporting.length === 0) reasons.add('source_not_fresh');
      else if (stable.length === 0) reasons.add('not_stable');
      if (independent < MIN_INDEPENDENT_SOURCES && !close) {
        reasons.add('too_early_for_single_source');
      }
    }
  }

  return {
    confirmed: basis !== null,
    basis,
    reasons: [...reasons].sort(),
    earlier: earlier.map((c) => c.statement),
    voided: voided.map((c) => c.statement),
    evidenceKey: kickoffEvidenceKey(input.start, statements),
  };
}

function classOf(statement: KickoffStatement, delta: number): Class {
  const scheduledFixture = statement.kind === 'fixture' && statement.status === 'scheduled';
  if (scheduledFixture && Math.abs(delta) <= KICKOFF_TOLERANCE_MS) return 'agreeing';
  // Earlier-kickoff statement: a scheduled fixture or a finished result before the start (K5: never a void status).
  const reportsMatch =
    scheduledFixture || (statement.kind === 'result' && statement.status === 'finished');
  if (reportsMatch && delta < -KICKOFF_TOLERANCE_MS) return 'earlier';
  if (scheduledFixture && delta > KICKOFF_TOLERANCE_MS) return 'later';
  return 'other';
}

/** The reason codes a dissenting statement gives (a result also reports a void status when it has one). */
function dissentReasons(statement: KickoffStatement, cls: Class): KickoffReason[] {
  const out: KickoffReason[] = [];
  if (statement.kind === 'result') out.push('result_reported');
  if (VOID_STATUSES.has(statement.status)) out.push('void_status_reported');
  if (cls === 'earlier' && statement.kind === 'fixture') out.push('earlier_kickoff_reported');
  else if (cls === 'later' || (cls === 'other' && out.length === 0)) out.push('sources_disagree');
  return out;
}

/** The only thing the scraper may do on its own about a kickoff: close betting (K1). There is no 'open'. */
export type EarlierKickoffAction = 'none' | 'close';

/**
 * Rule K1: close betting when an open, scheduled, unresulted event that has
 * not started has an earlier-kickoff statement nobody acknowledged; rule K5v (H4, owner, 5 Dec
 * 2026): or a postponed, cancelled or abandoned statement of a fresh source nobody acknowledged
 * (closing moves no money; the cancellation stays a person's decision). The
 * decision is `'close'` only for `bettingOpen === true`, so a second pass with
 * the same data changes nothing (K6). Confirmation does not matter (a C1 event
 * whose second source moves earlier is closed too).
 */
export function earlierKickoffAction(
  event: Pick<ExistingEvent, 'status' | 'bettingOpen' | 'startTime' | 'resultedAt' | 'score'>,
  assessment: Pick<KickoffAssessment, 'earlier'> & { readonly voided?: readonly unknown[] },
  now: Date,
): EarlierKickoffAction {
  const nowMs = requireNow(now);
  const startMs = instant(event.startTime);
  if (
    event.bettingOpen === true &&
    event.status === 'scheduled' &&
    event.resultedAt === null &&
    event.score === null &&
    startMs !== null &&
    startMs > nowMs &&
    (assessment.earlier.length > 0 || (assessment.voided?.length ?? 0) > 0)
  ) {
    return 'close';
  }
  return 'none';
}

/** What rule F4d does about a kickoff disagreement (`earliestFreshKickoff`). */
export type KickoffDisagreementAnswer =
  | { readonly action: 'keep' }
  | { readonly action: 'move'; readonly to: Date; readonly upstreams: readonly string[] }
  | { readonly action: 'hold' };

/**
 * Rule F4d (the owner's decision D3, 23 Nov 2026; docs/plans/review-queue-automation.md, step 3):
 * the sources disagree about the kickoff of a scheduled event. Where the earliest kickoff a fresh
 * source gives answers it, no person is asked: betting then closes no later than any fresh source
 * says the match starts, so a wrong source can only close it early.
 *
 * - `keep`: the start already is the earliest fresh kickoff (within KICKOFF_TOLERANCE_MS); K2
 *   decides on opening (a later statement does not block it);
 * - `move`: the earliest fresh kickoff is earlier than the start, and both are later than
 *   `now + MIN_LEAD_MS`; `upstreams` are those of the fresh statements that give it;
 * - `keep` too (H1, owner, 5 Dec 2026): every fresh source gives a time later than the start, at
 *   most LATER_SUPPORT_MAX_MS later, a stale source still states the start (openfootball's static
 *   time), and the start is still ahead and not date-only (00:00 UTC, F4e's): the start stays the
 *   earliest (D3, D2) and K2 counts those statements as support (a start that passed is F4p's);
 * - `hold`: everything else stays with a person: no fresh scheduled statement, any statement that
 *   is not a scheduled fixture (a result, a void status, an invalid date), a fresh source more than
 *   LATER_SUPPORT_MAX_MS later (a later move needs F4a's agreement), a start or a new time too
 *   close.
 *
 * `statements` are K2's (the rows each enabled source listed at its latest successful read, so a
 * row a date-keyed source no longer lists does not count); those outside
 * KICKOFF_EVIDENCE_WINDOW_MS of the start are ignored, as in K2, and so is an earlier or
 * non-scheduled statement that `person`'s confirmation of this start acknowledged (H2: a person
 * took a source's later kickoff, so F4d does not move it back to the placeholder they answered). A stale statement earlier than the
 * answer still keeps betting closed through K1 and K2. Pure; throws RangeError for an invalid
 * `start` or `now`.
 */
export function earliestFreshKickoff(input: {
  readonly start: Date;
  readonly now: Date;
  readonly statements: readonly KickoffStatement[];
  /** The latest person confirmation of the event (K2's), or null. */
  readonly person?: KickoffPersonRecord | null;
}): KickoffDisagreementAnswer {
  const startMs = requireNow(input.start);
  const nowMs = requireNow(input.now);
  const person = input.person ?? null;
  const personStart = person === null ? null : instant(person.startTime);
  const personAt = person === null ? null : instant(person.confirmedAt);
  const fresh: Array<{ ms: number; upstream: string }> = [];
  /** A scheduled statement, fresh or not, gives the start (H1's condition). */
  let stated = false;
  for (const statement of input.statements) {
    const ms = instant(statement.kickoff);
    if (ms !== null && Math.abs(ms - startMs) > KICKOFF_EVIDENCE_WINDOW_MS) continue;
    const scheduled =
      ms !== null && statement.kind === 'fixture' && statement.status === 'scheduled';
    // H2: a statement that would move or hold the start (earlier, or not a scheduled fixture) and
    // that a person's confirmation of this start acknowledged (C3, as K1 reads it) is answered.
    const changedMs = instant(statement.changedAt);
    const acknowledged =
      personStart === startMs && personAt !== null && changedMs !== null && changedMs <= personAt;
    if (acknowledged && !(scheduled && ms >= startMs - KICKOFF_TOLERANCE_MS)) continue;
    if (!scheduled) {
      return { action: 'hold' };
    }
    if (Math.abs(ms - startMs) <= KICKOFF_TOLERANCE_MS) stated = true;
    if (statement.sourceFresh === true) fresh.push({ ms, upstream: statement.upstream });
  }
  if (fresh.length === 0) return { action: 'hold' };
  const earliest = Math.min(...fresh.map((f) => f.ms));
  if (Math.abs(earliest - startMs) <= KICKOFF_TOLERANCE_MS) return { action: 'keep' };
  if (earliest > startMs) {
    const latest = Math.max(...fresh.map((f) => f.ms));
    // A start that passed is never kept: F4p moves it, or a person decides.
    const supports =
      stated &&
      startMs > nowMs &&
      startMs % DAY_MS !== 0 &&
      latest - startMs <= LATER_SUPPORT_MAX_MS;
    return supports ? { action: 'keep' } : { action: 'hold' };
  }
  const lead = nowMs + MIN_LEAD_MS;
  if (startMs <= lead || earliest <= lead) return { action: 'hold' };
  const upstreams = [
    ...new Set(fresh.filter((f) => f.ms - earliest <= KICKOFF_TOLERANCE_MS).map((f) => f.upstream)),
  ].sort();
  return { action: 'move', to: new Date(earliest), upstreams };
}

/**
 * Rule F4p on K2's evidence (H3, owner, 5 Dec 2026), for the disagreement F4d leaves to a person:
 * the start passed without the match starting, and every fresh source's listed statement gives one
 * later time (within KICKOFF_TOLERANCE_MS of each other), later than now + MIN_LEAD_MS and at most
 * PAST_START_MOVE_MAX_MS ahead. The gate's own F4p cannot see it when a date-keyed source keeps its
 * old row (current, no longer listed). Null when any statement in the window is not a scheduled
 * fixture (a result, a void status, an invalid date: a person decides) or no fresh one gives a time.
 * Stale statements do not count, as in F4d. The caller moves only with no bets and betting closed
 * (re-checked under the lock) in an enabled competition. Pure; throws RangeError for an invalid
 * `start` or `now`.
 */
export function pastStartKickoff(input: {
  readonly start: Date;
  readonly now: Date;
  readonly statements: readonly KickoffStatement[];
}): { readonly to: Date; readonly upstreams: readonly string[] } | null {
  const startMs = requireNow(input.start);
  const nowMs = requireNow(input.now);
  if (startMs > nowMs) return null;
  const fresh: Array<{ ms: number; upstream: string }> = [];
  for (const statement of input.statements) {
    const ms = instant(statement.kickoff);
    if (ms !== null && Math.abs(ms - startMs) > KICKOFF_EVIDENCE_WINDOW_MS) continue;
    if (ms === null || statement.kind !== 'fixture' || statement.status !== 'scheduled')
      return null;
    if (statement.sourceFresh === true) fresh.push({ ms, upstream: statement.upstream });
  }
  if (fresh.length === 0) return null;
  const target = Math.min(...fresh.map((f) => f.ms));
  if (Math.max(...fresh.map((f) => f.ms)) - target > KICKOFF_TOLERANCE_MS) return null;
  if (target <= nowMs + MIN_LEAD_MS || target - nowMs > PAST_START_MOVE_MAX_MS) return null;
  return { to: new Date(target), upstreams: [...new Set(fresh.map((f) => f.upstream))].sort() };
}
