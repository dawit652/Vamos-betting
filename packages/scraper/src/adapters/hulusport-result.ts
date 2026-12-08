import { DEFAULT_RESULT_CONFIRM_MS, SINGLE_SOURCE_CONFIRM_MS } from '../constants';
import { API_FOOTBALL_FINISHED, type ApiFootballFixture, type Score } from './apifootball-results';

/**
 * Hulusport's own word on a match it lists, as a second opinion on a Hulusport-only match's result
 * (owner, 8 Dec 2026: "add mr-hulu as a second result source"; docs/plans/hulusport-feed.md).
 * API-Football is still the source that gives the 90-minute and half-time scores; Hulusport's API
 * only confirms them (two agreeing sources wait 5 minutes, as in docs/scraper.md R4) or holds them
 * back (a different score, or the match cancelled or postponed: a person decides, as R3 and R7).
 * It never settles a match on its own: a lone score from another upstream is for a person (R6).
 *
 * Pure: no network, no clock.
 */

/** What Hulusport's API said about the match when it was last read. */
export interface HulusportSighting {
  /** `ended` (a final score), `cancelled`, `postponed`, or anything else (`live`, `not_started`...). */
  status: string;
  /** The score as the API gives it (it may include extra time); null when it gave none. */
  score: Score | null;
  /** Since when this very status and score have been seen without a change. */
  stableSince: Date;
}

/** A score seen by both sources must stand this long before it settles (R4). */
export const HULUSPORT_AGREE_CONFIRM_MS = DEFAULT_RESULT_CONFIRM_MS;

/** How Hulusport's opinion entered the decision (kept in the audit entry). */
export type HulusportOpinion =
  /** Not read, or not found: API-Football alone, as before. */
  | 'absent'
  /** Not finished there yet (live, not started): no dissent, API-Football alone. */
  | 'silent'
  /** Finished there in a score that may include extra time: not compared, API-Football alone. */
  | 'not compared'
  /** The same 90-minute score. */
  | 'agrees';

export type HulusportResultDecision =
  /** API-Football has no final 90-minute score yet. */
  | { kind: 'wait' }
  /** Hulusport's score differs, or it says the match was cancelled or postponed: a person. */
  | { kind: 'disagrees'; hulusport: string }
  /** Apply the scores once API-Football's has stood for `confirmMs`. */
  | {
      kind: 'apply';
      score: Score;
      halfTime: Score | null;
      confirmMs: number;
      opinion: HulusportOpinion;
    };

/**
 * - API-Football not finished (FT, AET, PEN) or without a 90-minute score: wait.
 * - Hulusport says `cancelled` or `postponed`, at any time: a person (R3: it blocks).
 * - Hulusport `ended` and API-Football's match ended in 90 minutes (FT): the same score agrees (and
 *   shortens the wait to HULUSPORT_AGREE_CONFIRM_MS once Hulusport's has stood that long too: one
 *   source is never quicker than two); another score is a person. After extra time or penalties
 *   (AET, PEN) Hulusport's score may include them, so it is not compared.
 * - Otherwise API-Football alone, after SINGLE_SOURCE_CONFIRM_MS.
 */
export function decideHulusportResult(input: {
  fixture: ApiFootballFixture;
  hulusport: HulusportSighting | null;
  now: Date;
}): HulusportResultDecision {
  const { fixture, hulusport, now } = input;
  if (
    !(API_FOOTBALL_FINISHED as readonly string[]).includes(fixture.status) ||
    fixture.fullTime === null
  ) {
    return { kind: 'wait' };
  }
  const alone = (opinion: HulusportOpinion): HulusportResultDecision => ({
    kind: 'apply',
    score: fixture.fullTime!,
    halfTime: fixture.halfTime,
    confirmMs: SINGLE_SOURCE_CONFIRM_MS,
    opinion,
  });
  if (hulusport === null) return alone('absent');
  if (hulusport.status === 'cancelled' || hulusport.status === 'postponed') {
    return { kind: 'disagrees', hulusport: hulusport.status };
  }
  if (hulusport.status !== 'ended' || hulusport.score === null) return alone('silent');
  if (fixture.status !== 'FT') return alone('not compared');
  const theirs = hulusport.score;
  if (theirs.home !== fixture.fullTime.home || theirs.away !== fixture.fullTime.away) {
    return { kind: 'disagrees', hulusport: `${theirs.home}-${theirs.away}` };
  }
  const stable = now.getTime() - hulusport.stableSince.getTime() >= HULUSPORT_AGREE_CONFIRM_MS;
  return {
    kind: 'apply',
    score: fixture.fullTime,
    halfTime: fixture.halfTime,
    confirmMs: stable ? HULUSPORT_AGREE_CONFIRM_MS : SINGLE_SOURCE_CONFIRM_MS,
    opinion: 'agrees',
  };
}
