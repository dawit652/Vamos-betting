import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DAY_MS,
  FIXTURE_HORIZON_MS,
  HOUR_MS,
  KICKOFF_TOLERANCE_MS,
  MATCH_WINDOW_MS,
  MIN_LEAD_MS,
  MINUTE_MS,
  PAST_START_MOVE_MAX_MS,
  SMALL_SHIFT_MS,
} from '../constants';
import type {
  CompetitionPolicy,
  ExistingEvent,
  FixtureObservation,
  ResolvedObservation,
} from '../types';
import { countIndependent } from './confirmation';
import { decideFixture, holdSeveralClusters, type FixtureDecision } from './fixture';
import { reviewsOf } from './review';
import { FEED_REF, fixtureObs, KICKOFF, makeEvent, makePolicy, NAMES } from './testkit';

const NOW = KICKOFF - 3 * DAY_MS;

interface Opts {
  candidates?: ExistingEvent[];
  policy?: Partial<CompetitionPolicy>;
  now?: number;
  calibrated?: boolean;
  pricesSane?: boolean;
  /** Rule K2 input; the gate tests default it to true. */
  kickoffConfirmed?: boolean;
}

function decide(
  observations: readonly ResolvedObservation<FixtureObservation>[],
  opts: Opts = {},
): FixtureDecision {
  return decideFixture({
    observations,
    candidates: opts.candidates ?? [],
    policy: makePolicy(opts.policy),
    now: new Date(opts.now ?? NOW),
    calibrated: opts.calibrated ?? true,
    pricesSane: opts.pricesSane ?? true,
    kickoffConfirmed: opts.kickoffConfirmed ?? true,
  });
}

const reasons = (d: FixtureDecision): string[] =>
  reviewsOf(d).flatMap((r) => r.payload.reasons as string[]);
const at = (source: string, offset: number, upstream?: string) =>
  fixtureObs({
    source,
    kickoff: KICKOFF + offset,
    ...(upstream === undefined ? {} : { upstream }),
  });

describe('F2 create', () => {
  it('creates a fixture the sources agree on, with betting closed', () => {
    const d = decide([at('s1', 0), at('s2', 0)]);
    expect(d).toEqual({
      action: 'create',
      feedRef: FEED_REF,
      competitionId: NAMES.competitionId,
      homeTeamId: NAMES.homeTeamId,
      awayTeamId: NAMES.awayTeamId,
      kickoff: new Date(KICKOFF),
      bettingOpen: false,
      sources: ['s1', 's2'],
      openBetting: false,
      review: expect.objectContaining({ kind: 'odds_approval', subjectKey: FEED_REF }) as unknown,
    });
  });

  it('the window is (now + MIN_LEAD_MS, now + FIXTURE_HORIZON_MS]', () => {
    const kick = (ms: number) =>
      decide([fixtureObs({ source: 's1', kickoff: ms })], { now: ms - MIN_LEAD_MS }).action;
    expect(kick(KICKOFF)).toBe('none');
    expect(decide([at('s1', 0)], { now: KICKOFF - MIN_LEAD_MS - 1 }).action).toBe('create');
    expect(decide([at('s1', 0)], { now: KICKOFF - FIXTURE_HORIZON_MS }).action).toBe('create');
    expect(decide([at('s1', 0)], { now: KICKOFF - FIXTURE_HORIZON_MS - 1 })).toEqual({
      action: 'none',
      reason: 'outside_window',
    });
    expect(decide([at('s1', 0)], { now: KICKOFF + HOUR_MS }).action).toBe('none');
  });

  it('sources must agree within KICKOFF_TOLERANCE_MS; the earliest kickoff is created', () => {
    expect(decide([at('s1', 0), at('s2', KICKOFF_TOLERANCE_MS)])).toMatchObject({
      action: 'create',
      kickoff: new Date(KICKOFF),
    });
    const d = decide([at('s1', 0), at('s2', KICKOFF_TOLERANCE_MS + 1)]);
    expect(d.action === 'hold' && d.review.kind).toBe('fixture_conflict');
    expect(reasons(d)).toEqual(['kickoff_disagreement']);
  });

  describe('F2m a majority of independent upstreams answers a disagreement (G3, 4 Dec 2026)', () => {
    const LATER = 2 * HOUR_MS + 30 * MINUTE_MS;

    it('creates at the majority kickoff when the lone dissent is later', () => {
      const d = decide([at('af', 0), at('fd', 0), at('of', LATER)]);
      expect(d).toMatchObject({ action: 'create', kickoff: new Date(KICKOFF), feedRef: FEED_REF });
      expect(d.action === 'create' && d.sources).toEqual(['af', 'fd', 'of']);
    });

    it('creates at the earliest kickoff when the lone dissent is earlier (D3: closes early)', () => {
      const d = decide([at('af', LATER), at('fd', LATER), at('of', 0)]);
      expect(d).toMatchObject({ action: 'create', kickoff: new Date(KICKOFF) });
    });

    it('one against one, or two of one upstream against one, is still a conflict', () => {
      expect(reasons(decide([at('fd', 0), at('of', LATER)]))).toEqual(['kickoff_disagreement']);
      expect(reasons(decide([at('a1', 0, 'up-a'), at('a2', 0, 'up-a'), at('of', LATER)]))).toEqual([
        'kickoff_disagreement',
      ]);
    });

    it('two against two, or an upstream on both sides, is still a conflict', () => {
      const tie = [at('af', 0), at('fd', 0), at('of', LATER), at('xx', LATER)];
      expect(reasons(decide(tie))).toEqual(['kickoff_disagreement']);
      const split = [at('af', 0), at('fd', 0, 'up-x'), at('of', LATER, 'up-x')];
      expect(reasons(decide(split))).toEqual(['kickoff_disagreement']);
    });

    it('the majority must agree within KICKOFF_TOLERANCE_MS among themselves', () => {
      const spread = [at('af', 0), at('fd', KICKOFF_TOLERANCE_MS + 1), at('of', LATER)];
      expect(reasons(decide(spread))).toEqual(['kickoff_disagreement']);
      const close = [at('af', 0), at('fd', KICKOFF_TOLERANCE_MS), at('of', LATER)];
      expect(decide(close)).toMatchObject({ action: 'create', kickoff: new Date(KICKOFF) });
    });
  });

  it('needs a scheduled observation; a postponement next to it is a conflict', () => {
    const postponed = fixtureObs({ source: 's2', status: 'postponed' });
    expect(decide([postponed])).toEqual({ action: 'none', reason: 'not_scheduled' });
    expect(reasons(decide([at('s1', 0), postponed]))).toEqual(['status_disagreement']);
  });

  it('a disabled policy creates nothing but still raises conflicts (shadow mode)', () => {
    expect(decide([at('s1', 0)], { policy: { enabled: false } })).toEqual({
      action: 'none',
      reason: 'policy_disabled',
    });
    expect(decide([at('s1', 0), at('s2', HOUR_MS)], { policy: { enabled: false } }).action).toBe(
      'hold',
    );
  });

  it('the feed ref carries the UTC day of the created kickoff', () => {
    const late = Date.parse('2026-11-01T23:58:00.000Z');
    const d = decide([
      fixtureObs({ source: 's1', kickoff: late }),
      fixtureObs({ source: 's2', kickoff: late + 3 * MINUTE_MS }),
    ]);
    expect(d.action === 'create' && d.feedRef).toBe('fx|comp-1|team-h|team-a|2026-11-01');
  });
});

describe('F3 match an existing event', () => {
  const event = makeEvent();
  it('several candidates are ambiguous: nothing applied', () => {
    const d = decide([at('s1', HOUR_MS), at('s2', HOUR_MS)], {
      candidates: [event, makeEvent({ eventId: 'ev-2', feedRef: 'fx|other' })],
    });
    expect(d.action).toBe('hold');
    expect(reasons(d)).toEqual(['ambiguous_match']);
  });

  it('a candidate that does not fit the cluster is a conflict, never a new event', () => {
    for (const candidate of [
      makeEvent({ homeTeamId: 'team-x' }),
      makeEvent({ startTime: new Date(KICKOFF + MATCH_WINDOW_MS + 1) }),
      makeEvent({ startTime: new Date(Number.NaN) }),
    ]) {
      expect(reasons(decide([at('s1', 0)], { candidates: [candidate] }))).toEqual([
        'candidate_mismatch',
      ]);
    }
    // Exactly MATCH_WINDOW_MS away still matches: the move is then judged by F4 (one source, earlier: held).
    const edge = decide([at('s1', 0)], {
      candidates: [makeEvent({ startTime: new Date(KICKOFF + MATCH_WINDOW_MS) })],
    });
    expect(edge.action === 'hold' && edge.review.kind).toBe('kickoff_change');
  });

  it('the same candidate twice is one candidate; a mixed cluster is a conflict', () => {
    expect(decide([at('s1', 0)], { candidates: [event, { ...event }] })).toEqual({
      action: 'none',
      reason: 'unchanged',
    });
    const mixed = [at('s1', 0), fixtureObs({ source: 's2', names: { awayTeamId: 'team-x' } })];
    expect(reasons(decide(mixed))).toEqual(['mixed_cluster']);
  });
});

describe('F4 kickoff change', () => {
  const event = makeEvent();
  const withEvent = (over: Partial<ExistingEvent> = {}, opts: Opts = {}) => ({
    ...opts,
    candidates: [makeEvent(over)],
  });
  /** An event with betting closed: the only kind F4b moves (K4). */
  const closedEvent = (over: Partial<ExistingEvent> = {}, opts: Opts = {}) =>
    withEvent({ bettingOpen: false, ...over }, opts);

  it('changes within KICKOFF_TOLERANCE_MS are no change', () => {
    expect(decide([at('s1', KICKOFF_TOLERANCE_MS)], withEvent())).toEqual({
      action: 'none',
      reason: 'unchanged',
    });
    expect(
      decide([at('s1', -KICKOFF_TOLERANCE_MS), at('s2', KICKOFF_TOLERANCE_MS)], withEvent()).action,
    ).toBe('none');
    expect(decide([at('s1', KICKOFF_TOLERANCE_MS + 1)], closedEvent()).action).toBe(
      'update-kickoff',
    );
  });

  it('(a) independent upstreams agreeing apply either way, with or without bets', () => {
    for (const shift of [3 * HOUR_MS, -3 * HOUR_MS, 30 * HOUR_MS]) {
      const d = decide([at('s1', shift), at('s2', shift)], withEvent({ hasBets: true }));
      expect(d).toEqual({
        action: 'update-kickoff',
        eventId: event.eventId,
        feedRef: FEED_REF,
        from: new Date(KICKOFF),
        to: new Date(KICKOFF + shift),
        rule: 'F4a',
        upstreams: ['up-s1', 'up-s2'],
      });
    }
  });

  it('(b) one source may move later by at most SMALL_SHIFT_MS, only without bets', () => {
    expect(decide([at('s1', SMALL_SHIFT_MS)], closedEvent())).toMatchObject({
      action: 'update-kickoff',
      rule: 'F4b',
    });
    const tooFar = decide([at('s1', SMALL_SHIFT_MS + 1)], closedEvent());
    expect(tooFar.action === 'hold' && tooFar.review.kind).toBe('kickoff_change');
    expect(decide([at('s1', HOUR_MS)], closedEvent({ hasBets: true })).action).toBe('hold');
    // Two sources of one upstream are one source.
    expect(
      decide([at('s1', HOUR_MS, 'opta'), at('s2', HOUR_MS, 'OPTA')], closedEvent({ hasBets: true }))
        .action,
    ).toBe('hold');
  });

  it('K4 (b) needs betting closed: with betting open it is a warning kickoff_change (betting_open)', () => {
    for (const shift of [KICKOFF_TOLERANCE_MS + 1, HOUR_MS, SMALL_SHIFT_MS]) {
      const d = decide([at('s1', shift)], withEvent({ bettingOpen: true }));
      expect(d.action).toBe('hold');
      if (d.action !== 'hold') return;
      expect(d.review).toMatchObject({ kind: 'kickoff_change', severity: 'warning' });
      expect(reasons(d)).toEqual(['betting_open']);
    }
    // The same change with betting closed is applied.
    expect(decide([at('s1', HOUR_MS)], withEvent({ bettingOpen: false }))).toMatchObject({
      action: 'update-kickoff',
      rule: 'F4b',
    });
    // (a) is not affected: two independent upstreams still move an event with betting open.
    expect(
      decide([at('s1', HOUR_MS), at('s2', HOUR_MS)], withEvent({ bettingOpen: true })),
    ).toMatchObject({ action: 'update-kickoff', rule: 'F4a' });
    expect(
      decide([at('s1', 3 * HOUR_MS), at('s2', 3 * HOUR_MS)], withEvent({ bettingOpen: true })),
    ).toMatchObject({ action: 'update-kickoff', rule: 'F4a' });
  });

  it('F4 payload: every kickoff_change the gate writes satisfies the contract fields (currentKickoff, proposedKickoff, sources, hasBets)', () => {
    const changed = (ms: number) => new Date(KICKOFF - ms).toISOString();
    const a = fixtureObs({ source: 's2', upstream: 'up-b', kickoff: KICKOFF + 3 * HOUR_MS });
    const b = fixtureObs({ source: 's1', upstream: 'Up-A', kickoff: KICKOFF + 3 * HOUR_MS });
    a.changedAt = new Date(KICKOFF - 2 * HOUR_MS);
    b.changedAt = new Date(KICKOFF - 5 * HOUR_MS);
    const cases: [string, FixtureDecision][] = [
      // needs_independent_sources (one source, too far)
      ['one source, too far', decide([at('s1', 3 * HOUR_MS)], withEvent({ hasBets: true }))],
      // sources_disagree
      ['sources disagree', decide([at('s1', HOUR_MS), at('s2', 3 * HOUR_MS)], withEvent())],
      // policy_disabled
      ['policy off', decide([a, b], { ...withEvent(), policy: { enabled: false } })],
      // event_not_scheduled
      [
        'event postponed',
        decide([at('s1', 7 * DAY_MS)], { candidates: [makeEvent({ status: 'postponed' })] }),
      ],
      // betting_open (K4)
      ['betting open', decide([at('s1', HOUR_MS)], withEvent({ bettingOpen: true }))],
    ];
    for (const [label, d] of cases) {
      expect(d.action, label).toBe('hold');
      if (d.action !== 'hold') return;
      expect(d.review.kind, label).toBe('kickoff_change');
      expect(d.review.payload, label).toMatchObject({
        eventId: event.eventId,
        currentKickoff: new Date(KICKOFF).toISOString(),
        proposedKickoff: expect.any(String) as unknown,
        hasBets: expect.any(Boolean) as unknown,
        sources: expect.any(Array) as unknown,
      });
      expect(Number.isNaN(Date.parse(d.review.payload.proposedKickoff as string)), label).toBe(
        false,
      );
    }
    // The fields themselves: sources are {sourceId, upstream, changedAt}, sorted by sourceId.
    const held = decide([a, b], { ...withEvent({ hasBets: true }), policy: { enabled: false } });
    expect(held.action === 'hold' && held.review.payload).toMatchObject({
      eventId: event.eventId,
      eventStart: new Date(KICKOFF).toISOString(),
      currentKickoff: new Date(KICKOFF).toISOString(),
      proposedKickoff: new Date(KICKOFF + 3 * HOUR_MS).toISOString(),
      hasBets: true,
      sources: [
        { sourceId: 's1', upstream: 'Up-A', changedAt: changed(5 * HOUR_MS) },
        { sourceId: 's2', upstream: 'up-b', changedAt: changed(2 * HOUR_MS) },
      ],
      upstreams: ['up-a', 'up-b'],
    });
  });

  it('an earlier time from one source is never applied, and is critical', () => {
    for (const hasBets of [false, true]) {
      const d = decide([at('s1', -HOUR_MS)], withEvent({ hasBets }));
      expect(d.action).toBe('hold');
      if (d.action !== 'hold') return;
      expect(d.review).toMatchObject({ kind: 'kickoff_change', severity: 'critical' });
      expect(d.review.payload).toMatchObject({
        proposedKickoff: new Date(KICKOFF - HOUR_MS).toISOString(),
      });
    }
  });

  it('a new time at or before now + MIN_LEAD_MS is never applied', () => {
    const now = KICKOFF - 2 * HOUR_MS;
    const to = (offsetFromNow: number) => {
      const t = now + offsetFromNow - KICKOFF;
      return decide([at('s1', t), at('s2', t)], withEvent({}, { now }));
    };
    expect(reasons(to(MIN_LEAD_MS))).toEqual(['new_time_too_close']);
    expect(to(MIN_LEAD_MS + 1).action).toBe('update-kickoff');
  });

  it('an event that starts within MIN_LEAD_MS (or has started) is not moved', () => {
    const obs = [at('s1', HOUR_MS), at('s2', HOUR_MS)];
    expect(reasons(decide(obs, withEvent({}, { now: KICKOFF - MIN_LEAD_MS })))).toEqual([
      'event_about_to_start',
    ]);
    expect(decide(obs, withEvent({}, { now: KICKOFF - MIN_LEAD_MS - 1 })).action).toBe(
      'update-kickoff',
    );
    expect(decide(obs, withEvent({}, { now: KICKOFF + HOUR_MS })).action).toBe('hold');
  });

  it('the new time needs the sources within KICKOFF_TOLERANCE_MS of each other (exactly is agreement)', () => {
    const shift = 3 * HOUR_MS;
    expect(
      decide([at('s1', shift), at('s2', shift + KICKOFF_TOLERANCE_MS)], withEvent()),
    ).toMatchObject({
      action: 'update-kickoff',
      to: new Date(KICKOFF + shift),
    });
    expect(
      reasons(decide([at('s1', shift), at('s2', shift + KICKOFF_TOLERANCE_MS + 1)], withEvent())),
    ).toEqual(['sources_disagree']);
  });

  it('every source must give the new time: one still elsewhere is a conflict', () => {
    const d = decide([at('s1', 3 * HOUR_MS), at('s2', 3 * HOUR_MS), at('s3', 0)], withEvent());
    expect(reasons(d)).toEqual(['sources_disagree']);
  });

  it('review finding 5: a disabled policy never moves a kickoff, it proposes the change', () => {
    for (const obs of [
      [at('s1', 3 * HOUR_MS), at('s2', 3 * HOUR_MS)],
      [at('s1', SMALL_SHIFT_MS)],
    ]) {
      const d = decide(obs, { ...closedEvent(), policy: { enabled: false } });
      expect(d.action).toBe('hold');
      if (d.action !== 'hold') return;
      expect(d.review).toMatchObject({ kind: 'kickoff_change', subjectKey: FEED_REF });
      expect(reasons(d)).toEqual(['policy_disabled']);
    }
    // Nothing to change: still nothing, enabled or not.
    expect(decide([at('s1', 0)], { ...withEvent(), policy: { enabled: false } }).action).toBe(
      'none',
    );
  });

  it('a closed or resulted event is left alone', () => {
    for (const over of [
      { status: 'finished' as const },
      { status: 'live' as const },
      { resultedAt: new Date(KICKOFF) },
    ]) {
      expect(decide([at('s1', HOUR_MS), at('s2', HOUR_MS)], withEvent(over))).toEqual({
        action: 'none',
        reason: 'event_closed',
      });
    }
  });
});

describe('F4e a midnight start is a date without a time (fix 4 Dec 2026)', () => {
  // The match day at 00:00 UTC, as football-data.org lists a match whose time is not fixed.
  const MIDNIGHT = KICKOFF - 15 * HOUR_MS;
  const placeholder = (over: Partial<ExistingEvent> = {}) => ({
    candidates: [makeEvent({ startTime: new Date(MIDNIGHT), bettingOpen: false, ...over })],
  });
  const said = (source: string, ms: number, upstream?: string) =>
    fixtureObs({ source, kickoff: ms, ...(upstream === undefined ? {} : { upstream }) });

  it('takes the time once one source gives it, even far later the same day', () => {
    const d = decide([said('fd', MIDNIGHT + 20 * HOUR_MS)], placeholder());
    expect(d).toMatchObject({
      action: 'update-kickoff',
      rule: 'F4e',
      from: new Date(MIDNIGHT),
      to: new Date(MIDNIGHT + 20 * HOUR_MS),
      upstreams: ['up-fd'],
    });
  });

  it('takes the earliest time when the sources disagree (the evening before included)', () => {
    const d = decide(
      [said('fd', MIDNIGHT - 4 * HOUR_MS), said('af', MIDNIGHT + 16 * HOUR_MS)],
      placeholder(),
    );
    expect(d).toMatchObject({ rule: 'F4e', to: new Date(MIDNIGHT - 4 * HOUR_MS) });
  });

  it('waits while a source still agrees with the midnight (a real midnight kickoff never moves)', () => {
    const d = decide([said('fd', MIDNIGHT), said('af', MIDNIGHT + 16 * HOUR_MS)], placeholder());
    expect(d.action).toBe('hold');
    expect(decide([said('fd', MIDNIGHT)], placeholder())).toEqual({
      action: 'none',
      reason: 'unchanged',
    });
  });

  it('never moves with bets, with betting open, too far, too close, or a start that is not midnight', () => {
    const later = [said('fd', MIDNIGHT + 20 * HOUR_MS)];
    expect(decide(later, placeholder({ hasBets: true })).action).toBe('hold');
    expect(decide(later, placeholder({ bettingOpen: true })).action).toBe('hold');
    expect(decide([said('fd', MIDNIGHT + 3 * DAY_MS + HOUR_MS)], placeholder()).action).toBe(
      'hold',
    );
    expect(decide(later, { ...placeholder(), now: MIDNIGHT - MIN_LEAD_MS }).action).toBe('hold');
    expect(decide(later, { ...placeholder(), policy: { enabled: false } }).action).toBe('hold');
    // The same far move of a start at 15:00 stays with a person (F4b allows 2 hours).
    const real = decide([said('fd', KICKOFF + 20 * HOUR_MS)], {
      candidates: [makeEvent({ bettingOpen: false })],
    });
    expect(real.action).toBe('hold');
  });
});

describe('F4p a start that passed takes the later time the sources give (H3, 5 Dec 2026)', () => {
  // Tranmere v Salford: held at its old date, which passed; the sources list it four days later.
  const now = KICKOFF + 4 * DAY_MS;
  const moved = now + 6 * HOUR_MS;
  const passed = (over: Partial<ExistingEvent> = {}) => ({
    candidates: [makeEvent({ bettingOpen: false, ...over })],
    now,
  });
  const said = (source: string, ms: number) => at(source, ms - KICKOFF);

  it('moves with one source, or several that agree, to the earliest time given', () => {
    expect(decide([said('s1', moved)], passed())).toMatchObject({
      action: 'update-kickoff',
      rule: 'F4p',
      from: new Date(KICKOFF),
      to: new Date(moved),
      upstreams: ['up-s1'],
    });
    expect(decide([said('s1', moved + MINUTE_MS), said('s2', moved)], passed())).toMatchObject({
      rule: 'F4p',
      to: new Date(moved),
    });
  });

  it('never with bets, betting open, the competition off, sources that disagree, a time too close or too far', () => {
    const one = [said('s1', moved)];
    expect(decide(one, passed({ hasBets: true })).action).toBe('hold');
    expect(decide(one, passed({ bettingOpen: true })).action).toBe('hold');
    expect(decide(one, { ...passed(), policy: { enabled: false } }).action).toBe('hold');
    expect(decide([said('s1', moved), said('s2', moved + 2 * HOUR_MS)], passed()).action).toBe(
      'hold',
    );
    expect(decide([said('s1', now + MIN_LEAD_MS)], passed()).action).toBe('hold');
    expect(decide([said('s1', now + PAST_START_MOVE_MAX_MS + MINUTE_MS)], passed()).action).toBe(
      'hold',
    );
  });

  it('a start still ahead is not F4p: about to start, a person decides', () => {
    const d = decide([at('s1', 6 * HOUR_MS)], {
      candidates: [makeEvent({ bettingOpen: false })],
      now: KICKOFF - 5 * MINUTE_MS,
    });
    expect(d.action).toBe('hold');
    expect(reasons(d)).toContain('event_about_to_start');
  });
});

describe('F6 postponed / cancelled', () => {
  it.each(['postponed', 'cancelled'] as const)(
    '%s opens cancellation_proposed, never a status change',
    (status) => {
      const d = decide([at('s1', 0), fixtureObs({ source: 's2', status })], {
        candidates: [makeEvent()],
      });
      expect(d.action).toBe('hold');
      if (d.action !== 'hold') return;
      expect(d.review).toMatchObject({
        kind: 'cancellation_proposed',
        severity: 'critical',
        subjectKey: FEED_REF,
      });
      expect(d.review.payload.details).toEqual({ void_status_reported: [`s2:${status}`] });
    },
  );

  it('a new date for an event held as postponed goes to a person', () => {
    const postponed = makeEvent({ status: 'postponed' });
    const d = decide([at('s1', 7 * DAY_MS)], { candidates: [postponed] });
    expect(reasons(d)).toEqual(['event_not_scheduled']);
    expect(decide([at('s1', -7 * DAY_MS)], { candidates: [postponed] }).action).toBe('none');
  });
});

describe('F7 betting stays closed', () => {
  it('opens only with auto_open, calibrated teams and sane prices', () => {
    const open = decide([at('s1', 0)], { policy: { autoOpen: true } });
    expect(open).toMatchObject({
      action: 'create',
      bettingOpen: false,
      openBetting: true,
      review: null,
    });
    const cases: [Opts, string, string][] = [
      [{ policy: { autoOpen: false } }, 'odds_approval', 'auto_open_off'],
      [{ policy: { autoOpen: true }, pricesSane: false }, 'odds_approval', 'prices_not_sane'],
      [
        { policy: { autoOpen: true }, calibrated: false },
        'ratings_uncalibrated',
        'ratings_uncalibrated',
      ],
    ];
    for (const [opts, kind, reason] of cases) {
      const d = decide([at('s1', 0)], opts);
      expect(d).toMatchObject({ action: 'create', bettingOpen: false, openBetting: false });
      expect(reviewsOf(d).map((r) => [r.kind, r.payload.reasons])).toEqual([[kind, [reason]]]);
    }
  });

  it('K2 F7 never opens without a confirmed kickoff: closed with an odds_approval item (kickoff_unconfirmed)', () => {
    const d = decide([at('s1', 0)], { policy: { autoOpen: true }, kickoffConfirmed: false });
    expect(d).toMatchObject({ action: 'create', bettingOpen: false, openBetting: false });
    expect(reviewsOf(d).map((r) => [r.kind, r.subjectKey, r.payload.reasons])).toEqual([
      ['odds_approval', FEED_REF, ['kickoff_unconfirmed']],
    ]);
    expect(reviewsOf(d)[0]?.payload).toMatchObject({ kickoffConfirmed: false, autoOpen: true });
    // With auto_open off the reason stays auto_open_off, and the other reasons keep their priority.
    expect(
      reviewsOf(decide([at('s1', 0)], { kickoffConfirmed: false })).map((r) => r.payload.reasons),
    ).toEqual([['auto_open_off']]);
    expect(
      reviewsOf(
        decide([at('s1', 0)], {
          policy: { autoOpen: true },
          pricesSane: false,
          kickoffConfirmed: false,
        }),
      ).map((r) => r.payload.reasons),
    ).toEqual([['prices_not_sane']]);
  });

  it('anything but true counts as false', () => {
    const d = decideFixture({
      observations: [at('s1', 0)],
      candidates: [],
      policy: makePolicy({ autoOpen: true }),
      now: new Date(NOW),
      calibrated: 'yes' as unknown as boolean,
      pricesSane: 1 as unknown as boolean,
      kickoffConfirmed: true,
    });
    expect(d).toMatchObject({ action: 'create', openBetting: false });
    const unconfirmed = decideFixture({
      observations: [at('s1', 0)],
      candidates: [],
      policy: makePolicy({ autoOpen: true }),
      now: new Date(NOW),
      calibrated: true,
      pricesSane: true,
      kickoffConfirmed: 'true' as unknown as boolean,
    });
    expect(unconfirmed).toMatchObject({ action: 'create', openBetting: false });
  });
});

describe('fail closed on bad input', () => {
  it('a malformed observation is a conflict; bad clock or policy is a programmer error', () => {
    const bad = at('s2', 0);
    bad.obs.kickoff = new Date(Number.NaN);
    expect(reasons(decide([at('s1', 0), bad]))).toEqual(['invalid_observation']);
    expect(() => decide([at('s1', 0)], { now: Number.NaN })).toThrow(RangeError);
    expect(() => decide([at('s1', 0)], { policy: { competitionId: 'cup' } })).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------------------
// Properties

const SOURCES = [
  ['s1', 'u1'],
  ['s2', 'u2'],
  ['s3', 'u1'],
  ['s4', 'u3'],
] as const;
const OFFSETS = [
  0,
  3 * MINUTE_MS,
  -3 * MINUTE_MS,
  KICKOFF_TOLERANCE_MS + 1,
  HOUR_MS,
  SMALL_SHIFT_MS,
  SMALL_SHIFT_MS + 1,
  -HOUR_MS,
  -2 * HOUR_MS,
  3 * DAY_MS,
];
const scenario = fc.record({
  obs: fc.array(
    fc.record({
      src: fc.integer({ min: 0, max: SOURCES.length - 1 }),
      status: fc.constantFrom(
        'scheduled',
        'scheduled',
        'scheduled',
        'scheduled',
        'postponed',
        'cancelled',
      ),
      offset: fc.constantFrom(...OFFSETS),
      foreign: fc.constantFrom(false, false, false, false, false, false, false, false, false, true),
    }),
    { maxLength: 5 },
  ),
  existing: fc.boolean(),
  hasBets: fc.boolean(),
  nowOff: fc.constantFrom(
    -3 * DAY_MS,
    -15 * DAY_MS,
    -2 * HOUR_MS,
    -70 * MINUTE_MS,
    -MIN_LEAD_MS,
    -MIN_LEAD_MS - 1,
    HOUR_MS,
  ),
  enabled: fc.boolean(),
  autoOpen: fc.boolean(),
  calibrated: fc.boolean(),
  pricesSane: fc.boolean(),
  bettingOpen: fc.boolean(),
  kickoffConfirmed: fc.boolean(),
});
type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never;
/** Every source agreeing on one kickoff, policy on: the inputs that can create or move. */
const agreeingScenario = scenario.chain((s) =>
  fc.constantFrom(...OFFSETS).map((offset) => ({
    ...s,
    enabled: true,
    obs: s.obs.map((o) => ({ ...o, status: 'scheduled' as const, offset, foreign: false })),
  })),
);
const anyScenario = fc.oneof(scenario, agreeingScenario);

function buildObs(s: Scenario): ResolvedObservation<FixtureObservation>[] {
  return s.obs.map((o) => {
    const [source, upstream] = SOURCES[o.src] ?? SOURCES[0];
    return fixtureObs({
      source,
      upstream,
      status: o.status,
      kickoff: KICKOFF + o.offset,
      names: o.foreign ? { homeTeamId: 'team-x' } : {},
    });
  });
}

function runScenario(s: Scenario, observations = buildObs(s)): FixtureDecision {
  return decide(observations, {
    candidates: s.existing ? [makeEvent({ hasBets: s.hasBets, bettingOpen: s.bettingOpen })] : [],
    now: KICKOFF + s.nowOff,
    policy: { enabled: s.enabled, autoOpen: s.autoOpen },
    calibrated: s.calibrated,
    pricesSane: s.pricesSane,
    kickoffConfirmed: s.kickoffConfirmed,
  });
}

describe('properties', () => {
  it('permuting the observations never changes the decision', () => {
    fc.assert(
      fc.property(
        anyScenario.chain((s) =>
          fc.tuple(fc.constant(s), fc.shuffledSubarray(buildObs(s), { minLength: s.obs.length })),
        ),
        ([s, shuffled]) => {
          expect(runScenario(s, shuffled)).toEqual(runScenario(s));
        },
      ),
      { numRuns: 400 },
    );
  });

  it('no kickoff at or before now + MIN_LEAD_MS is ever created or applied', () => {
    fc.assert(
      fc.property(anyScenario, (s) => {
        const d = runScenario(s);
        const nowMs = KICKOFF + s.nowOff;
        if (d.action === 'create') expect(d.kickoff.getTime()).toBeGreaterThan(nowMs + MIN_LEAD_MS);
        if (d.action === 'update-kickoff')
          expect(d.to.getTime()).toBeGreaterThan(nowMs + MIN_LEAD_MS);
      }),
      { numRuns: 1000 },
    );
  });

  it('F4/F7 invariants hold for every change, recomputed independently', () => {
    const seen = { create: 0, update: 0 };
    fc.assert(
      fc.property(anyScenario, (s) => {
        const observations = buildObs(s);
        const d = runScenario(s, observations);
        expect(['create', 'update-kickoff', 'hold', 'none']).toContain(d.action);
        if (d.action === 'create') {
          seen.create++;
          expect(d.bettingOpen).toBe(false);
          expect(s.enabled).toBe(true);
          expect(observations.every((o) => o.obs.status === 'scheduled')).toBe(true);
          if (d.openBetting)
            expect([s.autoOpen, s.calibrated, s.pricesSane, s.kickoffConfirmed]).toEqual([
              true,
              true,
              true,
              true,
            ]);
          else expect(d.review.kind).toBe(s.calibrated ? 'odds_approval' : 'ratings_uncalibrated');
        }
        if (d.action === 'update-kickoff') {
          seen.update++;
          expect(s.enabled).toBe(true);
          const voices = observations.map((o) => ({
            sourceId: o.obs.sourceId,
            upstream: o.upstream,
          }));
          expect(observations.every((o) => o.obs.status === 'scheduled')).toBe(true);
          expect(
            observations.every(
              (o) => Math.abs(o.obs.kickoff.getTime() - d.to.getTime()) <= KICKOFF_TOLERANCE_MS,
            ),
          ).toBe(true);
          if (d.to.getTime() < KICKOFF || s.hasBets) expect(d.rule).toBe('F4a');
          if (d.rule === 'F4a') expect(countIndependent(voices)).toBeGreaterThanOrEqual(2);
          if (d.rule === 'F4b') {
            expect(d.to.getTime() - KICKOFF).toBeLessThanOrEqual(SMALL_SHIFT_MS);
            expect(d.to.getTime()).toBeGreaterThan(KICKOFF);
            expect(s.hasBets).toBe(false);
            expect(s.bettingOpen).toBe(false);
          }
        }
      }),
      { numRuns: 1000 },
    );
    expect(seen.create).toBeGreaterThan(20);
    expect(seen.update).toBeGreaterThan(20);
  });

  it('P10 gate: an unconfirmed kickoff never opens a new event; with betting open F4b never moves one', () => {
    const seen = { create: 0, update: 0 };
    fc.assert(
      fc.property(anyScenario, (s) => {
        const unconfirmed = runScenario({ ...s, kickoffConfirmed: false });
        if (unconfirmed.action === 'create') {
          seen.create++;
          expect(unconfirmed.openBetting).toBe(false);
          expect(unconfirmed.review).not.toBeNull();
        }
        const open = runScenario({ ...s, existing: true, bettingOpen: true });
        if (open.action === 'update-kickoff') {
          seen.update++;
          expect(open.rule).not.toBe('F4b');
        }
      }),
      { numRuns: 1000 },
    );
    expect(seen.create).toBeGreaterThan(20);
    expect(seen.update).toBeGreaterThan(20);
  });

  it('no observation at all never changes anything', () => {
    fc.assert(
      fc.property(scenario, (s) => {
        expect(runScenario(s, [])).toEqual({ action: 'none', reason: 'no_observations' });
      }),
      { numRuns: 100 },
    );
  });
});

describe('review finding 1: several clusters for one fixture are never decided one by one', () => {
  const event = makeEvent();
  const later = [at('s1', 2 * DAY_MS), at('s2', 2 * DAY_MS)];
  const stale = [at('s3', 0), at('s4', 0)];

  it('an event matched by two clusters gets one kickoff_change (sources_disagree) and nothing else', () => {
    const d = holdSeveralClusters({ event, clusters: [later, stale] });
    expect(d.action).toBe('hold');
    expect(d.review).toMatchObject({ kind: 'kickoff_change', subjectKey: FEED_REF });
    expect(d.review.payload).toMatchObject({
      reasons: ['sources_disagree'],
      eventId: event.eventId,
      eventStart: new Date(KICKOFF).toISOString(),
    });
    expect(d.also).toEqual([]);
  });

  it('is critical when a cluster puts the match earlier than the event, otherwise a warning', () => {
    expect(holdSeveralClusters({ event, clusters: [later, stale] }).review.severity).toBe(
      'warning',
    );
    expect(
      holdSeveralClusters({ event, clusters: [[at('s1', -DAY_MS)], stale] }).review.severity,
    ).toBe('critical');
  });

  it('does not depend on the order of the clusters', () => {
    expect(holdSeveralClusters({ event, clusters: [stale, later] })).toEqual(
      holdSeveralClusters({ event, clusters: [later, stale] }),
    );
  });

  it('a pairing with several new clusters is one fixture_conflict, nothing is created', () => {
    const d = holdSeveralClusters({
      pairing: NAMES,
      clusters: [later, stale],
    });
    expect(d.review).toMatchObject({
      kind: 'fixture_conflict',
      subjectKey: FEED_REF,
    });
    expect(d.review.payload).toMatchObject({ reasons: ['sources_disagree'] });
  });
});
