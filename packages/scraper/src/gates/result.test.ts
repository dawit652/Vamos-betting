import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  BOARD_OVERRULED_CONFIRM_MS,
  CUP_CONFIRMED_ON_TIME_MS,
  DEFAULT_RESULT_CONFIRM_MS,
  HOUR_MS,
  KICKOFF_TOLERANCE_MS,
  MIN_MATCH_DURATION_MS,
  MIN_RESULT_CONFIRM_MS,
  MINUTE_MS,
  PER_MATCH_BASIS_UPSTREAMS,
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
} from '../types';
import {
  decideResult,
  resultKickoffMove,
  type ResultDecision,
  type ResultExposure,
} from './result';
import { reviewsOf } from './review';
import { END, FEED_REF, KICKOFF, makeEvent, makePolicy, NAMES, resultObs, score } from './testkit';

// Past the R4 and R6a waits, before R6 asks a person (45 minutes since 3 Dec 2026).
const NOW = END + 30 * MINUTE_MS;
const EXPOSURE: ResultExposure = { openBets: 3, totalStake: 12_345n };

interface Opts {
  event?: Partial<ExistingEvent>;
  policy?: Partial<CompetitionPolicy>;
  now?: number;
  confirmMs?: number;
  exposure?: ResultExposure | null;
}

function decide(
  observations: readonly ResolvedObservation<ResultObservation>[],
  opts: Opts = {},
): ResultDecision {
  return decideResult({
    event: makeEvent(opts.event),
    observations,
    policy: makePolicy(opts.policy),
    now: new Date(opts.now ?? NOW),
    confirmMs: opts.confirmMs ?? DEFAULT_RESULT_CONFIRM_MS,
    exposure: opts.exposure === undefined ? EXPOSURE : opts.exposure,
  });
}

const kinds = (d: ResultDecision): string[] => reviewsOf(d).map((r) => r.kind);
const reasons = (d: ResultDecision): string[] =>
  reviewsOf(d).flatMap((r) => r.payload.reasons as string[]);

const A = resultObs({ source: 's1' });
const B = resultObs({ source: 's2' });

describe('R1 eligible', () => {
  const stable = { changedAt: END - DEFAULT_RESULT_CONFIRM_MS };
  it('waits until kickoff + MIN_MATCH_DURATION_MS (one millisecond short)', () => {
    const obs = [resultObs({ source: 's1', ...stable }), resultObs({ source: 's2', ...stable })];
    expect(decide(obs, { now: END - 1 })).toEqual({
      action: 'wait',
      until: new Date(END),
      reason: 'match_not_over',
    });
    expect(decide(obs, { now: END }).action).toBe('apply');
  });

  it('measures from the event start, not from what a source says', () => {
    const obs = [resultObs({ source: 's1', ...stable }), resultObs({ source: 's2', ...stable })];
    const later = { startTime: new Date(KICKOFF + MINUTE_MS) };
    expect(decide(obs, { now: END, event: later }).action).toBe('wait');
  });

  it('only a scheduled event is eligible (scraped events never go live)', () => {
    expect(decide([A, B], { event: { status: 'live' } })).toEqual({
      action: 'none',
      reason: 'not_eligible',
    });
  });

  it('with no observation there is nothing to decide', () => {
    expect(decide([])).toEqual({ action: 'none', reason: 'no_observations' });
  });
});

describe('R2 agreement', () => {
  it('two independent upstreams with the same regular-time score apply', () => {
    expect(decide([A, B])).toEqual({
      action: 'apply',
      eventId: 'ev-1',
      feedRef: FEED_REF,
      status: 'finished',
      score: score(2, 1),
      upstreams: ['up-s1', 'up-s2'],
      sources: ['s1', 's2'],
      confirmMs: DEFAULT_RESULT_CONFIRM_MS,
    });
  });

  it('sources sharing an upstream count once', () => {
    const d = decide([
      resultObs({ source: 's1', upstream: 'opta' }),
      resultObs({ source: 's2', upstream: 'opta' }),
    ]);
    expect(d).toEqual({
      action: 'wait',
      until: new Date(END + UNVERIFIED_AFTER_MS),
      reason: 'single_source',
    });
  });

  it('upstreams are compared trimmed and case-insensitively', () => {
    const d = decide([
      resultObs({ source: 's1', upstream: 'Opta' }),
      resultObs({ source: 's2', upstream: ' opta ' }),
    ]);
    expect(d.action).toBe('wait');
  });

  it('a source counts once even when its rows name different upstreams', () => {
    const d = decide([
      resultObs({ source: 's1', upstream: 'u1' }),
      resultObs({ source: 's1', upstream: 'u2' }),
    ]);
    expect(d.action).toBe('wait');
  });

  it('a duplicated observation adds no vote', () => {
    expect(decide([A, A, A]).action).toBe('wait');
  });

  it('three sources over two upstreams are two votes', () => {
    const d = decide([
      resultObs({ source: 's1', upstream: 'u1' }),
      resultObs({ source: 's2', upstream: 'u1' }),
      resultObs({ source: 's3', upstream: 'u2' }),
    ]);
    expect(d).toMatchObject({
      action: 'apply',
      upstreams: ['u1', 'u2'],
      sources: ['s1', 's2', 's3'],
    });
  });

  it('a finished score of another basis does not vote', () => {
    const d = decide([A, resultObs({ source: 's2', basis: 'unknown' })]);
    expect(d.action).toBe('hold');
    expect(kinds(d)).toEqual(['score_basis_unknown']);
  });

  describe('half time', () => {
    const needs = { event: { needsHalfTimeScore: true } };
    it('is required and identical when the event needs it', () => {
      const s1 = resultObs({ source: 's1', score: score(2, 1, [1, 0]) });
      const s2 = resultObs({ source: 's2', score: score(2, 1, [1, 0]) });
      expect(decide([s1, s2], needs)).toMatchObject({
        action: 'apply',
        score: score(2, 1, [1, 0]),
      });
      // The full time has two upstreams; the half time comes from the one that gives it.
      const bare = resultObs({ source: 's2', score: score(2, 1) });
      expect(decide([s1, bare], needs)).toMatchObject({
        action: 'apply',
        score: score(2, 1, [1, 0]),
      });
      // One upstream alone is still one vote, half time or not.
      expect(decide([s1], needs)).toMatchObject({ action: 'wait', reason: 'single_source' });
      const other = resultObs({ source: 's2', score: score(2, 1, [0, 0]) });
      const d = decide([s1, other], needs);
      expect(d.action === 'hold' && d.review.kind).toBe('result_conflict');
      expect(reasons(d)).toContain('half_time_disagreement');
    });

    it('is ignored when not needed, and applied only when all voters give the same one', () => {
      const h10 = resultObs({ source: 's1', score: score(2, 1, [1, 0]) });
      const h00 = resultObs({ source: 's2', score: score(2, 1, [0, 0]) });
      const bare = resultObs({ source: 's2', score: score(2, 1) });
      expect(decide([h10, h00])).toMatchObject({ action: 'apply', score: score(2, 1) });
      expect(decide([h10, bare])).toMatchObject({ action: 'apply', score: score(2, 1) });
      const same = resultObs({ source: 's2', score: score(2, 1, [1, 0]) });
      expect(decide([h10, same])).toMatchObject({ action: 'apply', score: score(2, 1, [1, 0]) });
    });
  });

  it('observations of another pairing neither vote nor dissent (home/away never swapped)', () => {
    const other = resultObs({ source: 's2', names: { homeTeamId: 'team-x' } });
    const swapped = resultObs({
      source: 's3',
      names: { homeTeamId: NAMES.awayTeamId, awayTeamId: NAMES.homeTeamId },
      score: score(1, 2),
    });
    const otherCompetition = resultObs({ source: 's4', names: { competitionId: 'cup' } });
    expect(decide([A, other, swapped, otherCompetition]).action).toBe('wait');
    const foreignDissent = resultObs({
      source: 's3',
      names: { homeTeamId: 'team-x' },
      score: score(0, 0),
    });
    expect(decide([A, B, foreignDissent]).action).toBe('apply');
  });
});

describe('R3 dissent blocks', () => {
  it('a finished observation with another score blocks two agreeing upstreams', () => {
    const d = decide([A, B, resultObs({ source: 's3', score: score(1, 1) })]);
    expect(d.action === 'hold' && d.review.kind).toBe('result_conflict');
    expect(reasons(d)).toEqual(['score_disagreement']);
  });

  it.each(['cancelled', 'abandoned', 'postponed'] as const)('a %s observation blocks', (status) => {
    const d = decide([A, B, resultObs({ source: 's3', status })]);
    expect(d.action).toBe('hold');
    expect(kinds(d)).toEqual(['result_conflict', 'cancellation_proposed']);
    expect(reasons(d)).toEqual(['status_disagreement', 'void_status_reported']);
  });

  it('dissent of another basis blocks too', () => {
    const d = decide([
      A,
      B,
      resultObs({ source: 's3', basis: 'includes_extra_time', score: score(3, 1) }),
    ]);
    expect(kinds(d)).toEqual(['result_conflict', 'score_basis_unknown']);
  });

  it('a different full time from the same upstream still blocks', () => {
    const d = decide([A, resultObs({ source: 's1b', upstream: 'up-s1', score: score(1, 1) }), B]);
    expect(d.action === 'hold' && d.review.kind).toBe('result_conflict');
  });

  it('a source that has not caught up is silence, not dissent', () => {
    // s3 publishes nothing for the fixture yet: there is simply no observation of it.
    expect(decide([A, B]).action).toBe('apply');
  });

  it('a kickoff off by more than KICKOFF_TOLERANCE_MS blocks (exactly the tolerance does not)', () => {
    const at = (ms: number) => resultObs({ source: 's2', kickoff: KICKOFF + ms });
    expect(decide([A, at(KICKOFF_TOLERANCE_MS)]).action).toBe('apply');
    expect(decide([A, at(-KICKOFF_TOLERANCE_MS)]).action).toBe('apply');
    const d = decide([A, at(KICKOFF_TOLERANCE_MS + 1)]);
    expect(reasons(d)).toEqual(['kickoff_mismatch']);
    expect(decide([A, at(-KICKOFF_TOLERANCE_MS - 1)]).action).toBe('hold');
  });

  describe('R1b: every source agrees on another kickoff (G5, 4 Dec 2026)', () => {
    const moved = (ms: number) => [
      resultObs({ source: 's1', kickoff: KICKOFF + ms }),
      resultObs({ source: 's2', kickoff: KICKOFF + ms }),
    ];
    const LATER = 2 * HOUR_MS + 15 * MINUTE_MS;

    it('a later real kickoff settles: every bet was placed before it', () => {
      expect(decide(moved(LATER), { now: NOW + LATER })).toMatchObject({ action: 'apply' });
      // The match cannot be over before its real kickoff + the shortest match.
      expect(decide(moved(LATER), { now: NOW })).toMatchObject({
        action: 'wait',
        reason: 'match_not_over',
      });
    });

    it('an earlier real kickoff settles only with nothing at stake', () => {
      expect(decide(moved(-3 * HOUR_MS)).action).toBe('hold');
      const none = { openBets: 0, totalStake: 0n, inJackpot: false };
      expect(decide(moved(-3 * HOUR_MS), { exposure: none })).toMatchObject({
        action: 'apply',
        kickoffMovedTo: new Date(KICKOFF - 3 * HOUR_MS),
      });
      expect(reasons(decide(moved(-3 * HOUR_MS), { exposure: null }))).toEqual([
        'kickoff_mismatch',
      ]);
      // A jackpot settles from the result too; not knowing is not "no".
      for (const exposure of [
        { ...none, inJackpot: true },
        { openBets: 0, totalStake: 0n },
      ]) {
        expect(reasons(decide(moved(-3 * HOUR_MS), { exposure }))).toEqual(['kickoff_mismatch']);
      }
    });

    it('a lone source moves the kickoff only with nothing at stake; no move, no field', () => {
      const lone = [resultObs({ source: 's1', kickoff: KICKOFF + LATER })];
      const none = { openBets: 0, totalStake: 0n, inJackpot: false };
      expect(resultKickoffMove(lone, new Date(KICKOFF), none)).toBe(KICKOFF + LATER);
      expect(resultKickoffMove(lone, new Date(KICKOFF), { ...none, inJackpot: true })).toBeNull();
      expect(resultKickoffMove(lone, new Date(KICKOFF), { ...none, openBets: 1 })).toBeNull();
      expect(decide(moved(LATER), { now: NOW + LATER })).toMatchObject({
        kickoffMovedTo: new Date(KICKOFF + LATER),
      });
      expect(decide([A, resultObs({ source: 's2' })])).not.toHaveProperty('kickoffMovedTo');
    });

    it('sources that disagree with each other, or a move beyond 48 hours, still ask a person', () => {
      const split = [
        resultObs({ source: 's1', kickoff: KICKOFF + LATER }),
        resultObs({ source: 's2', kickoff: KICKOFF }),
      ];
      expect(reasons(decide(split, { now: NOW + LATER }))).toEqual(['kickoff_mismatch']);
      const far = 48 * HOUR_MS + MINUTE_MS;
      expect(reasons(decide(moved(far), { now: NOW + far }))).toEqual(['kickoff_mismatch']);
      expect(resultKickoffMove(moved(48 * HOUR_MS), new Date(KICKOFF), null)).toBe(
        KICKOFF + 48 * HOUR_MS,
      );
    });
  });

  it('nothing is judged before the match can be over', () => {
    const d = decide([A, resultObs({ source: 's2', score: score(0, 0) })], { now: END - 1 });
    expect(d).toMatchObject({ action: 'wait', reason: 'match_not_over' });
  });
});

describe('R4 stability', () => {
  const at = (changedAt: number) => [
    resultObs({ source: 's1', changedAt: NOW - HOUR_MS }),
    resultObs({ source: 's2', changedAt }),
  ];
  it('applies exactly at changedAt + delay, waits one millisecond before', () => {
    expect(decide(at(NOW - DEFAULT_RESULT_CONFIRM_MS)).action).toBe('apply');
    expect(decide(at(NOW - DEFAULT_RESULT_CONFIRM_MS + 1))).toEqual({
      action: 'wait',
      until: new Date(NOW + 1),
      reason: 'not_stable',
    });
  });

  it.each([0, 1, MIN_RESULT_CONFIRM_MS - 1])(
    'a delay of %i is raised to MIN_RESULT_CONFIRM_MS',
    (ms) => {
      expect(decide(at(NOW - MIN_RESULT_CONFIRM_MS), { confirmMs: ms })).toMatchObject({
        action: 'apply',
        confirmMs: MIN_RESULT_CONFIRM_MS,
      });
      expect(decide(at(NOW - MIN_RESULT_CONFIRM_MS + 1), { confirmMs: ms }).action).toBe('wait');
    },
  );

  it('a configured delay above the minimum is honoured', () => {
    const d = decide(at(NOW - 20 * MINUTE_MS), { confirmMs: 30 * MINUTE_MS });
    expect(d).toEqual({
      action: 'wait',
      until: new Date(NOW + 10 * MINUTE_MS),
      reason: 'not_stable',
    });
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    'a delay of %d is a programmer error',
    (ms) => {
      expect(() => decide([A, B], { confirmMs: ms })).toThrow(RangeError);
    },
  );

  it('every observation of the fixture must be unchanged, not only the voters', () => {
    const needs = { event: { needsHalfTimeScore: true } };
    const v1 = resultObs({ source: 's1', score: score(2, 1, [1, 0]) });
    const v2 = resultObs({ source: 's2', score: score(2, 1, [1, 0]) });
    const fresh = resultObs({ source: 's3', score: score(2, 1), changedAt: NOW - MINUTE_MS });
    expect(decide([v1, v2], needs).action).toBe('apply');
    expect(decide([v1, v2, fresh], needs)).toMatchObject({ action: 'wait', reason: 'not_stable' });
  });

  it('a row first seen after its changedAt is as young as its first sighting', () => {
    const young = resultObs({ source: 's2', changedAt: END, firstSeenAt: NOW - MINUTE_MS });
    expect(decide([A, young]).action).toBe('wait');
  });

  it('a change in the future is not stable', () => {
    expect(decide([A, resultObs({ source: 's2', changedAt: NOW + MINUTE_MS })]).action).toBe(
      'wait',
    );
  });
});

describe('R5 apply', () => {
  it('auto_results off asks a person (result_ready) with the agreed score', () => {
    const d = decide([A, B], { policy: { autoResults: false } });
    expect(d.action).toBe('hold');
    if (d.action !== 'hold') return;
    expect(d.review).toMatchObject({
      kind: 'result_ready',
      subjectKey: FEED_REF,
      severity: 'warning',
    });
    expect(d.review.payload).toMatchObject({
      score: { home: 2, away: 1, htHome: null, htAway: null },
      upstreams: ['up-s1', 'up-s2'],
      rules: ['R5'],
    });
    expect(d.also).toEqual([]);
  });

  it('review finding 5: a disabled policy or an extra-time competition never auto-applies', () => {
    for (const policy of [{ enabled: false }, { extraTime: true }]) {
      const d = decide([A, B], { policy: { autoResults: true, ...policy } });
      expect(d.action).toBe('hold');
      if (d.action !== 'hold') return;
      expect(d.review).toMatchObject({ kind: 'result_ready', subjectKey: FEED_REF });
      expect(d.review.payload).toMatchObject({ score: { home: 2, away: 1 } });
    }
    expect(decide([A, B], { policy: { autoResults: true } }).action).toBe('apply');
  });

  it('a decision can only ever carry the status finished', () => {
    const d = decide([A, B]);
    expect(d.action === 'apply' && d.status).toBe('finished');
  });
});

describe('R6 single source', () => {
  it('waits until UNVERIFIED_AFTER_MS after the earliest end, then asks a person', () => {
    const until = END + UNVERIFIED_AFTER_MS;
    expect(decide([A], { now: until - 1 })).toEqual({
      action: 'wait',
      until: new Date(until),
      reason: 'single_source',
    });
    const d = decide([A], { now: until });
    expect(d.action === 'hold' && d.review.kind).toBe('result_unverified');
    if (d.action !== 'hold') return;
    expect(d.review.payload).toMatchObject({ score: { home: 2, away: 1 }, upstreams: ['up-s1'] });
  });

  it('final scores without the needed half time end the same way', () => {
    const needs = { event: { needsHalfTimeScore: true } };
    expect(decide([A, B], needs)).toMatchObject({ action: 'wait', reason: 'half_time_missing' });
    const d = decide([A, B], { ...needs, now: END + UNVERIFIED_AFTER_MS });
    expect(kinds(d)).toEqual(['result_unverified']);
    expect(reasons(d)).toEqual(['half_time_missing']);
  });
});

describe('R6a one source that may decide alone (owner, 2 Dec 2026)', () => {
  // API-Football's final score, first seen (and unchanged since) at END.
  const apiFootball = (over: Parameters<typeof resultObs>[0] | object = {}) =>
    resultObs({ source: 'apifootball-bydate', upstream: 'api-sports', ...over });
  const standsAt = END + SINGLE_SOURCE_CONFIRM_MS;

  it('applies an unchanged API-Football final score after 20 minutes, without a person', () => {
    expect(decide([apiFootball()], { now: standsAt - 1 })).toEqual({
      action: 'wait',
      until: new Date(standsAt),
      reason: 'single_source',
    });
    expect(decide([apiFootball()], { now: standsAt })).toEqual({
      action: 'apply',
      eventId: makeEvent().eventId,
      feedRef: FEED_REF,
      status: 'finished',
      score: score(2, 1),
      upstreams: ['api-sports'],
      sources: ['apifootball-bydate'],
      confirmMs: SINGLE_SOURCE_CONFIRM_MS,
    });
  });

  it('names the upstream in any letter case or spacing, and two API-Football sources are one', () => {
    const d = decide(
      [apiFootball({ upstream: ' API-Sports ' }), apiFootball({ source: 'apifootball-ours' })],
      { now: standsAt },
    );
    expect(d).toMatchObject({
      action: 'apply',
      upstreams: ['api-sports'],
      sources: ['apifootball-bydate', 'apifootball-ours'],
    });
  });

  it('waits again from the last change of ANY observation of the match', () => {
    // A second API-Football source whose score changed later (only finished or void reports are
    // result observations: a source still showing the match in play is silence).
    const later = apiFootball({ source: 'apifootball-ours', changedAt: END + 10 * MINUTE_MS });
    expect(decide([apiFootball(), later], { now: standsAt })).toEqual({
      action: 'wait',
      until: new Date(END + 10 * MINUTE_MS + SINGLE_SOURCE_CONFIRM_MS),
      reason: 'single_source',
    });
  });

  it('never waits less than the configured R4 wait, so one source is never quicker than two', () => {
    const confirmMs = 30 * MINUTE_MS;
    expect(decide([apiFootball()], { now: standsAt, confirmMs })).toMatchObject({
      action: 'wait',
      until: new Date(END + confirmMs),
    });
    expect(decide([apiFootball()], { now: END + confirmMs, confirmMs })).toMatchObject({
      action: 'apply',
      confirmMs,
    });
  });

  it('any other lone upstream still waits the 6 hours and then asks a person', () => {
    const fd = resultObs({ source: 'fd', upstream: 'football-data.org' });
    expect(decide([fd], { now: standsAt })).toMatchObject({
      action: 'wait',
      reason: 'single_source',
      until: new Date(END + UNVERIFIED_AFTER_MS),
    });
    expect(kinds(decide([fd], { now: END + UNVERIFIED_AFTER_MS }))).toEqual(['result_unverified']);
  });

  it('with extra time on, API-Football alone still decides (R5a: its basis is read per match)', () => {
    const policy = { extraTime: true };
    expect(decide([apiFootball()], { now: standsAt - 1, policy }).action).toBe('wait');
    expect(decide([apiFootball()], { now: standsAt, policy }).action).toBe('apply');
  });

  it('with extra time on, scores from configured-basis sources never decide (R5a)', () => {
    const policy = { extraTime: true };
    // Two such sources agreeing: a person confirms, as before.
    const two = [
      resultObs({ source: 's1', upstream: 'u1' }),
      resultObs({ source: 's2', upstream: 'u2' }),
    ];
    expect(kinds(decide(two, { now: standsAt, policy }))).toEqual(['result_ready']);
    // An agreeing one beside API-Football does not vote, and only has to stand the R4 wait.
    const beside = resultObs({
      source: 's1',
      upstream: 'u1',
      changedAt: standsAt - MIN_RESULT_CONFIRM_MS,
    });
    expect(decide([apiFootball(), beside], { now: standsAt - 1, policy }).action).toBe('wait');
    expect(decide([apiFootball(), beside], { now: standsAt, policy })).toMatchObject({
      action: 'apply',
      upstreams: ['api-sports'],
    });
    // One that disagrees still stops it (R3).
    const against = resultObs({ source: 's1', upstream: 'u1', score: score(0, 0) });
    expect(kinds(decide([apiFootball(), against], { now: standsAt, policy }))).toContain(
      'result_conflict',
    );
  });

  it('a competition not on automatic results or switched off keeps R6', () => {
    for (const policy of [{ autoResults: false }, { enabled: false }]) {
      expect(decide([apiFootball()], { now: standsAt, policy })).toMatchObject({
        action: 'wait',
        until: new Date(END + UNVERIFIED_AFTER_MS),
      });
      expect(kinds(decide([apiFootball()], { now: END + UNVERIFIED_AFTER_MS, policy }))).toEqual([
        'result_unverified',
      ]);
    }
  });

  it('after extra time or penalties (unknown basis) a person decides', () => {
    const aet = apiFootball({ basis: 'unknown' });
    const d = decide([aet], { now: standsAt });
    expect(d.action).toBe('hold');
    expect(kinds(d)).toContain('score_basis_unknown');
  });

  it('a needed half time that is missing keeps R6 (half_time_missing)', () => {
    const needs = { event: { needsHalfTimeScore: true } };
    expect(decide([apiFootball()], { ...needs, now: standsAt })).toMatchObject({
      action: 'wait',
      reason: 'half_time_missing',
    });
    const withHalf = apiFootball({ score: score(2, 1, [1, 0]) });
    expect(decide([withHalf], { ...needs, now: standsAt })).toMatchObject({
      action: 'apply',
      score: score(2, 1, [1, 0]),
    });
  });

  it('a kickoff that is not the event start, or any dissent, blocks it', () => {
    const late = apiFootball({ kickoff: KICKOFF + KICKOFF_TOLERANCE_MS + 1 });
    expect(decide([late], { now: standsAt }).action).toBe('hold');
    const other = resultObs({ source: 'of', upstream: 'openfootball', score: score(1, 1) });
    expect(decide([apiFootball(), other], { now: standsAt }).action).toBe('hold');
    const voided = resultObs({ source: 'of', upstream: 'openfootball', status: 'postponed' });
    expect(decide([apiFootball(), voided], { now: standsAt }).action).toBe('hold');
  });

  it('a second agreeing source takes the two-source path (the R4 wait)', () => {
    const fd = resultObs({ source: 'fd', upstream: 'football-data.org' });
    expect(decide([apiFootball(), fd], { now: END + DEFAULT_RESULT_CONFIRM_MS })).toMatchObject({
      action: 'apply',
      upstreams: ['api-sports', 'football-data.org'],
    });
  });
});

describe("R17 the boards' scores of our matches (owner, 13 Dec 2026)", () => {
  // mr-p's and mr-r's confirmed final scores, first seen (and unchanged since) at END.
  const mrp = (over: Parameters<typeof resultObs>[0] | object = {}) =>
    resultObs({ source: 'board-mrp-results', upstream: 'pissbett', ...over });
  const mrr = (over: Parameters<typeof resultObs>[0] | object = {}) =>
    resultObs({ source: 'board-mrr-results', upstream: 'meribets', ...over });
  const standsAt = END + SINGLE_SOURCE_CONFIRM_MS;

  it('one board alone settles after 10 minutes, like API-Football (R6a)', () => {
    for (const [board, upstream] of [
      [mrp(), 'pissbett'],
      [mrr(), 'meribets'],
    ] as const) {
      expect(decide([board], { now: standsAt - 1 })).toEqual({
        action: 'wait',
        until: new Date(standsAt),
        reason: 'single_source',
      });
      expect(decide([board], { now: standsAt })).toMatchObject({
        action: 'apply',
        score: score(2, 1),
        upstreams: [upstream],
        confirmMs: SINGLE_SOURCE_CONFIRM_MS,
      });
    }
  });

  it('the two boards agreeing settle after the R4 wait (5 minutes), with API-Football too', () => {
    const at = END + DEFAULT_RESULT_CONFIRM_MS;
    expect(decide([mrp(), mrr()], { now: at - 1 }).action).toBe('wait');
    expect(decide([mrp(), mrr()], { now: at })).toMatchObject({
      action: 'apply',
      upstreams: ['meribets', 'pissbett'],
      sources: ['board-mrp-results', 'board-mrr-results'],
    });
    const apiFootball = resultObs({ source: 'apifootball-bydate', upstream: 'api-sports' });
    expect(decide([apiFootball, mrp()], { now: at })).toMatchObject({
      action: 'apply',
      upstreams: ['api-sports', 'pissbett'],
    });
  });

  it('different scores, or a half time that differs where it is needed, go to a person', () => {
    expect(kinds(decide([mrp(), mrr({ score: score(1, 1) })], { now: standsAt }))).toContain(
      'result_conflict',
    );
    const needs = { event: { needsHalfTimeScore: true }, now: standsAt };
    const halves = [mrp({ score: score(2, 1, [1, 0]) }), mrr({ score: score(2, 1, [0, 0]) })];
    expect(kinds(decide(halves, needs))).toContain('result_conflict');
  });

  it('with extra time on mr-r votes (its two halves); mr-p only when confirmed on time (R5a, R27)', () => {
    const policy = { extraTime: true };
    expect(decide([mrr()], { now: standsAt, policy })).toMatchObject({
      action: 'apply',
      upstreams: ['meribets'],
    });
    // R27: mr-p's score first seen within 135 minutes of the kickoff (END is kickoff + 105): the
    // match ended in 90 minutes, so mr-p alone settles after 10 minutes, as in a league.
    expect(decide([mrp()], { now: standsAt, policy })).toMatchObject({
      action: 'apply',
      upstreams: ['pissbett'],
      confirmMs: SINGLE_SOURCE_CONFIRM_MS,
    });
    const onTimeBy = KICKOFF + CUP_CONFIRMED_ON_TIME_MS;
    expect(
      decide([mrp({ changedAt: onTimeBy })], { now: onTimeBy + standsAt - END, policy }),
    ).toMatchObject({ action: 'apply', upstreams: ['pissbett'] });
    // Confirmed later: extra time may have been played; a person, as before.
    const late = mrp({ changedAt: onTimeBy + 1 });
    expect(decide([late], { now: onTimeBy + standsAt - END, policy })).toMatchObject({
      action: 'wait',
      until: new Date(END + UNVERIFIED_AFTER_MS),
    });
    expect(kinds(decide([late], { now: END + UNVERIFIED_AFTER_MS + HOUR_MS, policy }))).toEqual([
      'result_unverified',
    ]);
    // On time beside mr-r it votes too (two upstreams, the R4 wait); late it does not.
    expect(decide([mrr(), mrp()], { now: END + DEFAULT_RESULT_CONFIRM_MS, policy })).toMatchObject({
      action: 'apply',
      upstreams: ['meribets', 'pissbett'],
    });
    expect(decide([mrr(), late], { now: onTimeBy + standsAt - END, policy })).toMatchObject({
      action: 'apply',
      upstreams: ['meribets'],
    });
    // A score that includes extra time stops it (R3).
    expect(
      kinds(decide([mrr(), mrp({ score: score(3, 1) })], { now: standsAt, policy })),
    ).toContain('result_conflict');
  });

  it("mr-p's score after extra time, or of unknown basis, goes to a person (R10)", () => {
    for (const basis of ['includes_extra_time', 'unknown'] as const) {
      expect(kinds(decide([mrp({ basis })], { now: standsAt }))).toContain('score_basis_unknown');
    }
  });

  it("a board whose kickoff is not the event's start holds it (R1)", () => {
    const late = mrp({ kickoff: KICKOFF - 60 * MINUTE_MS });
    expect(decide([late], { now: standsAt }).action).toBe('hold');
  });
});

describe('R27 mr-p settles what it priced; API-Football is the main supporter (owner, 18 Dec 2026)', () => {
  const mrp = (over: Parameters<typeof resultObs>[0] | object = {}) =>
    resultObs({ source: 'board-mrp-results', upstream: 'pissbett', ...over });
  const af = (over: Parameters<typeof resultObs>[0] | object = {}) =>
    resultObs({ source: 'apifootball-bydate', upstream: 'api-sports', ...over });
  const other = (over: Parameters<typeof resultObs>[0] | object = {}) =>
    resultObs({ source: 'openfootball', upstream: 'openfootball', ...over });
  const overruledAt = END + BOARD_OVERRULED_CONFIRM_MS;

  it('the same score: 5 minutes; API-Football alone or mr-p alone: 10 minutes', () => {
    expect(decide([af(), mrp()], { now: END + DEFAULT_RESULT_CONFIRM_MS })).toMatchObject({
      action: 'apply',
      upstreams: ['api-sports', 'pissbett'],
      confirmMs: DEFAULT_RESULT_CONFIRM_MS,
    });
    for (const alone of [af(), mrp()]) {
      expect(decide([alone], { now: END + SINGLE_SOURCE_CONFIRM_MS })).toMatchObject({
        action: 'apply',
        confirmMs: SINGLE_SOURCE_CONFIRM_MS,
      });
    }
  });

  it("they disagree: API-Football's score once it stood 20 minutes, naming mr-p's", () => {
    const obs = [af(), mrp({ score: score(1, 1) })];
    expect(decide(obs, { now: overruledAt - 1 })).toEqual({
      action: 'wait',
      until: new Date(overruledAt),
      reason: 'not_stable',
    });
    expect(decide(obs, { now: overruledAt })).toEqual({
      action: 'apply',
      eventId: 'ev-1',
      feedRef: FEED_REF,
      status: 'finished',
      score: score(2, 1),
      upstreams: ['api-sports'],
      sources: ['apifootball-bydate'],
      confirmMs: BOARD_OVERRULED_CONFIRM_MS,
      overruled: [{ sourceId: 'board-mrp-results', upstream: 'pissbett', score: score(1, 1) }],
    });
    // API-Football's score that changed starts the 20 minutes again; mr-p's changing does not.
    expect(decide([af({ changedAt: END + MINUTE_MS }), obs[1]!], { now: overruledAt }).action).toBe(
      'wait',
    );
    // Another source agreeing with API-Football: still API-Football's score after 20 minutes.
    expect(decide([...obs, other()], { now: overruledAt })).toMatchObject({
      action: 'apply',
      score: score(2, 1),
      upstreams: ['api-sports', 'openfootball'],
      confirmMs: BOARD_OVERRULED_CONFIRM_MS,
    });
    // In a cup too: API-Football reads each match's basis.
    expect(decide(obs, { now: overruledAt, policy: { extraTime: true } })).toMatchObject({
      action: 'apply',
      score: score(2, 1),
    });
  });

  it('never mr-p over API-Football, and a person when anything else speaks against it', () => {
    const split = [af(), mrp({ score: score(1, 1) })];
    // Another source siding with mr-p: the sources really disagree (R3).
    expect(kinds(decide([...split, other({ score: score(1, 1) })], { now: overruledAt }))).toEqual([
      'result_conflict',
    ]);
    // Not automatic, or switched off: a person, as before.
    for (const policy of [{ autoResults: false }, { enabled: false }]) {
      expect(kinds(decide(split, { now: overruledAt, policy }))).toContain('result_conflict');
    }
    // API-Football's score of another basis, or its kickoff elsewhere: nothing overrules.
    expect(
      kinds(decide([af({ basis: 'unknown' }), mrp({ score: score(1, 1) })], { now: overruledAt })),
    ).toContain('result_conflict');
    expect(
      decide([af({ kickoff: KICKOFF + 60 * MINUTE_MS }), mrp({ score: score(1, 1) })], {
        now: overruledAt + HOUR_MS,
      }).action,
    ).toBe('hold');
    // A half time that differs where it is needed is overruled the same way.
    const needs = { event: { needsHalfTimeScore: true }, now: overruledAt };
    expect(
      decide([af({ score: score(2, 1, [1, 0]) }), mrp({ score: score(2, 1, [0, 0]) })], needs),
    ).toMatchObject({ action: 'apply', score: score(2, 1, [1, 0]) });
  });

  it("mr-p's score after extra time is not compared; of unknown basis it is weighed, never voting", () => {
    const at = END + SINGLE_SOURCE_CONFIRM_MS;
    const extra = mrp({ score: score(3, 1), basis: 'includes_extra_time' });
    expect(decide([af(), extra], { now: at })).toMatchObject({
      action: 'apply',
      score: score(2, 1),
      upstreams: ['api-sports'],
      confirmMs: SINGLE_SOURCE_CONFIRM_MS,
    });
    expect(decide([af(), extra], { now: at })).not.toHaveProperty('overruled');
    expect(decide([af(), mrp({ basis: 'unknown' })], { now: at })).toMatchObject({
      action: 'apply',
      upstreams: ['api-sports'],
    });
    expect(
      decide([af(), mrp({ score: score(1, 1), basis: 'unknown' })], { now: overruledAt }),
    ).toMatchObject({ action: 'apply', score: score(2, 1), confirmMs: BOARD_OVERRULED_CONFIRM_MS });
    // Without API-Football it is for a person (R10).
    expect(kinds(decide([extra], { now: at }))).toEqual(['score_basis_unknown']);
  });

  it("with API-Football's result at our start, mr-p's other kickoff is mr-p's error", () => {
    const wrong = mrp({ kickoff: KICKOFF + 30 * MINUTE_MS });
    expect(
      decide([af(), wrong], { now: END + 30 * MINUTE_MS + DEFAULT_RESULT_CONFIRM_MS }),
    ).toMatchObject({ action: 'apply', upstreams: ['api-sports', 'pissbett'] });
    // Alone, or beside a source whose kickoff is not ours either: a person (R1).
    expect(decide([wrong], { now: NOW + HOUR_MS }).action).toBe('hold');
    expect(
      decide([af({ kickoff: KICKOFF - 90 * MINUTE_MS }), wrong], { now: NOW + HOUR_MS }).action,
    ).toBe('hold');
  });

  it("never applies mr-p's score over API-Football's, nor overrules before 20 minutes (property)", () => {
    const spec = fc.record({
      ft: fc.integer({ min: 0, max: FULL_TIMES.length - 1 }),
      ht: fc.constantFrom<[number, number] | null>(null, [0, 0], [1, 0]),
      basis: fc.constantFrom<'regular_time' | 'unknown' | 'includes_extra_time'>(
        'regular_time',
        'regular_time',
        'unknown',
        'includes_extra_time',
      ),
      changedOff: fc.integer({ min: -HOUR_MS, max: 2 * HOUR_MS }),
      kickoffOff: fc.constantFrom(0, 0, 0, 30 * MINUTE_MS),
    });
    let overrules = 0;
    fc.assert(
      fc.property(
        spec,
        spec,
        fc.option(spec, { nil: null }),
        fc.integer({ min: 0, max: 3 * HOUR_MS }),
        fc.boolean(),
        fc.boolean(),
        (a, m, third, nowOff, extraTime, needsHalfTime) => {
          const obs = (s: typeof a, source: string, upstream: string) => {
            const [home, away] = FULL_TIMES[s.ft] ?? [2, 1];
            const ht = s.ht !== null && s.ht[0] <= home && s.ht[1] <= away ? s.ht : undefined;
            return resultObs({
              source,
              upstream,
              score: score(home, away, ht),
              basis: s.basis,
              changedAt: END + s.changedOff,
              kickoff: KICKOFF + s.kickoffOff,
            });
          };
          const list = [
            obs(a, 'apifootball-bydate', 'api-sports'),
            obs(m, 'board-mrp-results', 'pissbett'),
          ];
          if (third !== null) list.push(obs(third, 'openfootball', 'openfootball'));
          const d = decide(list, {
            now: END + nowOff,
            event: { needsHalfTimeScore: needsHalfTime },
            policy: { extraTime },
          });
          if (d.action !== 'apply' || a.basis !== 'regular_time') return;
          const [home, away] = FULL_TIMES[a.ft] ?? [2, 1];
          expect([d.score.home, d.score.away]).toEqual([home, away]);
          if (d.overruled !== undefined) {
            overrules++;
            expect(a.changedOff + BOARD_OVERRULED_CONFIRM_MS).toBeLessThanOrEqual(nowOff);
          }
        },
      ),
      { numRuns: 2000 },
    );
    expect(overrules).toBeGreaterThan(20);
  });

  it("after API-Football's score is applied, mr-p's other score is no correction (R8)", () => {
    const resulted = { status: 'finished' as const, resultedAt: new Date(NOW), score: score(2, 1) };
    expect(decide([af(), mrp({ score: score(1, 1) })], { event: resulted })).toEqual({
      action: 'none',
      reason: 'already_resulted',
    });
    // Without API-Football's support it still is.
    expect(kinds(decide([mrp({ score: score(1, 1) })], { event: resulted }))).toEqual([
      'result_correction',
    ]);
    expect(
      kinds(decide([af({ score: score(1, 1) }), mrp({ score: score(1, 1) })], { event: resulted })),
    ).toEqual(['result_correction']);
  });
});

describe('R7 no automatic cancel/void', () => {
  it.each(['cancelled', 'abandoned', 'postponed'] as const)(
    '%s opens cancellation_proposed at once, even before kickoff',
    (status) => {
      const d = decide([resultObs({ source: 's1', status }), resultObs({ source: 's2', status })], {
        now: KICKOFF - HOUR_MS,
      });
      expect(d.action).toBe('hold');
      if (d.action !== 'hold') return;
      expect(d.review).toMatchObject({ kind: 'cancellation_proposed', severity: 'critical' });
      expect(d.review.payload.details).toEqual({
        void_status_reported: [`s1:${status}`, `s2:${status}`],
      });
    },
  );
});

describe('R8 corrections', () => {
  const resulted = {
    status: 'finished' as const,
    resultedAt: new Date(NOW - HOUR_MS),
    score: score(2, 1),
  };
  it('the same score again changes nothing', () => {
    expect(decide([A, B], { event: resulted })).toEqual({
      action: 'none',
      reason: 'already_resulted',
    });
  });

  it('one current observation with another score opens result_correction', () => {
    const d = decide([A, resultObs({ source: 's2', score: score(2, 2) })], { event: resulted });
    expect(d.action).toBe('hold');
    if (d.action !== 'hold') return;
    expect(d.review).toMatchObject({ kind: 'result_correction', severity: 'critical' });
    expect(d.review.payload).toMatchObject({
      appliedStatus: 'finished',
      appliedScore: { home: 2, away: 1, htHome: null, htAway: null },
    });
  });

  it('a void status after a finished result is a correction; void after void is not', () => {
    const d = decide([resultObs({ source: 's1', status: 'abandoned' })], { event: resulted });
    expect(kinds(d)).toEqual(['result_correction']);
    const voided = { status: 'cancelled' as const, resultedAt: new Date(NOW), score: null };
    expect(
      decide([resultObs({ source: 's1', status: 'postponed' })], { event: voided }).action,
    ).toBe('none');
    expect(kinds(decide([A], { event: voided }))).toEqual(['result_correction']);
  });

  it('half time counts only when the event needs it, and only when a source gives it', () => {
    const ht = { ...resulted, score: score(2, 1, [1, 0]), needsHalfTimeScore: true };
    expect(
      kinds(decide([resultObs({ source: 's1', score: score(2, 1, [0, 0]) })], { event: ht })),
    ).toEqual(['result_correction']);
    expect(decide([resultObs({ source: 's1', score: score(2, 1) })], { event: ht }).action).toBe(
      'none',
    );
    const noHt = { ...ht, needsHalfTimeScore: false };
    expect(
      decide([resultObs({ source: 's1', score: score(2, 1, [0, 0]) })], { event: noHt }).action,
    ).toBe('none');
  });
});

describe('R9 impact', () => {
  it('items asking for a result decision carry the exposure as decimal strings', () => {
    const d = decide([A, B], { policy: { autoResults: false } });
    expect(d.action === 'hold' && d.review.payload.exposure).toEqual({
      openBets: 3,
      totalStake: '12345',
    });
    const unknown = decide([A, B], { policy: { autoResults: false }, exposure: null });
    expect(unknown.action === 'hold' && unknown.review.payload.exposure).toBeNull();
  });

  it('every result item kind carries it; the basis notice does not need it', () => {
    const d = decide([A, B, resultObs({ source: 's3', status: 'cancelled' })]);
    for (const review of reviewsOf(d))
      expect(review.payload.exposure).toEqual({ openBets: 3, totalStake: '12345' });
    const basis = decide([resultObs({ source: 's1', basis: 'unknown' })]);
    expect(basis.action === 'hold' && 'exposure' in basis.review.payload).toBe(false);
  });
});

describe('R10 basis', () => {
  it('opens score_basis_unknown once per fixture and never applies automatically', () => {
    const odd = [
      resultObs({ source: 's3', basis: 'unknown' }),
      resultObs({ source: 's4', basis: 'includes_extra_time' }),
    ];
    const d = decide([A, B, ...odd]);
    expect(d.action).toBe('hold');
    expect(kinds(d)).toEqual(['result_ready', 'score_basis_unknown']);
    expect(reviewsOf(d).map((r) => r.subjectKey)).toEqual([FEED_REF, FEED_REF]);
  });

  it('scores of another basis alone are held, even where extra time is impossible', () => {
    const d = decide(
      [
        resultObs({ source: 's1', basis: 'includes_extra_time' }),
        resultObs({ source: 's2', basis: 'unknown' }),
      ],
      {
        policy: { extraTime: false },
      },
    );
    expect(kinds(d)).toEqual(['score_basis_unknown']);
  });
});

/**
 * S-4 (docs/feed-quality-plan.md section 7): a cup score of The Odds API has basis `unknown`
 * (adapter rule A10), because /scores never says whether extra time or penalties were played.
 * Such a score never votes, is never the second upstream, and never lets the gate apply by itself,
 * whatever the competition's flags (the worst case below: auto results on, extra time off).
 */
describe('S-4 cup scores of unknown basis (R10)', () => {
  const careless = { policy: { autoResults: true, enabled: true, extraTime: false } };
  const oddsApi = (over: Partial<Parameters<typeof resultObs>[0]> = {}) =>
    resultObs({ source: 'odds-cup', upstream: 'TheOddsAPI', basis: 'unknown', ...over });
  const footballData = (over: Partial<Parameters<typeof resultObs>[0]> = {}) =>
    resultObs({ source: 'fd-cup', upstream: 'football-data.org', ...over });

  it('a cup score from The Odds API alone is never applied, however long it stands', () => {
    for (const now of [END, NOW, END + UNVERIFIED_AFTER_MS, END + 3 * UNVERIFIED_AFTER_MS]) {
      const d = decide([oddsApi()], { ...careless, now });
      expect(d.action).toBe('hold');
      expect(kinds(d)).toEqual(['score_basis_unknown']);
      expect(reasons(d)).toEqual(['score_basis_not_regular_time']);
      if (d.action === 'hold') {
        expect(d.review.payload.details).toEqual({
          score_basis_not_regular_time: ['odds-cup:unknown'],
        });
      }
    }
  });

  it('a regular-time score plus an agreeing unknown one is one upstream, not two', () => {
    const obs = [footballData(), oddsApi()];
    // Before R6's waiting time: only the basis notice, no result to confirm.
    const early = decide(obs, careless);
    expect(early.action).toBe('hold');
    expect(kinds(early)).toEqual(['score_basis_unknown']);
    // After it: a person may confirm the regular-time score, which rests on football-data.org only.
    const late = decide(obs, { ...careless, now: END + UNVERIFIED_AFTER_MS });
    expect(kinds(late)).toEqual(['result_unverified', 'score_basis_unknown']);
    if (late.action !== 'hold') return;
    expect(late.review.payload).toMatchObject({
      score: { home: 2, away: 1 },
      upstreams: ['football-data.org'],
    });
    expect(
      (late.review.payload.sources as Array<{ sourceId: string }>).map((v) => v.sourceId),
    ).toEqual(['fd-cup']);
  });

  it('two regular-time upstreams still go to a person while an unknown score stands beside them', () => {
    const obs = [footballData(), resultObs({ source: 's2' }), oddsApi()];
    const d = decide(obs, careless);
    expect(d.action).toBe('hold');
    expect(kinds(d)).toEqual(['result_ready', 'score_basis_unknown']);
    // Without the unknown score the same two upstreams apply (a league match, unchanged).
    expect(decide([footballData(), resultObs({ source: 's2' })], careless).action).toBe('apply');
  });

  it('a score after extra time that differs from the regular-time one is a conflict', () => {
    // football-data.org: 1-1 in regular time; The Odds API: 2-1, perhaps after extra time. The
    // scores disagree (R3), so a person looks; nothing is applied.
    const d = decide([footballData({ score: score(1, 1) }), oddsApi()], careless);
    expect(d.action).toBe('hold');
    expect(kinds(d)).toEqual(['result_conflict', 'score_basis_unknown']);
  });

  it('football-data.org marking extra time leaves nothing to vote: the basis notice only', () => {
    const d = decide([footballData({ basis: 'includes_extra_time' }), oddsApi()], careless);
    expect(kinds(d)).toEqual(['score_basis_unknown']);
    expect(d.action === 'hold' && d.review.payload.details).toEqual({
      score_basis_not_regular_time: ['fd-cup:includes_extra_time', 'odds-cup:unknown'],
    });
  });

  it('adding a score that is not known to be regular time never yields apply (property)', () => {
    let applyBefore = 0;
    fc.assert(
      fc.property(
        anyScenario,
        fc.constantFrom<'unknown' | 'includes_extra_time'>('unknown', 'includes_extra_time'),
        fc.constantFrom('s1', 's2', 's5', 'odds-cup'),
        fc.integer({ min: 0, max: FULL_TIMES.length - 1 }),
        fc.integer({ min: -HOUR_MS, max: 0 }),
        (s, basis, source, ft, changedOff) => {
          const observations = s.specs.map(build);
          if (run(s, observations).action === 'apply') applyBefore++;
          const [home, away] = FULL_TIMES[ft] ?? [2, 1];
          const extra = resultObs({
            source,
            upstream: source === 'odds-cup' ? 'TheOddsAPI' : undefined,
            score: score(home, away),
            basis,
            changedAt: END + changedOff,
          });
          expect(run(s, [...observations, extra]).action).not.toBe('apply');
        },
      ),
      { numRuns: 500 },
    );
    // The property is not vacuous: without the extra score some scenarios do apply.
    expect(applyBefore).toBeGreaterThan(20);
  });

  it('marking one source’s scores unknown never turns a non-apply into apply (property)', () => {
    fc.assert(
      fc.property(anyScenario, fc.nat(), (s, pick) => {
        const observations = s.specs.map(build);
        const ids = [...new Set(observations.map((o) => o.obs.sourceId))];
        const target = ids[pick % Math.max(ids.length, 1)];
        if (target === undefined) return;
        const relabelled = observations.map((o) =>
          o.obs.sourceId === target
            ? { ...o, obs: { ...o.obs, scoreBasis: 'unknown' as const } }
            : o,
        );
        const before = run(s, observations).action;
        const after = run(s, relabelled).action;
        if (before !== 'apply') expect(after).not.toBe('apply');
        // A finished score of the relabelled source now blocks automatic application, unless it is
        // mr-p's beside API-Football's regular-time score (R27: API-Football decides; mr-p's score
        // of another basis does not vote and, when it differs, is overruled).
        const supported = relabelled.some(
          (o) => belongs(o) && isApiFootball(o) && finishedRegular(o),
        );
        if (
          relabelled.some(
            (o) =>
              o.obs.sourceId === target &&
              o.obs.status === 'finished' &&
              o.names.homeTeamId === NAMES.homeTeamId &&
              !(supported && isMrp(o)),
          )
        ) {
          expect(after).not.toBe('apply');
        }
      }),
      { numRuns: 500 },
    );
  });
});

describe('R11 idempotent', () => {
  it('the same input gives the same decision, and the applied result is not applied again', () => {
    expect(decide([A, B])).toEqual(decide([A, B]));
    const d = decide([A, B]);
    if (d.action !== 'apply') throw new Error('expected apply');
    const after = { status: 'finished' as const, resultedAt: new Date(NOW), score: d.score };
    expect(decide([A, B], { event: after })).toEqual({
      action: 'none',
      reason: 'already_resulted',
    });
  });
});

describe('fail closed on bad input', () => {
  const broken = (mutate: (o: ResolvedObservation<ResultObservation>) => void) => {
    const o = resultObs({ source: 's3' });
    mutate(o);
    return decide([A, B, o]);
  };
  it.each([
    [
      'NaN kickoff',
      (o: ResolvedObservation<ResultObservation>) => (o.obs.kickoff = new Date(Number.NaN)),
    ],
    ['NaN changedAt', (o: ResolvedObservation<ResultObservation>) => (o.changedAt = new Date('x'))],
    ['finished without score', (o: ResolvedObservation<ResultObservation>) => (o.obs.score = null)],
    [
      'half time above full time',
      (o: ResolvedObservation<ResultObservation>) => (o.obs.score = score(1, 0, [2, 0])),
    ],
    ['negative goals', (o: ResolvedObservation<ResultObservation>) => (o.obs.score = score(-1, 0))],
    [
      'unknown status',
      (o: ResolvedObservation<ResultObservation>) =>
        ((o.obs as { status: string }).status = 'live'),
    ],
    ['blank upstream', (o: ResolvedObservation<ResultObservation>) => (o.upstream = ' ')],
    [
      'wrong kind',
      (o: ResolvedObservation<ResultObservation>) => ((o.obs as { kind: string }).kind = 'fixture'),
    ],
  ])('%s holds result_conflict', (_name, mutate) => {
    const d = broken(mutate);
    expect(d.action === 'hold' && d.review.kind).toBe('result_conflict');
    expect(reasons(d)).toEqual(['invalid_observation']);
  });

  it('an invalid event row holds; an invalid clock or policy is a programmer error', () => {
    const d = decide([A, B], { event: { startTime: new Date(Number.NaN) } });
    expect(reasons(d)).toEqual(['invalid_event']);
    expect(() => decide([A, B], { now: Number.NaN })).toThrow(RangeError);
    expect(() => decide([A, B], { policy: { competitionId: 'other' } })).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------------------
// Properties

const SOURCES: readonly (readonly [string, string])[] = [
  ['s1', 'u1'],
  ['s2', 'u2'],
  ['s3', 'u1'],
  ['s4', ' U2 '],
  ['s5', 'u3'],
  // R6a: may decide alone.
  ['s6', 'api-sports'],
  ['s7', ' API-Sports'],
  // R17: the boards' scores of our matches may decide alone too; mr-r's basis is read per match.
  ['s8', 'pissbett'],
  ['s10', 'meribets'],
];
const decidesAlone = (upstream: string): boolean =>
  SINGLE_SOURCE_RESULT_UPSTREAMS.has(upstream.trim().toLowerCase());
const FULL_TIMES = [
  [2, 1],
  [1, 1],
  [0, 0],
] as const;

const obsSpec = fc.record({
  src: fc.integer({ min: 0, max: SOURCES.length - 1 }),
  status: fc.constantFrom(
    'finished',
    'finished',
    'finished',
    'cancelled',
    'postponed',
    'abandoned',
  ),
  ft: fc.integer({ min: 0, max: FULL_TIMES.length - 1 }),
  ht: fc.constantFrom<[number, number] | null>(null, [0, 0], [1, 0]),
  basis: fc.constantFrom(
    'regular_time',
    'regular_time',
    'regular_time',
    'unknown',
    'includes_extra_time',
  ),
  kickoffOff: fc.constantFrom(0, 0, 0, 0, 4 * MINUTE_MS, -KICKOFF_TOLERANCE_MS, 6 * MINUTE_MS),
  changedOff: fc.integer({ min: -HOUR_MS, max: 8 * HOUR_MS }),
  foreign: fc.constantFrom(false, false, false, false, false, false, false, true),
});
type ObsSpec = typeof obsSpec extends fc.Arbitrary<infer T> ? T : never;

function build(spec: ObsSpec): ResolvedObservation<ResultObservation> {
  const [source, upstream] = SOURCES[spec.src] ?? ['s1', 'u1'];
  const [home, away] = FULL_TIMES[spec.ft] ?? [2, 1];
  const ht = spec.ht !== null && spec.ht[0] <= home && spec.ht[1] <= away ? spec.ht : undefined;
  return resultObs({
    source,
    upstream,
    status: spec.status,
    score: spec.status === 'finished' ? score(home, away, ht) : null,
    basis: spec.basis,
    kickoff: KICKOFF + spec.kickoffOff,
    changedAt: END + spec.changedOff,
    names: spec.foreign ? { homeTeamId: 'team-x' } : {},
  });
}

const scenario = fc.record({
  specs: fc.array(obsSpec, { maxLength: 6 }),
  nowOff: fc.integer({ min: -30 * MINUTE_MS, max: 8 * HOUR_MS }),
  needsHalfTime: fc.boolean(),
  autoResults: fc.boolean(),
  enabled: fc.boolean(),
  extraTime: fc.boolean(),
  confirmMs: fc.constantFrom(0, MIN_RESULT_CONFIRM_MS, DEFAULT_RESULT_CONFIRM_MS, 30 * MINUTE_MS),
});
type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never;

/** Mostly agreeing, stable observations: the inputs where a mistake would become an apply. */
const likely = <T>(usual: T, ...rare: T[]): fc.Arbitrary<T> =>
  fc.oneof(
    { weight: 9, arbitrary: fc.constant(usual) },
    { weight: 1, arbitrary: fc.constantFrom(usual, ...rare) },
  );
const agreeingSpec = fc.record({
  src: fc.integer({ min: 0, max: SOURCES.length - 1 }),
  status: likely<ObsSpec['status']>('finished', 'cancelled'),
  ft: likely(0, 1),
  ht: fc.constantFrom<[number, number] | null>(null, [1, 0]),
  basis: likely<ObsSpec['basis']>('regular_time', 'unknown'),
  kickoffOff: likely(0, 6 * MINUTE_MS),
  changedOff: fc.integer({ min: -HOUR_MS, max: 0 }),
  foreign: likely(false, true),
});
const agreeingScenario = fc.record({
  specs: fc.array(agreeingSpec, { minLength: 2, maxLength: 5 }),
  nowOff: fc.integer({ min: 0, max: 8 * HOUR_MS }),
  needsHalfTime: fc.boolean(),
  autoResults: likely(true, false),
  enabled: likely(true, false),
  extraTime: likely(false, true),
  confirmMs: fc.constantFrom(0, MIN_RESULT_CONFIRM_MS, DEFAULT_RESULT_CONFIRM_MS, 30 * MINUTE_MS),
});
const anyScenario = fc.oneof(scenario, agreeingScenario);

function run(s: Scenario, observations = s.specs.map(build)): ResultDecision {
  return decide(observations, {
    now: END + s.nowOff,
    event: { needsHalfTimeScore: s.needsHalfTime },
    policy: { autoResults: s.autoResults, enabled: s.enabled, extraTime: s.extraTime },
    confirmMs: s.confirmMs,
  });
}

const belongs = (o: ResolvedObservation<ResultObservation>): boolean =>
  o.names.homeTeamId === NAMES.homeTeamId;
/** R27: API-Football supports mr-p's results. */
const isApiFootball = (o: ResolvedObservation<ResultObservation>): boolean =>
  o.upstream.trim().toLowerCase() === 'api-sports';
const isMrp = (o: ResolvedObservation<ResultObservation>): boolean =>
  SUPPORTED_BOARD_UPSTREAMS.has(o.upstream.trim().toLowerCase());
const finishedRegular = (o: ResolvedObservation<ResultObservation>): boolean =>
  o.obs.status === 'finished' && o.obs.scoreBasis === 'regular_time';

/** A source whose every observation is clean and agrees with every other finished observation. */
function agreeingSources(
  s: Scenario,
  observations: ResolvedObservation<ResultObservation>[],
): string[] {
  const nowMs = END + s.nowOff;
  const confirm = Math.max(s.confirmMs, MIN_RESULT_CONFIRM_MS);
  const mine = observations.filter(belongs);
  const finished = mine.filter((o) => o.obs.status === 'finished');
  // An observation of an upstream that may decide alone has stood long enough only once R6a's wait
  // has passed too: before that it still delays a lone score (R6a waits for every observation).
  const stand = (o: ResolvedObservation<ResultObservation>): number =>
    decidesAlone(o.upstream) ? Math.max(confirm, SINGLE_SOURCE_CONFIRM_MS) : confirm;
  const clean = (o: ResolvedObservation<ResultObservation>): boolean => {
    const sc = o.obs.score;
    return (
      o.obs.status === 'finished' &&
      sc !== null &&
      o.obs.scoreBasis === 'regular_time' &&
      // R1b (G5): agreeing on the kickoff means with every other observation of the match, which
      // may all give another kickoff than the event's.
      mine.every(
        (other) =>
          Math.abs(other.obs.kickoff.getTime() - o.obs.kickoff.getTime()) <= KICKOFF_TOLERANCE_MS,
      ) &&
      Math.max(o.changedAt.getTime(), o.firstSeenAt.getTime()) + stand(o) <= nowMs &&
      (!s.needsHalfTime || sc.htHome !== null) &&
      finished.every((other) => {
        const os = other.obs.score;
        if (os === null || os.home !== sc.home || os.away !== sc.away) return false;
        if (!s.needsHalfTime || os.htHome === null) return true;
        return os.htHome === sc.htHome && os.htAway === sc.htAway;
      })
    );
  };
  const ids = new Set(mine.map((o) => o.obs.sourceId));
  return [...ids].filter((id) => mine.filter((o) => o.obs.sourceId === id).every(clean));
}

describe('properties', () => {
  it('permuting the observations never changes the decision', () => {
    fc.assert(
      fc.property(
        anyScenario.chain((s) =>
          fc.tuple(fc.constant(s), fc.shuffledSubarray(s.specs, { minLength: s.specs.length })),
        ),
        ([s, shuffled]) => {
          expect(run(s, shuffled.map(build))).toEqual(run(s));
        },
      ),
      { numRuns: 400 },
    );
  });

  it('duplicating an observation never changes the decision (never adds a vote)', () => {
    fc.assert(
      fc.property(anyScenario, fc.nat(), (s, pick) => {
        const observations = s.specs.map(build);
        const copy = observations[pick % Math.max(observations.length, 1)];
        if (copy === undefined) return;
        expect(run(s, [...observations, copy])).toEqual(run(s, observations));
      }),
      { numRuns: 400 },
    );
  });

  it('adding a dissenting observation never yields apply', () => {
    const dissent = fc.oneof(
      fc
        .constantFrom('cancelled', 'abandoned', 'postponed')
        .map((status) => ({ status, score: null })),
      fc.constant({ status: 'finished' as const, score: score(5, 5) }),
    );
    fc.assert(
      fc.property(anyScenario, dissent, fc.constantFrom('s1', 's2', 's9'), (s, d, source) => {
        const extra = resultObs({
          source,
          upstream: `up-${source}`,
          status: d.status,
          score: d.score,
        });
        const decision = run(s, [...s.specs.map(build), extra]);
        expect(decision.action).not.toBe('apply');
      }),
      { numRuns: 500 },
    );
  });

  it('removing an agreeing source never turns a hold, wait or none into apply', () => {
    let removals = 0;
    fc.assert(
      fc.property(anyScenario, fc.nat(), (s, pick) => {
        const observations = s.specs.map(build);
        if (run(s, observations).action === 'apply') return;
        const agreeing = agreeingSources(s, observations);
        const removed = agreeing[pick % Math.max(agreeing.length, 1)];
        if (removed === undefined) return;
        const rest = observations.filter((o) => o.obs.sourceId !== removed);
        removals++;
        expect(run(s, rest).action).not.toBe('apply');
      }),
      { numRuns: 500 },
    );
    expect(removals).toBeGreaterThan(20);
  });

  it('an apply satisfies R1-R5 when recomputed independently', () => {
    let applies = 0;
    fc.assert(
      fc.property(anyScenario, (s) => {
        const observations = s.specs.map(build);
        const decision = run(s, observations);
        if (decision.action !== 'apply') return;
        applies++;
        const nowMs = END + s.nowOff;
        expect(KICKOFF + MIN_MATCH_DURATION_MS).toBeLessThanOrEqual(nowMs);
        expect([s.autoResults, s.enabled]).toEqual([true, true]);
        const mine = observations.filter(belongs);
        const since = (o: (typeof mine)[number]): number =>
          Math.max(o.changedAt.getTime(), o.firstSeenAt.getTime());
        const confirm = Math.max(s.confirmMs, MIN_RESULT_CONFIRM_MS);
        // R27: beside API-Football's regular-time score, mr-p's other score is overruled (and named
        // in the decision) or, of another basis, set aside: neither votes. API-Football's scores
        // then stood BOARD_OVERRULED_CONFIRM_MS.
        const supported = mine.some((o) => isApiFootball(o) && finishedRegular(o));
        const overruledIds = new Set((decision.overruled ?? []).map((v) => v.sourceId));
        const aside = (o: (typeof mine)[number]): boolean =>
          supported &&
          isMrp(o) &&
          (o.obs.scoreBasis !== 'regular_time' || overruledIds.has(o.obs.sourceId));
        if (decision.overruled !== undefined) {
          expect(supported).toBe(true);
          expect(decision.overruled.length).toBeGreaterThan(0);
          for (const v of decision.overruled) {
            expect(SUPPORTED_BOARD_UPSTREAMS.has(v.upstream)).toBe(true);
            const sameFullTime =
              v.score.home === decision.score.home && v.score.away === decision.score.away;
            const sameHalfTime =
              !s.needsHalfTime ||
              v.score.htHome === null ||
              (v.score.htHome === decision.score.htHome &&
                v.score.htAway === decision.score.htAway);
            expect(sameFullTime && sameHalfTime).toBe(false);
          }
          for (const o of mine.filter(isApiFootball)) {
            expect(since(o) + Math.max(BOARD_OVERRULED_CONFIRM_MS, confirm)).toBeLessThanOrEqual(
              nowMs,
            );
          }
        }
        const counted = mine.filter((o) => !aside(o));
        // R5a: with extra time on, only upstreams that read each match's basis vote (R27: and
        // mr-p's score confirmed on time, CUP_CONFIRMED_ON_TIME_MS after the kickoff).
        const key = (o: (typeof mine)[number]): string => o.upstream.trim().toLowerCase();
        const onTime = (o: (typeof mine)[number]): boolean =>
          isMrp(o) &&
          since(o) <= Math.min(KICKOFF, o.obs.kickoff.getTime()) + CUP_CONFIRMED_ON_TIME_MS;
        const voters = s.extraTime
          ? counted.filter((o) => PER_MATCH_BASIS_UPSTREAMS.has(key(o)) || onTime(o))
          : counted;
        if (s.extraTime) expect(voters.length).toBeGreaterThan(0);
        // R2: the full time has two upstreams among the voters; a needed half time comes from at
        // least one of them (checked below against every score that gives one). R6a: or one
        // upstream that may decide alone (API-Football, a board: R17), its scores unchanged for
        // R6a's wait, every other observation for R4's.
        const upstreams = new Set(voters.map(key));
        if (upstreams.size === 1) {
          expect(decidesAlone([...upstreams][0]!)).toBe(true);
          const stand = Math.max(SINGLE_SOURCE_CONFIRM_MS, confirm);
          for (const o of mine) {
            expect(
              Math.max(o.changedAt.getTime(), o.firstSeenAt.getTime()) +
                (voters.includes(o) ? stand : confirm),
            ).toBeLessThanOrEqual(nowMs);
          }
        } else {
          expect(upstreams.size).toBeGreaterThanOrEqual(2);
        }
        if (s.needsHalfTime) expect(decision.score.htHome).not.toBeNull();
        // Every observation of the match stood the R4 wait.
        for (const o of mine) expect(since(o) + confirm).toBeLessThanOrEqual(nowMs);
        // R27: with API-Football's result at the event's start, mr-p's kickoff is not weighed.
        const apiAtStart = mine.some(
          (o) =>
            isApiFootball(o) && Math.abs(o.obs.kickoff.getTime() - KICKOFF) <= KICKOFF_TOLERANCE_MS,
        );
        const timed = apiAtStart ? mine.filter((o) => !isMrp(o)) : mine;
        // R1 at the event's start, or R1b: one other, later kickoff that two upstreams give (the
        // scenarios carry open bets).
        const moved = resultKickoffMove(timed, new Date(KICKOFF), EXPOSURE);
        for (const o of timed) {
          if (moved === null) {
            expect(Math.abs(o.obs.kickoff.getTime() - KICKOFF)).toBeLessThanOrEqual(
              KICKOFF_TOLERANCE_MS,
            );
          } else {
            expect(moved).toBeGreaterThan(KICKOFF);
            expect(upstreams.size).toBeGreaterThanOrEqual(2);
          }
        }
        for (const o of counted) {
          expect(o.obs.status).toBe('finished');
          expect(o.obs.scoreBasis).toBe('regular_time');
          expect([o.obs.score?.home, o.obs.score?.away]).toEqual([
            decision.score.home,
            decision.score.away,
          ]);
          if (s.needsHalfTime && o.obs.score?.htHome !== null) {
            expect([o.obs.score?.htHome, o.obs.score?.htAway]).toEqual([
              decision.score.htHome,
              decision.score.htAway,
            ]);
          }
        }
      }),
      { numRuns: 1000 },
    );
    expect(applies).toBeGreaterThan(20);
  });

  it('sources of one upstream never produce an apply', () => {
    fc.assert(
      fc.property(anyScenario, (s) => {
        const sameUpstream = s.specs.map((spec) => ({ ...spec, src: spec.src % 2 === 0 ? 0 : 2 }));
        expect(run(s, sameUpstream.map(build)).action).not.toBe('apply');
      }),
      { numRuns: 400 },
    );
  });

  it('no observation at all never changes anything', () => {
    fc.assert(
      fc.property(scenario, fc.boolean(), (s, resulted) => {
        const event = resulted
          ? { status: 'finished' as const, resultedAt: new Date(END), score: score(2, 1) }
          : {};
        const d = decide([], {
          now: END + s.nowOff,
          event,
          policy: { autoResults: s.autoResults },
        });
        expect(d.action).toBe('none');
      }),
    );
  });
});
