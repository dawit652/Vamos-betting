import type { ScrapeReviewKind } from '@vamos/core';
import {
  BOARD_OVERRULED_CONFIRM_MS,
  CUP_CONFIRMED_ON_TIME_MS,
  KICKOFF_TOLERANCE_MS,
  MIN_INDEPENDENT_SOURCES,
  MIN_MATCH_DURATION_MS,
  PER_MATCH_BASIS_UPSTREAMS,
  RESULT_KICKOFF_SHIFT_MAX_MS,
  RESULT_SUPPORTER_UPSTREAM,
  SINGLE_SOURCE_CONFIRM_MS,
  SINGLE_SOURCE_RESULT_UPSTREAMS,
  SUPPORTED_BOARD_UPSTREAMS,
  UNVERIFIED_AFTER_MS,
} from '../constants';
import type {
  CompetitionPolicy,
  ExistingEvent,
  ResolvedObservation,
  ResultObservation,
  Score,
} from '../types';
import {
  type ConsensusVoice,
  scoreContradicts,
  countIndependent,
  effectiveConfirmMs,
  fullTimeKey,
  halfTimeKey,
  stableSinceMs,
  upstreamKey,
  upstreamsOf,
} from './confirmation';
import {
  canonicalEntries,
  eventProblem,
  iso,
  isoOrNull,
  listOf,
  observationProblem,
  observationSummary,
  requireNow,
  samePairing,
  sortedUnique,
} from './internal';
import {
  type GateFinding,
  type GateHold,
  type GateJson,
  type GatePayload,
  holdFrom,
} from './review';

/**
 * Result rules R1–R11 (docs/scraper.md 6.2): whether the result observations
 * of one fixture may settle its event.
 *
 * Fail closed by construction:
 * - the only status a decision can carry is 'finished' (ResultApply.status);
 *   there is no cancel, void or abandon action, so R7 can only ever become a
 *   `cancellation_proposed` item, and a correction (R8) only `result_correction`;
 * - an invalid event row or observation is a `result_conflict` hold, never an
 *   exception and never ignored;
 * - observations about another pairing are ignored (they are not this fixture,
 *   so they can neither vote nor dissent), everything else of the pairing counts;
 * - missing data (no observation, a source that has not caught up) is silence:
 *   it can delay a result, never produce one.
 *
 * Readings chosen where the spec leaves room (each the safer one):
 * - dissent (R3) is judged over EVERY finished observation whatever its basis;
 *   a half-time difference is dissent only when the event needs half time;
 * - R4 waits until EVERY observation of the fixture (not only the agreeing
 *   ones) has been unchanged for the delay;
 * - a non-regular-time score (R10) also turns automatic application into a
 *   `result_ready` confirmation for a person;
 * - an observation whose kickoff differs from the event's start by more than
 *   KICKOFF_TOLERANCE_MS blocks the result (pending reschedule, wrong match), unless every
 *   observation agrees on one other kickoff and settling on it is safe (R1b, `resultKickoffMove`);
 * - R8 also flags a void status observed after a finished result;
 * - a result is applied without a person only when the policy has `autoResults`
 *   on AND is `enabled` (switching a competition off is the kill switch, S4) AND is
 *   not an `extraTime` competition, unless every finished score comes from an upstream
 *   that reads the basis of each match (R5a, PER_MATCH_BASIS_UPSTREAMS: API-Football,
 *   football-data.org; owner, 3 Dec 2026); otherwise the agreed score goes to a person
 *   as `result_ready`;
 * - R6a (owner's decision, 2 Dec 2026): a final score from ONE upstream is applied
 *   without a person only when that upstream may decide alone
 *   (SINGLE_SOURCE_RESULT_UPSTREAMS: API-Football), the policy is automatic as above,
 *   there is no finding at all, every finished observation is in regular time (an
 *   API-Football FT, or the 90-minute score of an AET / PEN that adds up: apifootball.ts), the
 *   half time is there when the event needs it, and every observation of the fixture
 *   has stood SINGLE_SOURCE_CONFIRM_MS (never less than the R4 wait, so one source is
 *   never quicker than two). Anything else keeps R6: the waiting time, then a person.
 * - R27 (owner, 18 Dec 2026: "mr-p should settle results for matches it priced, api football is
 *   main supporter for results"), for a supported board (SUPPORTED_BOARD_UPSTREAMS: mr-p) beside
 *   API-Football (RESULT_SUPPORTER_UPSTREAM):
 *   - the board's score differing from API-Football's regular-time score, every other source
 *     agreeing with API-Football, is overruled: API-Football's score is applied once its
 *     observations have stood BOARD_OVERRULED_CONFIRM_MS (every other the R4 wait), with nothing
 *     else against it and the policy automatic (`ResultApply.overruled` names the board's scores,
 *     for the owner's alert); never the board's over API-Football's. Not automatic, or anything
 *     else against it: the R3 conflict, as before;
 *   - the board's score of another basis beside API-Football's regular-time score never votes nor
 *     raises R10: after extra time it is not compared at all, of an unknown basis it is weighed as
 *     above;
 *   - in a competition with extra time the board's regular-time score votes (R5a) when it was
 *     confirmed on time: first seen within CUP_CONFIRMED_ON_TIME_MS of the kickoff;
 *   - with an API-Football result at the event's start, a board's other kickoff is the board's
 *     error: it is no R1 finding;
 *   - R8: once the applied score is API-Football's regular-time one, the board's other score is no
 *     correction.
 */

/** R9: the event's exposure, copied into review items that ask for a result decision. */
export interface ResultExposure {
  readonly openBets: number;
  /** Total stake of the open bets, santim. */
  readonly totalStake: bigint;
  /**
   * A jackpot round depends on the event (R1b; R23: a round still taking entries or with an entry
   * open); absent means unknown, never "no".
   */
  readonly inJackpot?: boolean;
}

export interface ResultGateInput {
  /** The scraped event the fixture matched (rule F3). */
  readonly event: ExistingEvent;
  /** The current result observations of the fixture, from all enabled sources. */
  readonly observations: readonly ResolvedObservation<ResultObservation>[];
  /** Policy of the event's competition (a policy of another competition is a programmer error). */
  readonly policy: CompetitionPolicy;
  readonly now: Date;
  /** Configured R4 wait (DEFAULT_RESULT_CONFIRM_MS unless configured); raised to MIN_RESULT_CONFIRM_MS. */
  readonly confirmMs: number;
  /** null when unknown; the items then carry `exposure: null`. */
  readonly exposure: ResultExposure | null;
}

/** Settle the event as finished with this score (resultEvent). */
export interface ResultApply {
  readonly action: 'apply';
  readonly eventId: string;
  readonly feedRef: string;
  /** The only status the gates can apply. */
  readonly status: 'finished';
  readonly score: Score;
  /** The independent upstreams that agreed (normalised, sorted). */
  readonly upstreams: readonly string[];
  /** The sources whose observations voted (sorted). */
  readonly sources: readonly string[];
  /** The R4 wait that was satisfied. */
  readonly confirmMs: number;
  /**
   * R1b: the kickoff every source gave instead of the event's start, when the gate settles on it.
   * When nothing was at stake the caller re-checks that under the event's lock before applying.
   */
  readonly kickoffMovedTo?: Date;
  /**
   * R27: the supported boards' scores that API-Football's overruled (the caller tells the owner);
   * absent when none was.
   */
  readonly overruled?: readonly BoardOverruled[];
}

/** R27: a supported board's score that API-Football's overruled. */
export interface BoardOverruled {
  readonly sourceId: string;
  /** Normalised (upstreamKey). */
  readonly upstream: string;
  readonly score: Score;
}

export type ResultWaitReason =
  /** R1: kickoff + MIN_MATCH_DURATION_MS not reached. */
  | 'match_not_over'
  /** R4: an observation changed within the confirmation delay. */
  | 'not_stable'
  /** R6: one upstream so far; a person is asked once UNVERIFIED_AFTER_MS has passed. */
  | 'single_source'
  /** The event needs the half-time score and no source gave one with a final score. */
  | 'half_time_missing';

/** Nothing to do yet; decide again at `until` (or on the next scheduled pass). */
export interface ResultWait {
  readonly action: 'wait';
  readonly until: Date;
  readonly reason: ResultWaitReason;
}

export interface ResultNone {
  readonly action: 'none';
  readonly reason: 'no_observations' | 'already_resulted' | 'not_eligible';
}

export type ResultDecision = ResultApply | GateHold | ResultWait | ResultNone;

const VOID_STATUSES: ReadonlySet<string> = new Set(['cancelled', 'abandoned', 'postponed']);
const SETTLED_EVENT_STATUSES: ReadonlySet<string> = new Set([
  'finished',
  'cancelled',
  'abandoned',
  'postponed',
]);
/** Items that ask a person for a result decision carry the exposure (R9). */
const EXPOSURE_KINDS: ReadonlySet<ScrapeReviewKind> = new Set([
  'result_ready',
  'result_unverified',
  'result_conflict',
  'result_correction',
  'cancellation_proposed',
]);

type ResultObs = ResolvedObservation<ResultObservation>;

/**
 * Rule R1b (G5, 4 Dec 2026): every result observation of the match agrees (within
 * KICKOFF_TOLERANCE_MS) on a kickoff other than the event's start, at most
 * RESULT_KICKOFF_SHIFT_MAX_MS away, and settling on it is safe. Betting on a scraped event closes at
 * its start, so when the real kickoff is LATER every bet was placed before it: safe once
 * MIN_INDEPENDENT_SOURCES independent upstreams give it (it is the same match), or with nothing at
 * stake. When it is EARLIER only an event with nothing at stake is safe (bets taken after the real
 * kickoff would settle). Nothing at stake: no open bet (online or shop ticket) and, known for sure,
 * no jackpot round depending on it (R23; a jackpot settles from the result too). Returns the real
 * kickoff, or null when the mismatch stays a question for a person (R1). With nothing at stake the
 * result only completes the record; the caller re-checks that under the event's lock
 * (`ResultApply.kickoffMovedTo`).
 */
export function resultKickoffMove(
  observations: readonly {
    readonly obs: { readonly kickoff: Date; readonly sourceId: string };
    readonly upstream: string;
  }[],
  start: Date,
  exposure: { readonly openBets: number; readonly inJackpot?: boolean } | null,
): number | null {
  const startMs = start.getTime();
  const kickoffs = observations.map((o) => o.obs.kickoff.getTime());
  if (kickoffs.length === 0 || kickoffs.some((ms) => !Number.isFinite(ms))) return null;
  const earliest = Math.min(...kickoffs);
  if (Math.max(...kickoffs) - earliest > KICKOFF_TOLERANCE_MS) return null;
  const shift = earliest - startMs;
  if (Math.abs(shift) <= KICKOFF_TOLERANCE_MS || Math.abs(shift) > RESULT_KICKOFF_SHIFT_MAX_MS) {
    return null;
  }
  // Nothing at stake: no open bet (online or shop ticket) and no jackpot round depending on it
  // (R23); unknown is not nothing.
  const nothingAtStake =
    exposure !== null && exposure.openBets === 0 && exposure.inJackpot === false;
  if (nothingAtStake) return earliest;
  if (shift < 0) return null;
  const voices = observations.map((o) => ({ sourceId: o.obs.sourceId, upstream: o.upstream }));
  return countIndependent(voices) >= MIN_INDEPENDENT_SOURCES ? earliest : null;
}

/** Decides R1–R11 for one event. Pure; throws only for programmer errors (bad `now`, `confirmMs`, policy). */
export function decideResult(input: ResultGateInput): ResultDecision {
  const nowMs = requireNow(input.now);
  const confirmMs = effectiveConfirmMs(input.confirmMs);
  const { event, policy } = input;
  const subjectKey = eventSubjectKey(event);
  const exposure = exposureJson(input.exposure);
  const hold = (
    findings: GateFinding[],
    observations: readonly ResultObs[],
    extra: GatePayload = {},
  ) =>
    holdFrom(subjectKey, findings, (kind) => ({
      eventId: typeof event?.eventId === 'string' ? event.eventId : null,
      feedRef: typeof event?.feedRef === 'string' ? event.feedRef : null,
      ...(EXPOSURE_KINDS.has(kind) ? { exposure } : {}),
      observations: canonicalEntries(observations.map(observationSummary)),
      // A dispute item always says what the event was resulted with (nothing yet for a conflict).
      ...(kind === 'result_conflict' ? { appliedScore: null } : {}),
      ...extra,
    }));

  const badEvent = eventProblem(event);
  if (badEvent !== null) {
    return hold(
      [{ kind: 'result_conflict', rule: 'R1', reason: 'invalid_event', detail: badEvent }],
      [],
    );
  }
  if (policy?.competitionId !== event.competitionId) {
    throw new RangeError(
      `policy of competition ${String(policy?.competitionId)} given for an event of ${event.competitionId}`,
    );
  }

  const mine = listOf(input.observations).filter((o) => samePairing(o?.names, event));
  const resulted =
    event.resultedAt !== null || event.score !== null || SETTLED_EVENT_STATUSES.has(event.status);
  if (mine.length === 0)
    return { action: 'none', reason: resulted ? 'already_resulted' : 'no_observations' };

  const invalid = mine.flatMap((o) => {
    const problem = observationProblem(o, 'result');
    return problem === null ? [] : [{ problem, observation: observationSummary(o) }];
  });
  if (invalid.length > 0) {
    return hold(
      [
        {
          kind: 'result_conflict',
          rule: 'R2',
          reason: 'invalid_observation',
          detail: canonicalEntries(invalid),
        },
      ],
      mine,
    );
  }

  if (resulted) return decideCorrection(event, mine, hold);
  // R1: scraped events never go live; anything but 'scheduled' is not ours to result.
  if (event.status !== 'scheduled') return { action: 'none', reason: 'not_eligible' };

  const startMs = event.startTime.getTime();
  const needsHalfTime = event.needsHalfTimeScore;
  const findings: GateFinding[] = [];
  // R27: with API-Football's result at the event's start, a supported board's other kickoff is the
  // board's error (owner, 18 Dec 2026: the boards' kickoffs are sometimes wrong).
  const supporterAtStart = mine.some(
    (o) => isSupporter(o) && Math.abs(o.obs.kickoff.getTime() - startMs) <= KICKOFF_TOLERANCE_MS,
  );
  const timed = supporterAtStart ? mine.filter((o) => !isSupportedBoard(o)) : mine;
  // R1b (G5): the sources agree on another kickoff and settling on it is safe.
  const movedTo = resultKickoffMove(timed, event.startTime, input.exposure);
  const voids = mine.filter((o) => VOID_STATUSES.has(o.obs.status));
  const finished = mine.filter((o) => o.obs.status === 'finished');
  // R27: beside API-Football's regular-time score, a supported board's score of another basis never
  // votes nor raises R10; after extra time it is not compared at all.
  const supporters = finished.filter((o) => isSupporter(o) && o.obs.scoreBasis === 'regular_time');
  const boardAside =
    supporters.length === 0
      ? []
      : finished.filter((o) => isSupportedBoard(o) && o.obs.scoreBasis !== 'regular_time');
  const compared = finished.filter(
    (o) => !(boardAside.includes(o) && o.obs.scoreBasis === 'includes_extra_time'),
  );
  const nonRegular = finished.filter(
    (o) => o.obs.scoreBasis !== 'regular_time' && !boardAside.includes(o),
  );
  const mismatched =
    movedTo !== null
      ? []
      : timed.filter((o) => Math.abs(o.obs.kickoff.getTime() - startMs) > KICKOFF_TOLERANCE_MS);
  const basisFinding = (): void => {
    if (nonRegular.length === 0) return;
    findings.push({
      kind: 'score_basis_unknown',
      rule: 'R10',
      reason: 'score_basis_not_regular_time',
      detail: sortedUnique(nonRegular.map((o) => `${o.obs.sourceId}:${o.obs.scoreBasis}`)),
    });
  };
  const kickoffFinding = (): void => {
    if (mismatched.length === 0) return;
    findings.push({
      kind: 'result_conflict',
      rule: 'R1',
      reason: 'kickoff_mismatch',
      detail: {
        eventStart: iso(startMs),
        sources: sortedUnique(mismatched.map((o) => o.obs.sourceId)),
      },
    });
  };

  // R7 (and R3): a void status is never applied; it is raised at once, even
  // before the match could have ended, because it is time-critical for traders.
  if (voids.length > 0) {
    findings.push({
      kind: 'cancellation_proposed',
      rule: 'R7',
      reason: 'void_status_reported',
      detail: sortedUnique(voids.map((o) => `${o.obs.sourceId}:${o.obs.status}`)),
    });
    if (finished.length > 0) {
      findings.push({ kind: 'result_conflict', rule: 'R3', reason: 'status_disagreement' });
    }
    kickoffFinding();
    basisFinding();
    return hold(findings, mine);
  }

  // R1: no result before the earliest possible end of the match.
  const earliestEndMs = Math.max(startMs, movedTo ?? startMs) + MIN_MATCH_DURATION_MS;
  if (nowMs < earliestEndMs) {
    return { action: 'wait', until: new Date(earliestEndMs), reason: 'match_not_over' };
  }

  // R3: every finished observation (any basis; R27: but a supported board's score after extra time
  // beside API-Football's regular-time score) must show the same score.
  kickoffFinding();
  const fullTimes = sortedUnique(compared.map((o) => fullTimeKey(o.obs.score as Score)));
  const halfTimes = needsHalfTime ? sortedUnique(compared.flatMap(halfTimeOf)) : [];
  // R27: the only dissent is a supported board's against API-Football's regular-time score.
  const overruled =
    fullTimes.length > 1 || halfTimes.length > 1
      ? overruledBoards(compared, supporters, needsHalfTime)
      : [];

  // R2: votes come only from finished, regular-time scores. The full time needs
  // MIN_INDEPENDENT_SOURCES independent upstreams; when the event needs the half time, at least
  // one of those voters must give it, and every voter that gives it agrees (R3 above). A source
  // without a half time is silence on it, as it is for dissent (scoreContradicts). A board's score
  // that API-Football overrules (R27) never votes.
  const regular = finished.filter(
    (o) => o.obs.scoreBasis === 'regular_time' && !overruled.includes(o),
  );
  // R5a (owner, 3 Dec 2026): in an extra-time competition, once an upstream that reads the basis
  // of each match (PER_MATCH_BASIS_UPSTREAMS) gave a regular-time score, only such scores vote.
  // The others still count for dissent (R3) and their basis (R10) above, and must stand the R4
  // wait; a source whose basis is one setting for every match never decides such a match. R27: a
  // supported board's regular-time score (every goal listed, none after the 90th minute) votes when
  // it was confirmed on time.
  const readsEachMatch = (o: (typeof regular)[number]): boolean =>
    PER_MATCH_BASIS_UPSTREAMS.has(upstreamKey(o.upstream)) || confirmedOnTime(o, startMs);
  const perMatchVoting = policy.extraTime === true && regular.some(readsEachMatch);
  const voters = perMatchVoting ? regular.filter(readsEachMatch) : regular;
  const voices = voters.map((o) => ({ sourceId: o.obs.sourceId, upstream: o.upstream }));
  const independent = countIndependent(voices);
  const agreed = agreedScore(voters, needsHalfTime);
  const halfTimeReady = !needsHalfTime || (agreed !== null && agreed.htHome !== null);

  // R5: automatic only with auto_results, the policy switched on (the kill switch, S4),
  // no basis doubt (R10) and no extra-time competition (a wrongly configured source could
  // pass an extra-time score off as regular time), unless only per-match bases vote (R5a).
  const automatic =
    policy.autoResults === true &&
    policy.enabled === true &&
    (policy.extraTime !== true || perMatchVoting);

  // R27: API-Football's score over the board's, once it has stood BOARD_OVERRULED_CONFIRM_MS (every
  // other observation the R4 wait), with nothing else against it. Otherwise the dissent below.
  if (
    overruled.length > 0 &&
    automatic &&
    findings.length === 0 &&
    nonRegular.length === 0 &&
    agreed !== null &&
    halfTimeReady &&
    voters.some(isSupporter)
  ) {
    const standMs = Math.max(BOARD_OVERRULED_CONFIRM_MS, confirmMs);
    const standsAtMs = Math.max(
      ...mine.map((o) => stableSinceMs(o) + (isSupporter(o) ? standMs : confirmMs)),
    );
    if (standsAtMs > nowMs) {
      return { action: 'wait', until: new Date(standsAtMs), reason: 'not_stable' };
    }
    return {
      action: 'apply',
      eventId: event.eventId,
      feedRef: event.feedRef,
      status: 'finished',
      score: agreed,
      upstreams: upstreamsOf(voices),
      sources: sortedUnique(voters.map((o) => o.obs.sourceId)),
      confirmMs: standMs,
      ...(movedTo === null ? {} : { kickoffMovedTo: new Date(movedTo) }),
      overruled: overruledJson(overruled),
    };
  }

  if (fullTimes.length > 1) {
    findings.push({
      kind: 'result_conflict',
      rule: 'R3',
      reason: 'score_disagreement',
      detail: fullTimes,
    });
  }
  if (halfTimes.length > 1) {
    findings.push({
      kind: 'result_conflict',
      rule: 'R3',
      reason: 'half_time_disagreement',
      detail: halfTimes,
    });
  }
  basisFinding();
  if (findings.some((f) => f.kind === 'result_conflict')) return hold(findings, mine);

  if (independent >= MIN_INDEPENDENT_SOURCES && agreed !== null && halfTimeReady) {
    // R4: every observation of the fixture unchanged for the delay.
    const latestChangeMs = Math.max(...mine.map(stableSinceMs));
    if (latestChangeMs + confirmMs > nowMs) {
      if (findings.length > 0) return hold(findings, mine);
      return { action: 'wait', until: new Date(latestChangeMs + confirmMs), reason: 'not_stable' };
    }
    const upstreams = upstreamsOf(voices);
    const sources = sortedUnique(voters.map((o) => o.obs.sourceId));
    if (automatic && findings.length === 0) {
      return {
        action: 'apply',
        eventId: event.eventId,
        feedRef: event.feedRef,
        status: 'finished',
        score: agreed,
        upstreams,
        sources,
        confirmMs,
        ...(movedTo === null ? {} : { kickoffMovedTo: new Date(movedTo) }),
      };
    }
    findings.push({
      kind: 'result_ready',
      rule: 'R5',
      reason:
        !automatic && policy.autoResults === true
          ? 'policy_requires_person'
          : 'confirmed_by_sources',
    });
    return hold(findings, mine, {
      score: scoreJson(agreed),
      upstreams,
      sources: votesJson(voters),
      confirmMs,
    });
  }

  if (regular.length > 0) {
    // R6a: one upstream that may decide alone, with nothing against it (see the header).
    const alone = soleTrustedUpstream(voices);
    if (
      alone !== null &&
      automatic &&
      findings.length === 0 &&
      nonRegular.length === 0 &&
      agreed !== null &&
      halfTimeReady
    ) {
      const standMs = Math.max(SINGLE_SOURCE_CONFIRM_MS, confirmMs);
      // The deciding upstream's scores stand R6a's wait; every other observation of the match
      // (an agreeing score that does not vote, R5a, or a source not caught up) the R4 wait.
      const voting = new Set(voters);
      const standsAtMs = Math.max(
        ...mine.map((o) => stableSinceMs(o) + (voting.has(o) ? standMs : confirmMs)),
      );
      if (standsAtMs > nowMs) {
        return { action: 'wait', until: new Date(standsAtMs), reason: 'single_source' };
      }
      return {
        action: 'apply',
        eventId: event.eventId,
        feedRef: event.feedRef,
        status: 'finished',
        score: agreed,
        upstreams: [alone],
        sources: sortedUnique(voters.map((o) => o.obs.sourceId)),
        confirmMs: standMs,
        ...(movedTo === null ? {} : { kickoffMovedTo: new Date(movedTo) }),
      };
    }
    // R6: one upstream (or no usable half time) after the waiting time goes to a person.
    const unverifiedAtMs = earliestEndMs + UNVERIFIED_AFTER_MS;
    const reason: ResultWaitReason = halfTimeReady ? 'single_source' : 'half_time_missing';
    if (nowMs >= unverifiedAtMs) {
      findings.push({ kind: 'result_unverified', rule: 'R6', reason });
      const candidate = agreedScore(voters, needsHalfTime);
      return hold(findings, mine, {
        score: candidate === null ? null : scoreJson(candidate),
        upstreams: upstreamsOf(
          regular.map((o) => ({ sourceId: o.obs.sourceId, upstream: o.upstream })),
        ),
        sources: votesJson(regular),
      });
    }
    if (findings.length > 0) return hold(findings, mine);
    return { action: 'wait', until: new Date(unverifiedAtMs), reason };
  }

  // Only scores of another basis remain: they never vote (R10), a person looks.
  if (findings.length === 0) {
    findings.push({ kind: 'score_basis_unknown', rule: 'R10', reason: 'no_regular_time_score' });
  }
  return hold(findings, mine);
}

/** R27: an observation of API-Football, the supporter of the boards' results. */
function isSupporter(o: ResultObs): boolean {
  return upstreamKey(o.upstream) === RESULT_SUPPORTER_UPSTREAM;
}

/** R27: an observation of a board whose results API-Football supports (mr-p). */
function isSupportedBoard(o: ResultObs): boolean {
  return SUPPORTED_BOARD_UPSTREAMS.has(upstreamKey(o.upstream));
}

/** The half-time score of a finished observation as text, none when it gives none. */
function halfTimeOf(o: ResultObs): string[] {
  const ht = halfTimeKey(o.obs.score as Score);
  return ht === null ? [] : [ht];
}

/**
 * R27: a supported board's regular-time score of a cup match votes (R5a) when it was confirmed on
 * time: first seen (and unchanged since) within CUP_CONFIRMED_ON_TIME_MS of the kickoff, the earlier
 * of the event's start and the board's. Extra time cannot be over by then.
 */
function confirmedOnTime(o: ResultObs, startMs: number): boolean {
  if (!isSupportedBoard(o)) return false;
  const kickoffMs = Math.min(startMs, o.obs.kickoff.getTime());
  return stableSinceMs(o) <= kickoffMs + CUP_CONFIRMED_ON_TIME_MS;
}

/**
 * R27: the supported boards' finished scores that disagree with API-Football's regular-time score
 * when every other compared score agrees with it (one full time; one half time where the event
 * needs it). Empty without API-Football's score, or when any other source dissents too: then it is
 * the R3 conflict, as before.
 */
function overruledBoards(
  compared: readonly ResultObs[],
  supporters: readonly ResultObs[],
  needsHalfTime: boolean,
): ResultObs[] {
  if (supporters.length === 0) return [];
  const others = compared.filter((o) => !isSupportedBoard(o));
  const fullTimes = sortedUnique(others.map((o) => fullTimeKey(o.obs.score as Score)));
  const halfTimes = needsHalfTime ? sortedUnique(others.flatMap(halfTimeOf)) : [];
  if (fullTimes.length !== 1 || halfTimes.length > 1) return [];
  const [fullTime] = fullTimes;
  const [halfTime] = halfTimes;
  return compared.filter((o) => {
    if (!isSupportedBoard(o)) return false;
    const score = o.obs.score as Score;
    if (fullTimeKey(score) !== fullTime) return true;
    const ht = needsHalfTime ? halfTimeKey(score) : null;
    return ht !== null && halfTime !== undefined && ht !== halfTime;
  });
}

/** The overruled scores as `ResultApply.overruled`: one per source and score, sorted. */
function overruledJson(overruled: readonly ResultObs[]): BoardOverruled[] {
  const out = new Map<string, BoardOverruled>();
  for (const o of overruled) {
    const score = o.obs.score as Score;
    const key = `${o.obs.sourceId}|${fullTimeKey(score)}|${halfTimeKey(score) ?? ''}`;
    out.set(key, { sourceId: o.obs.sourceId, upstream: upstreamKey(o.upstream), score });
  }
  return [...out.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v);
}

/** R8 / R11 for an event that already has a result: flag differences, never apply. */
function decideCorrection(
  event: ExistingEvent,
  mine: readonly ResultObs[],
  hold: (
    findings: GateFinding[],
    observations: readonly ResultObs[],
    extra?: GatePayload,
  ) => GateHold,
): ResultDecision {
  const applied = event.score;
  // R27: once the applied score is API-Football's regular-time one, a supported board's other score
  // (or state) is no correction: API-Football decides.
  const supported =
    applied !== null &&
    mine.some(
      (o) =>
        isSupporter(o) &&
        o.obs.status === 'finished' &&
        o.obs.scoreBasis === 'regular_time' &&
        !scoreContradicts(applied, o.obs.score as Score, event.needsHalfTimeScore),
    );
  const differing = mine.filter((o) => {
    if (supported && isSupportedBoard(o)) return false;
    if (o.obs.status === 'finished') {
      return (
        applied === null ||
        scoreContradicts(applied, o.obs.score as Score, event.needsHalfTimeScore)
      );
    }
    // A void status after a finished result would reverse payouts too.
    return applied !== null || event.status === 'finished';
  });
  if (differing.length === 0) return { action: 'none', reason: 'already_resulted' };
  return hold(
    [{ kind: 'result_correction', rule: 'R8', reason: 'differs_from_applied_result' }],
    mine,
    {
      appliedStatus: event.status,
      appliedScore: applied === null ? null : scoreJson(applied),
      resultedAt: event.resultedAt === null ? null : iso(event.resultedAt.getTime()),
      differing: canonicalEntries(differing.map(observationSummary)),
    },
  );
}

/**
 * The score to apply: the voters' full time (identical once dissent is ruled
 * out) and the half time of the voters that give one, when those all give the
 * same (always the case once dissent is ruled out, R3), else no half time.
 */
function agreedScore(voters: readonly ResultObs[], needsHalfTime: boolean): Score | null {
  const first = voters[0]?.obs.score;
  if (first === undefined || first === null) return null;
  const fullTimes = new Set(voters.map((o) => fullTimeKey(o.obs.score as Score)));
  if (fullTimes.size !== 1) return null;
  const scores = voters.map((o) => o.obs.score as Score);
  // Needed: the half time of the voters that give one (a voter without one is silent on it).
  // Not needed: kept only when every voter gives the same one, as nothing is settled on it.
  const withHalfTime = needsHalfTime ? scores.filter((sc) => halfTimeKey(sc) !== null) : scores;
  const halfTimes = new Set(withHalfTime.map((sc) => halfTimeKey(sc)));
  const only = withHalfTime[0];
  const witness =
    halfTimes.size === 1 && only !== undefined && halfTimeKey(only) !== null ? only : undefined;
  return {
    home: first.home,
    away: first.away,
    htHome: witness ? witness.htHome : null,
    htAway: witness ? witness.htAway : null,
  };
}

function eventSubjectKey(event: ExistingEvent): string {
  if (typeof event?.feedRef === 'string' && event.feedRef.trim().length > 0) return event.feedRef;
  return `event|${String(event?.eventId)}`;
}

/** The sources behind a proposed score, as the back office reads them (`SourceVote`): who, and since when. */
function votesJson(voters: readonly ResultObs[]): GateJson {
  return canonicalEntries(
    voters.map((o) => ({
      sourceId: o.obs.sourceId,
      upstream: o.upstream,
      changedAt: isoOrNull(o.changedAt),
    })),
  );
}

function scoreJson(score: Score): GateJson {
  return { home: score.home, away: score.away, htHome: score.htHome, htAway: score.htAway };
}

/** Exposure as JSON: bet count and total stake as a decimal string of santim (R9). */
function exposureJson(exposure: ResultExposure | null): GateJson {
  if (exposure === null || typeof exposure !== 'object') return null;
  const { openBets, totalStake } = exposure;
  if (!Number.isSafeInteger(openBets) || openBets < 0) return null;
  if (typeof totalStake !== 'bigint' || totalStake < 0n) return null;
  return { openBets, totalStake: totalStake.toString() };
}

/**
 * R6a: the one upstream behind every vote when it may decide alone (normalised), else null: no
 * votes, votes from two or more independent upstreams, or an upstream not on the list.
 */
function soleTrustedUpstream(voices: readonly ConsensusVoice[]): string | null {
  if (voices.length === 0 || countIndependent(voices) !== 1) return null;
  const keys = new Set(voices.map((v) => upstreamKey(v.upstream)));
  if (keys.size !== 1) return null;
  const [key] = [...keys];
  return key !== undefined && SINGLE_SOURCE_RESULT_UPSTREAMS.has(key) ? key : null;
}
