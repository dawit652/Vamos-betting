import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ApiFootballFixture } from './apifootball-results';
import {
  decideBoardResult,
  mrpFetchPath,
  parsePissbettFinished,
  pissbettFinishedEndpoint,
  pissbettResultDoubt,
  pissbettResultFor,
  type PissbettFinished,
} from './pissbett-results';

/**
 * pissbett1's finished matches through mr-p (docs/scraper.md R16). The shapes are those measured on
 * 12 Dec 2026 (finished-events, sportId 50); team names and ids are SYNTHETIC.
 */

const KICKOFF = new Date('2026-12-12T08:00:00Z');
const unix = KICKOFF.getTime() / 1000;

const raw = (over: Record<string, unknown> = {}, data: Record<string, unknown> = {}) => ({
  id: 2829833,
  name: null,
  team1: { id: 95691, logo: null, name: 'Testland Rovers' },
  team2: { id: 2475, logo: null, name: 'Mockville Athletic' },
  unix,
  sport: { id: 50, name: 'Football' },
  country: { id: 1, name: 'Testland' },
  league: { id: 1242, name: 'Second Division' },
  data: {
    score: { FT: [2, 1], HT: [1, 0], M1: ['45+4', '90'], M2: ['78'] },
    ongoing: false,
    finalize: 1,
    ...data,
  },
  ...over,
});

const page = (events: unknown[], count = events.length) => JSON.stringify({ events, count });

const parsedOne = (over: Record<string, unknown> = {}, data: Record<string, unknown> = {}) =>
  parsePissbettFinished(page([raw(over, data)]))!.events[0]!;

const fixture = (over: Partial<ApiFootballFixture> = {}): ApiFootballFixture => ({
  id: 1602586,
  kickoff: KICKOFF,
  home: 'Testland Rovers',
  away: 'Mockville Athletic',
  homeId: null,
  awayId: null,
  league: 'Second Division',
  country: 'Testland',
  status: 'FT',
  fullTime: { home: 2, away: 1 },
  halfTime: { home: 1, away: 0 },
  ...over,
});

const decide = (
  fixtureIn: ApiFootballFixture | null | 'unknown',
  mrp: PissbettFinished | null | 'unknown',
  startTime = KICKOFF,
) =>
  decideBoardResult({
    startTime,
    closeLeadMs: 5 * 60_000,
    fixture: fixtureIn,
    mrp,
    singleMs: 600_000,
    twoMs: 300_000,
  });

describe('pissbett1 finished matches', () => {
  it('builds the endpoint and mr-p path', () => {
    expect(pissbettFinishedEndpoint(1797062400.4, 1797069600.2, 100)).toBe(
      '/api/sportsbook/finished-events?sportId=50&from=1797062400&to=1797069601&limit=100&offset=100',
    );
    expect(mrpFetchPath('/api/x?a=1&b=2')).toBe('/api/fetch?endpoint=%2Fapi%2Fx%3Fa%3D1%26b%3D2');
  });

  it('parses a page: scores, minutes, confirmation; skips what it cannot read', () => {
    const parsed = parsePissbettFinished(
      page(
        [
          raw(),
          raw({ id: 2828027 }, { score: { FT: [3, 1], HT: [1, 0], M1: [], M2: [] }, finalize: 0 }),
          raw({ id: 'x' }),
          raw({ id: 5 }, { score: { FT: [1] } }),
          raw({ id: 6, sport: { id: 51 } }),
          raw({ id: 7 }, { score: { FT: [1, 0], HT: [2, 0] } }),
          raw({ id: 8 }, { ongoing: true }),
        ],
        59,
      ),
    );
    expect(parsed?.count).toBe(59);
    expect(parsed?.events.map((e) => e.id)).toEqual(['2829833', '2828027', '7', '8']);
    const [first, second, third, fourth] = parsed!.events;
    expect(first).toMatchObject({
      kickoff: KICKOFF,
      leagueId: 1242,
      league: 'Second Division',
      team1Id: 95691,
      team2Id: 2475,
      fullTime: { home: 2, away: 1 },
      halfTime: { home: 1, away: 0 },
      minutes: { home: ['45+4', '90'], away: ['78'] },
      confirmed: true,
    });
    expect(second!.confirmed).toBe(false);
    // More goals at half time than at the end: no half time.
    expect(third!.halfTime).toBeNull();
    expect(fourth!.confirmed).toBe(false);
    expect(parsePissbettFinished('<html>')).toBeNull();
    expect(parsePissbettFinished('{"error":"x"}')).toBeNull();
  });

  it('an unconfirmed entry counts only through a confirmed copy of the same match and score', () => {
    const own = raw({}, { score: { FT: [2, 1], HT: [1, 0] }, finalize: 0 });
    // pissbett1 lists the match again under another id, one team renamed, confirmed.
    const twin = raw({ id: 2835115, team1: { id: 134867, name: 'Testland City' } });
    const list = parsePissbettFinished(page([own, twin]))!.events;
    const viaTwin = pissbettResultFor('2829833', list);
    expect(viaTwin).toMatchObject({
      id: '2829833',
      fullTime: { home: 2, away: 1 },
      // The entry lists no goal minutes: the copy's, so a cup match is not doubted for want of them.
      minutes: { home: ['45+4', '90'], away: ['78'] },
      confirmed: true,
    });
    expect(pissbettResultDoubt({ ...viaTwin!, league: 'League Cup 3rd' })).toBeNull();
    // Alone, or the copy with another score, another kickoff or no team in common: nothing.
    expect(pissbettResultFor('2829833', [list[0]!])).toBeNull();
    for (const other of [
      raw({ id: 2835115 }, { score: { FT: [2, 2], HT: [1, 0] } }),
      raw({ id: 2835115 }, { score: { FT: [2, 1], HT: [0, 0] } }),
      raw({ id: 2835115, unix: unix + 1800 }),
      raw({ id: 2835115, league: { id: 9, name: 'Other' } }),
      raw({ id: 2835115, team1: { id: 1, name: 'A' }, team2: { id: 2, name: 'B' } }),
      raw({ id: 2835115 }, { finalize: 0 }),
    ]) {
      const events = parsePissbettFinished(page([own, other]))!.events;
      expect(pissbettResultFor('2829833', events)).toBeNull();
    }
    expect(pissbettResultFor('404', list)).toBeNull();
  });

  it('doubts a score whose minutes do not add up, extra time, and a cup match without its minutes', () => {
    expect(pissbettResultDoubt(parsedOne())).toBeNull();
    expect(pissbettResultDoubt(parsedOne({}, { score: { FT: [3, 1], HT: [1, 0] } }))).toBeNull();
    expect(
      pissbettResultDoubt(
        parsedOne({}, { score: { FT: [2, 2], HT: [1, 1], M1: ['33'], M2: ['14'] } }),
      ),
    ).toBe('minutes');
    expect(
      pissbettResultDoubt(
        parsedOne({}, { score: { FT: [2, 1], HT: [1, 0], M1: ['30', '105'], M2: ['60'] } }),
      ),
    ).toBe('extra_time');
    expect(
      pissbettResultDoubt(
        parsedOne({}, { score: { FT: [1, 1], HT: [1, 0], M1: ['20'], M2: ['120+1'] } }),
      ),
    ).toBe('extra_time');
    const cup = { league: { id: 3, name: 'Testland Cup' } };
    expect(pissbettResultDoubt(parsedOne(cup, { score: { FT: [2, 1], HT: [1, 0] } }))).toBe('cup');
    expect(pissbettResultDoubt(parsedOne(cup))).toBeNull();
    expect(pissbettResultDoubt(parsedOne(cup, { score: { FT: [0, 0], HT: [0, 0] } }))).toBeNull();
  });
});

describe('decideBoardResult (R16)', () => {
  const mrp = parsedOne();

  it('API-Football finished: its score; quicker when pissbett1 agrees; a person when not', () => {
    expect(decide(fixture(), null)).toMatchObject({
      kind: 'apply',
      source: 'api-football',
      confirmMs: 600_000,
      mrp: 'absent',
    });
    expect(decide(fixture(), 'unknown')).toMatchObject({ kind: 'apply', mrp: 'absent' });
    expect(decide(fixture(), mrp)).toMatchObject({
      kind: 'apply',
      source: 'api-football',
      score: { home: 2, away: 1 },
      confirmMs: 300_000,
      mrp: 'agrees',
    });
    expect(decide(fixture({ fullTime: { home: 1, away: 1 } }), mrp)).toEqual({
      kind: 'disagrees',
    });
    // After extra time pissbett1's score may include it: not compared.
    expect(decide(fixture({ status: 'AET', fullTime: { home: 1, away: 1 } }), mrp)).toMatchObject({
      kind: 'apply',
      score: { home: 1, away: 1 },
      confirmMs: 600_000,
      mrp: 'not compared',
    });
  });

  it('API-Football following the match, or not read: wait; not played: a person if pissbett1 has a score', () => {
    for (const status of ['1H', 'HT', '2H', 'ET', 'P', 'LIVE']) {
      expect(decide(fixture({ status, fullTime: null }), mrp)).toEqual({ kind: 'wait' });
    }
    expect(decide('unknown', mrp)).toEqual({ kind: 'wait' });
    expect(decide(fixture({ status: 'PST', fullTime: null }), null)).toEqual({ kind: 'wait' });
    expect(decide(fixture({ status: 'CANC', fullTime: null }), mrp)).toEqual({ kind: 'disagrees' });
  });

  it('API-Football without the match (or not started there): pissbett1 alone, with its guards', () => {
    expect(decide(null, mrp)).toEqual({
      kind: 'apply',
      source: 'mr-p',
      score: { home: 2, away: 1 },
      halfTime: { home: 1, away: 0 },
      confirmMs: 600_000,
      mrp: 'alone',
    });
    expect(decide(fixture({ status: 'NS', fullTime: null }), mrp)).toMatchObject({
      kind: 'apply',
      source: 'mr-p',
    });
    expect(decide(null, null)).toEqual({ kind: 'wait' });
    expect(decide(null, 'unknown')).toEqual({ kind: 'wait' });
    // It kicked off an hour before the time we showed: late bets, a person.
    expect(decide(null, mrp, new Date(KICKOFF.getTime() + 3_600_000))).toEqual({
      kind: 'late_kickoff',
    });
    // A little earlier than our betting closed is fine; later is fine.
    expect(decide(null, mrp, new Date(KICKOFF.getTime() + 8 * 60_000)).kind).toBe('apply');
    expect(decide(null, mrp, new Date(KICKOFF.getTime() - 3_600_000)).kind).toBe('apply');
    expect(
      decide(null, parsedOne({}, { score: { FT: [2, 1], HT: [1, 0], M1: ['1'], M2: ['2'] } })),
    ).toEqual({ kind: 'doubtful', why: 'minutes' });
  });

  it('never applies a score pissbett1 did not confirm, nor a score API-Football does not finish', () => {
    const scores = fc.record({
      home: fc.integer({ min: 0, max: 9 }),
      away: fc.integer({ min: 0, max: 9 }),
    });
    fc.assert(
      fc.property(
        fc.constantFrom('NS', '1H', 'HT', '2H', 'FT', 'AET', 'PEN', 'PST', 'CANC', 'ABD'),
        fc.option(scores, { nil: null }),
        fc.option(scores, { nil: null }),
        fc.boolean(),
        (status, af, mine, apiHas) => {
          const mrpResult =
            mine === null
              ? null
              : { ...mrp, fullTime: mine, halfTime: null, minutes: { home: [], away: [] } };
          const d = decide(
            apiHas ? fixture({ status, fullTime: af, halfTime: null }) : null,
            mrpResult,
          );
          if (d.kind !== 'apply') return;
          if (d.source === 'api-football') {
            expect(['FT', 'AET', 'PEN']).toContain(status);
            expect(d.score).toEqual(af);
          } else {
            expect(mrpResult).not.toBeNull();
            expect(d.score).toEqual(mine);
            expect(!apiHas || status === 'NS').toBe(true);
          }
        },
      ),
    );
  });
});
