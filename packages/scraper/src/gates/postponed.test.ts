import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DAY_MS, HOUR_MS, KICKOFF_TOLERANCE_MS, MINUTE_MS } from '../constants';
import type { KickoffPersonRecord, KickoffStatement } from './kickoff';
import {
  boardPostponedVoid,
  decidePostponedVoid,
  POSTPONED_VOID_AFTER_MS,
  type PostponedVoidInput,
} from './postponed';

const START = Date.UTC(2026, 11, 20, 15, 0, 0);
const DUE = START + POSTPONED_VOID_AFTER_MS;

interface Spec {
  source?: string;
  upstream?: string;
  kind?: KickoffStatement['kind'];
  status?: KickoffStatement['status'];
  offset?: number;
  changedAt?: number;
  fresh?: boolean;
}

/** A statement; by default API-Football's fresh `postponed` fixture at our kickoff. */
function st(spec: Spec = {}): KickoffStatement {
  const source = spec.source ?? 'apifootball-bydate';
  return {
    sourceId: source,
    upstream: spec.upstream ?? 'api-sports',
    kind: spec.kind ?? 'fixture',
    status: spec.status ?? 'postponed',
    kickoff: new Date(START + (spec.offset ?? 0)),
    changedAt: new Date(spec.changedAt ?? START - 2 * HOUR_MS),
    sourceFresh: spec.fresh ?? true,
  };
}

/** API-Football's two rows for PST: the fixture and the result, both `postponed`. */
const PST = [st(), st({ kind: 'result' })];

function decide(over: Omit<Partial<PostponedVoidInput>, 'now'> & { now?: number } = {}) {
  const { now, ...rest } = over;
  return decidePostponedVoid({
    event: { startTime: new Date(START), status: 'scheduled', resultedAt: null, score: null },
    statements: PST,
    person: null,
    resultStatuses: ['postponed'],
    ...rest,
    now: new Date(now ?? DUE),
  });
}

describe('R26 decidePostponedVoid', () => {
  it('waits until kickoff + 5 h, then voids, naming the reports', () => {
    expect(POSTPONED_VOID_AFTER_MS).toBe(5 * HOUR_MS);
    expect(decide({ now: DUE - 1 })).toEqual({
      action: 'wait',
      until: new Date(DUE),
      reports: PST,
    });
    expect(decide({ now: START - DAY_MS }).action).toBe('wait');
    expect(decide({ now: DUE })).toEqual({ action: 'void', reports: PST });
    expect(decide({ now: DUE + 3 * DAY_MS })).toEqual({ action: 'void', reports: PST });
  });

  it('only a scheduled event without a result or score', () => {
    for (const status of ['live', 'finished', 'cancelled', 'postponed', 'abandoned']) {
      const event = { startTime: new Date(START), status, resultedAt: null, score: null };
      expect(decide({ event })).toEqual({ action: 'none', reason: 'not_eligible' });
    }
    const resulted = {
      startTime: new Date(START),
      status: 'scheduled',
      resultedAt: new Date(DUE),
      score: null,
    };
    expect(decide({ event: resulted }).action).toBe('none');
    const scored = {
      startTime: new Date(START),
      status: 'scheduled',
      resultedAt: null,
      score: { home: 1, away: 0 },
    };
    expect(decide({ event: scored }).action).toBe('none');
    const bad = {
      startTime: new Date(Number.NaN),
      status: 'scheduled',
      resultedAt: null,
      score: null,
    };
    expect(decide({ event: bad })).toEqual({ action: 'none', reason: 'not_eligible' });
    expect(() => decide({ now: Number.NaN })).toThrow(RangeError);
  });

  it('absence never counts: no statement, or only another source, voids nothing', () => {
    expect(decide({ statements: [], resultStatuses: [] })).toEqual({
      action: 'none',
      reason: 'no_report',
    });
    // openfootball's static file, The Odds API, football-data.org: not trusted for R26.
    for (const upstream of ['openfootball', 'the-odds-api', 'football-data.org']) {
      const other = [st({ source: 'x', upstream }), st({ source: 'x', upstream, kind: 'result' })];
      expect(decide({ statements: other }).action).toBe('none');
    }
  });

  it('API-Football counts only for postponed (PST), a board for postponed or cancelled', () => {
    const cancelled = [st({ status: 'cancelled' }), st({ status: 'cancelled', kind: 'result' })];
    expect(decide({ statements: cancelled })).toEqual({ action: 'none', reason: 'no_report' });
    for (const upstream of ['pissbett', 'Meribets ']) {
      for (const status of ['postponed', 'cancelled'] as const) {
        const board = [st({ source: 'board-x', upstream, status, kind: 'result' })];
        expect(decide({ statements: board }).action).toBe('void');
      }
    }
    // The upstream is compared as everywhere (trimmed, lower case).
    expect(decide({ statements: [st({ upstream: ' API-Sports ' })] }).action).toBe('void');
  });

  it('a stale or unhealthy source does not count (fresh, as K5v)', () => {
    const stale = PST.map((s) => ({ ...s, sourceFresh: false }));
    expect(decide({ statements: stale })).toEqual({ action: 'none', reason: 'no_report' });
    // One fresh row is enough.
    expect(decide({ statements: [stale[0]!, PST[1]!] })).toEqual({
      action: 'void',
      reports: [PST[1]],
    });
  });

  it('played: a finished or abandoned report from any source, listed or not, stops it', () => {
    for (const status of ['finished', 'abandoned'] as const) {
      expect(decide({ resultStatuses: ['postponed', status] })).toEqual({
        action: 'none',
        reason: 'played',
      });
      const listed = [
        ...PST,
        st({ source: 'y', upstream: 'football-data.org', kind: 'result', status }),
      ];
      expect(decide({ statements: listed })).toEqual({ action: 'none', reason: 'played' });
    }
  });

  it('a statement a person acknowledged (kickoff confirmed after it) does not count', () => {
    const confirmed: KickoffPersonRecord = {
      startTime: new Date(START),
      confirmedAt: new Date(START - HOUR_MS),
      evidenceKey: 'a'.repeat(64),
    };
    expect(decide({ person: confirmed })).toEqual({ action: 'none', reason: 'no_report' });
    // A report that changed after the confirmation counts again.
    const newer = [st({ changedAt: START - 30 * MINUTE_MS })];
    expect(decide({ person: confirmed, statements: newer }).action).toBe('void');
    // A confirmation of another start acknowledges nothing.
    const other = { ...confirmed, startTime: new Date(START + DAY_MS) };
    expect(decide({ person: other }).action).toBe('void');
  });

  it('the reporting upstream listing the match as on at our kickoff or earlier stops it', () => {
    for (const offset of [0, KICKOFF_TOLERANCE_MS, -HOUR_MS, -DAY_MS]) {
      const on = [
        st({ kind: 'result' }),
        st({ source: 'apifootball-odds', status: 'scheduled', offset }),
      ];
      expect(decide({ statements: on })).toEqual({ action: 'none', reason: 'contradicted' });
    }
    // Moved to another day by that upstream: the match played later, not ours.
    const moved = [
      st({ kind: 'result' }),
      st({ source: 'apifootball-odds', status: 'scheduled', offset: 3 * DAY_MS }),
    ];
    expect(decide({ statements: moved }).action).toBe('void');
    // Another upstream's static time (openfootball) does not stop it.
    const staticTime = [
      ...PST,
      st({ source: 'of', upstream: 'openfootball', status: 'scheduled' }),
    ];
    expect(decide({ statements: staticTime }).action).toBe('void');
  });

  it('property: never voids before kickoff + 5 h, and never without a fresh trusted report', () => {
    const statement = fc.record({
      upstream: fc.constantFrom('api-sports', 'pissbett', 'openfootball', 'other'),
      kind: fc.constantFrom('fixture' as const, 'result' as const),
      status: fc.constantFrom(
        'scheduled' as const,
        'postponed' as const,
        'cancelled' as const,
        'finished' as const,
        'abandoned' as const,
      ),
      offset: fc.integer({ min: -2 * DAY_MS, max: 2 * DAY_MS }),
      fresh: fc.boolean(),
    });
    fc.assert(
      fc.property(
        fc.array(statement, { maxLength: 6 }),
        fc.integer({ min: -DAY_MS, max: 2 * DAY_MS }),
        (specs, nowOffset) => {
          const statements = specs.map((s, i) => st({ ...s, source: `s${i}` }));
          const d = decide({ statements, resultStatuses: [], now: START + nowOffset });
          if (d.action !== 'void') return;
          expect(START + nowOffset).toBeGreaterThanOrEqual(DUE);
          expect(d.reports.length).toBeGreaterThan(0);
          for (const r of d.reports) {
            expect(r.sourceFresh).toBe(true);
            expect(['postponed', 'cancelled']).toContain(r.status);
          }
          expect(statements.some((s) => s.status === 'finished' || s.status === 'abandoned')).toBe(
            false,
          );
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe('R26 boardPostponedVoid (board matches, API-Football)', () => {
  const at = (now: number, over: Partial<Parameters<typeof boardPostponedVoid>[0]> = {}) =>
    boardPostponedVoid({
      startTime: new Date(START),
      now: new Date(now),
      apiFootballStatus: 'PST',
      boardScore: false,
      ...over,
    });

  it('PST and no board score: waits until kickoff + 5 h, then voids', () => {
    expect(at(DUE - 1)).toEqual({
      action: 'wait',
      until: new Date(DUE),
      reports: ['api-football'],
    });
    expect(at(DUE)).toEqual({ action: 'void', reports: ['api-football'] });
  });

  it('anything else is none: another status, no fixture, a board score', () => {
    for (const status of ['NS', 'TBD', '1H', 'HT', 'SUSP', 'INT', 'FT', 'CANC', 'ABD', 'AWD']) {
      expect(at(DUE, { apiFootballStatus: status })).toEqual({ action: 'none' });
    }
    expect(at(DUE, { apiFootballStatus: null })).toEqual({ action: 'none' });
    expect(at(DUE, { boardScore: true })).toEqual({ action: 'none' });
    expect(at(DUE, { startTime: new Date(Number.NaN) })).toEqual({ action: 'none' });
    expect(() => at(Number.NaN)).toThrow(RangeError);
  });

  it("M1: the board's own closure counts unless API-Football has the match under way or played", () => {
    const closed = { boardClosed: true };
    // No fixture at API-Football (its day read), or not started, postponed or cancelled there.
    for (const status of [null, 'NS', 'TBD', 'CANC']) {
      expect(at(DUE - 1, { ...closed, apiFootballStatus: status })).toEqual({
        action: 'wait',
        until: new Date(DUE),
        reports: ['board'],
      });
      expect(at(DUE, { ...closed, apiFootballStatus: status })).toEqual({
        action: 'void',
        reports: ['board'],
      });
    }
    expect(at(DUE, closed)).toEqual({ action: 'void', reports: ['api-football', 'board'] });
    // API-Football's day not read, played or under way there, or a board score: nothing.
    expect(at(DUE, { ...closed, apiFootballStatus: null, apiFootballRead: false })).toEqual({
      action: 'none',
    });
    for (const status of ['1H', 'HT', 'FT', 'AET', 'PEN', 'ABD', 'AWD', 'WO', 'SUSP', 'INT']) {
      expect(at(DUE, { ...closed, apiFootballStatus: status })).toEqual({ action: 'none' });
    }
    expect(at(DUE, { ...closed, boardScore: true })).toEqual({ action: 'none' });
  });
});
