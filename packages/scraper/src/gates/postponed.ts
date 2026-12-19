import { HOUR_MS, KICKOFF_TOLERANCE_MS } from '../constants';
import type { ResultObservation } from '../types';
import { upstreamKey } from './confirmation';
import { instant, requireNow } from './internal';
import type { KickoffPersonRecord, KickoffStatement } from './kickoff';

/**
 * Rule R26 (owner, 18 Dec 2026: "postponed matches will be removed after 5 hours on placed bets";
 * docs/scraper.md R26): a match that a trusted source still reports postponed this long after our
 * kickoff, and that has not started, is resulted `postponed`: every market void, the legs on it count
 * as odds 1.00 and every bet settles on its other legs. With or without bets. The only exception to
 * "a gate never voids" (gates/index.ts). Pure: no I/O, no clock.
 */
export const POSTPONED_VOID_AFTER_MS = 5 * HOUR_MS;

/** The upstreams (upstreamKey) whose `postponed` report counts: API-Football (status PST). */
export const POSTPONED_REPORT_UPSTREAMS: ReadonlySet<string> = new Set(['api-sports']);
/** The boards (R17's upstreams: pissbett1, mr-p; meribets, mr-r): a postponed or cancelled state counts. */
export const POSTPONED_BOARD_UPSTREAMS: ReadonlySet<string> = new Set(['pissbett', 'meribets']);

/** Statuses that say the match was played, or began (abandoned): never voided as postponed. */
const PLAYED: ReadonlySet<string> = new Set(['finished', 'abandoned']);

export type PostponedVoidDecision =
  /** Result the event `postponed` now; `reports` are the statements that say so. */
  | { action: 'void'; reports: readonly KickoffStatement[] }
  /** A trusted source says postponed: nothing before `until` (kickoff + POSTPONED_VOID_AFTER_MS). */
  | { action: 'wait'; until: Date; reports: readonly KickoffStatement[] }
  | {
      action: 'none';
      reason:
        | 'not_eligible' // not a scheduled event without a result, or no valid start
        | 'no_report' // no fresh trusted source reports it postponed (absence never counts)
        | 'played' // a source reports it finished or abandoned: a person decides (R3, R7)
        | 'contradicted'; // the reporting upstream also lists the match as on at our kickoff or earlier
    };

/** The event as R26 reads it (an ExistingEvent, or the kickoff evidence's event facts). */
export interface PostponedVoidEvent {
  startTime: Date;
  /** events.status: only `scheduled` qualifies. */
  status: string;
  resultedAt: Date | null;
  /** The score it was resulted with; null without one. */
  score: object | null;
}

export interface PostponedVoidInput {
  event: PostponedVoidEvent;
  now: Date;
  /**
   * The statements about the match (docs/scraper.md 6.1a: listed rows of enabled sources, fixture
   * and result, as `loadKickoffEvidence` reads them), each with its source's freshness.
   */
  statements: readonly KickoffStatement[];
  /** The latest person confirmation of the event's kickoff: a statement it acknowledges does not count. */
  person: KickoffPersonRecord | null;
  /** The status of every current result observation of the match, listed or not (the result gate's). */
  resultStatuses: readonly ResultObservation['status'][];
}

/** A statement of a trusted source saying the match is postponed (a board's cancelled state too). */
function trustedReport(statement: KickoffStatement): boolean {
  const key = upstreamKey(statement.upstream);
  if (POSTPONED_REPORT_UPSTREAMS.has(key)) return statement.status === 'postponed';
  if (POSTPONED_BOARD_UPSTREAMS.has(key)) {
    return statement.status === 'postponed' || statement.status === 'cancelled';
  }
  return false;
}

/**
 * R26 for one of our events (feed_provider `scraped`):
 *
 * - only a `scheduled` event without a result (scraped events never go live, R1);
 * - any source reporting the match finished or abandoned, in a listed statement or in any current
 *   result observation: `none` (it was played; R3 and R7 leave it to a person);
 * - the reports: statements of a fresh source (healthy, known, not stale: docs/scraper.md 6.1a) of
 *   API-Football saying `postponed`, or of a board saying `postponed` or `cancelled`, that no person
 *   acknowledged (as K5v). None: `none` - one source's absence, a stale row or another source's
 *   word never voids;
 * - a reporting upstream that also lists the match as a scheduled fixture at our kickoff or earlier
 *   (within KICKOFF_TOLERANCE_MS, or before it: being played, or never postponed): `none`. A later
 *   scheduled fixture is the match moved to another day and does not stop it;
 * - before kickoff + POSTPONED_VOID_AFTER_MS: `wait`; from then on: `void`.
 */
export function decidePostponedVoid(input: PostponedVoidInput): PostponedVoidDecision {
  const nowMs = requireNow(input.now);
  const { event } = input;
  const startMs = instant(event.startTime);
  if (
    startMs === null ||
    event.status !== 'scheduled' ||
    event.resultedAt !== null ||
    event.score !== null
  ) {
    return { action: 'none', reason: 'not_eligible' };
  }
  if (
    input.resultStatuses.some((status) => PLAYED.has(status)) ||
    input.statements.some((s) => PLAYED.has(s.status))
  ) {
    return { action: 'none', reason: 'played' };
  }
  const person = input.person;
  const personAt = person === null ? null : instant(person.confirmedAt);
  const personHolds = person !== null && instant(person.startTime) === startMs && personAt !== null;
  const acknowledged = (statement: KickoffStatement): boolean => {
    const changed = instant(statement.changedAt);
    return personHolds && changed !== null && changed <= personAt;
  };
  const reports = input.statements.filter(
    (s) => trustedReport(s) && s.sourceFresh === true && !acknowledged(s),
  );
  if (reports.length === 0) return { action: 'none', reason: 'no_report' };
  const reporting = new Set(reports.map((s) => upstreamKey(s.upstream)));
  const onAtOurKickoff = input.statements.some((s) => {
    if (!reporting.has(upstreamKey(s.upstream))) return false;
    if (s.kind !== 'fixture' || s.status !== 'scheduled') return false;
    const ms = instant(s.kickoff);
    // An unreadable kickoff fails closed: it may be ours.
    return ms === null || ms <= startMs + KICKOFF_TOLERANCE_MS;
  });
  if (onAtOurKickoff) return { action: 'none', reason: 'contradicted' };
  const dueMs = startMs + POSTPONED_VOID_AFTER_MS;
  if (nowMs < dueMs) return { action: 'wait', until: new Date(dueMs), reports };
  return { action: 'void', reports };
}

/** Who reports a board's own match not played (R26): API-Football (PST), the board itself, or both. */
export type BoardPostponedReport = 'api-football' | 'board';

export type BoardPostponedVoidDecision =
  | { action: 'void'; reports: readonly BoardPostponedReport[] }
  | { action: 'wait'; until: Date; reports: readonly BoardPostponedReport[] }
  | { action: 'none' };

/**
 * API-Football's statuses beside which a board's own closure still counts (M1): it does not have the
 * match under way or played - not started (it follows no live data), postponed, cancelled.
 */
const BOARD_CLOSURE_BESIDE: ReadonlySet<string> = new Set(['NS', 'TBD', 'PST', 'CANC']);

/**
 * R26 for a board's own match (mr-p's, mr-r's, mr-z's left), on API-Football's fixture of it as the
 * board results tasks read it, and (M1, 19 Dec 2026) on the board's own state: API-Football says
 * postponed (PST), or the board closed the match without a score (pissbett1: `finalize` 1 and no full
 * time, PissbettNotPlayed) while API-Football - read - has no fixture of it or one not started,
 * postponed or cancelled; and no board has a score of it: `void` from our kickoff +
 * POSTPONED_VOID_AFTER_MS, `wait` before; anything else `none` (`apiFootballStatus` null with
 * `apiFootballRead` true: no fixture; a day not read never counts as absent).
 */
export function boardPostponedVoid(input: {
  startTime: Date;
  now: Date;
  /** API-Football's fixture.status.short of the match; null when it has none or was not read. */
  apiFootballStatus: string | null;
  /** False when API-Football is asked but its day list was not read (default true). */
  apiFootballRead?: boolean;
  /** A board has a score of the match: its own (confirmed or not) or the other board's. */
  boardScore: boolean;
  /** The match's own board closed it without a score (default false). */
  boardClosed?: boolean;
}): BoardPostponedVoidDecision {
  const nowMs = requireNow(input.now);
  const startMs = instant(input.startTime);
  if (startMs === null || input.boardScore) return { action: 'none' };
  const status = input.apiFootballStatus;
  const reports: BoardPostponedReport[] = [];
  if (status === 'PST') reports.push('api-football');
  if (
    input.boardClosed === true &&
    input.apiFootballRead !== false &&
    (status === null || BOARD_CLOSURE_BESIDE.has(status))
  ) {
    reports.push('board');
  }
  if (reports.length === 0) return { action: 'none' };
  const dueMs = startMs + POSTPONED_VOID_AFTER_MS;
  return nowMs < dueMs
    ? { action: 'wait', until: new Date(dueMs), reports }
    : { action: 'void', reports };
}
