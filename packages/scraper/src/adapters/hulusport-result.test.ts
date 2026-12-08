import { describe, expect, it } from 'vitest';
import { SINGLE_SOURCE_CONFIRM_MS } from '../constants';
import type { ApiFootballFixture } from './apifootball-results';
import {
  decideHulusportResult,
  HULUSPORT_AGREE_CONFIRM_MS,
  type HulusportSighting,
} from './hulusport-result';

const NOW = new Date('2026-12-08T20:00:00Z');
const MIN = 60_000;

const fixture = (over: Partial<ApiFootballFixture> = {}): ApiFootballFixture => ({
  id: 9001,
  kickoff: new Date('2026-12-08T17:30:00Z'),
  home: 'Venezia',
  away: 'Sassuolo',
  homeId: null,
  awayId: null,
  league: null,
  country: null,
  status: 'FT',
  fullTime: { home: 2, away: 1 },
  halfTime: { home: 1, away: 0 },
  ...over,
});

const sighting = (over: Partial<HulusportSighting> = {}): HulusportSighting => ({
  status: 'ended',
  score: { home: 2, away: 1 },
  stableSince: new Date(NOW.getTime() - 6 * MIN),
  ...over,
});

const decide = (f: ApiFootballFixture, hulusport: HulusportSighting | null) =>
  decideHulusportResult({ fixture: f, hulusport, now: NOW });

describe('decideHulusportResult', () => {
  it('waits while API-Football has no final 90-minute score', () => {
    expect(decide(fixture({ status: '2H', fullTime: null }), sighting())).toEqual({ kind: 'wait' });
    expect(decide(fixture({ fullTime: null }), sighting())).toEqual({ kind: 'wait' });
    expect(decide(fixture({ status: 'PST' }), sighting())).toEqual({ kind: 'wait' });
  });

  it('is API-Football alone when Hulusport was not read, as before', () => {
    expect(decide(fixture(), null)).toEqual({
      kind: 'apply',
      score: { home: 2, away: 1 },
      halfTime: { home: 1, away: 0 },
      confirmMs: SINGLE_SOURCE_CONFIRM_MS,
      opinion: 'absent',
    });
  });

  it('settles after 5 minutes when both give the same score and Hulusport has stood 5 minutes', () => {
    expect(decide(fixture(), sighting())).toMatchObject({
      kind: 'apply',
      confirmMs: HULUSPORT_AGREE_CONFIRM_MS,
      opinion: 'agrees',
    });
    expect(HULUSPORT_AGREE_CONFIRM_MS).toBe(5 * MIN);
    expect(HULUSPORT_AGREE_CONFIRM_MS).toBeLessThan(SINGLE_SOURCE_CONFIRM_MS);
  });

  it('keeps the single-source wait while Hulusport has not stood 5 minutes (never quicker on a fresh score)', () => {
    const fresh = sighting({ stableSince: new Date(NOW.getTime() - 4 * MIN) });
    expect(decide(fixture(), fresh)).toMatchObject({
      kind: 'apply',
      confirmMs: SINGLE_SOURCE_CONFIRM_MS,
      opinion: 'agrees',
    });
  });

  it('hands a different score to a person', () => {
    const other = sighting({ score: { home: 1, away: 1 } });
    expect(decide(fixture(), other)).toEqual({ kind: 'disagrees', hulusport: '1-1' });
    // Even one goal off, and even when Hulusport's score is only just in.
    expect(decide(fixture(), sighting({ score: { home: 2, away: 0 }, stableSince: NOW }))).toEqual({
      kind: 'disagrees',
      hulusport: '2-0',
    });
  });

  it('hands a cancelled or postponed match to a person, whatever its score', () => {
    expect(decide(fixture(), sighting({ status: 'cancelled', score: null }))).toEqual({
      kind: 'disagrees',
      hulusport: 'cancelled',
    });
    expect(decide(fixture(), sighting({ status: 'postponed', score: null }))).toEqual({
      kind: 'disagrees',
      hulusport: 'postponed',
    });
    expect(decide(fixture({ status: 'AET' }), sighting({ status: 'cancelled' }))).toMatchObject({
      kind: 'disagrees',
    });
  });

  it('is no dissent while Hulusport has not caught up (live, not started, no score)', () => {
    for (const status of ['live', 'not_started', 'something_new']) {
      expect(decide(fixture(), sighting({ status }))).toMatchObject({
        kind: 'apply',
        confirmMs: SINGLE_SOURCE_CONFIRM_MS,
        opinion: 'silent',
      });
    }
    expect(decide(fixture(), sighting({ score: null }))).toMatchObject({ opinion: 'silent' });
  });

  it('does not compare its score after extra time or penalties (it may include them)', () => {
    for (const status of ['AET', 'PEN']) {
      const f = fixture({ status, fullTime: { home: 1, away: 1 } });
      expect(decide(f, sighting({ score: { home: 3, away: 2 } }))).toMatchObject({
        kind: 'apply',
        score: { home: 1, away: 1 },
        confirmMs: SINGLE_SOURCE_CONFIRM_MS,
        opinion: 'not compared',
      });
    }
  });

  it("always applies API-Football's scores, never Hulusport's", () => {
    const decision = decide(fixture(), sighting());
    expect(decision).toMatchObject({
      score: { home: 2, away: 1 },
      halfTime: { home: 1, away: 0 },
    });
  });
});
