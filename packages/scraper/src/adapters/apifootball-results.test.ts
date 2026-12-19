import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  apiFootballFixturesByIdsUrl,
  apiFootballFixturesUrl,
  decideNarobetResult,
  LATE_KICKOFF_TOLERANCE_MS,
  matchApiFootballFixture,
  parseApiFootballFixtures,
  sameTeamName,
  type ApiFootballFixture,
} from './apifootball-results';

/** A SYNTHETIC `/fixtures?date=` response in API-Football v3's shape. */
const row = (over: {
  id?: number;
  date?: string;
  home?: string;
  away?: string;
  status?: string;
  ft?: [number, number] | null;
  ht?: [number, number] | null;
  ids?: [unknown, unknown];
  league?: string;
  country?: string;
}) => ({
  fixture: {
    id: over.id ?? 1,
    date: over.date ?? '2026-11-14T16:00:00+00:00',
    status: { short: over.status ?? 'FT' },
  },
  league: { name: over.league ?? 'Czech Liga', country: over.country ?? 'Czech-Republic' },
  teams: {
    home: { id: (over.ids ?? [574, 571])[0], name: over.home ?? 'Mlada Boleslav' },
    away: { id: (over.ids ?? [574, 571])[1], name: over.away ?? 'Plzen' },
  },
  goals: { home: 3, away: 2 },
  score: {
    halftime:
      over.ht === null
        ? { home: null, away: null }
        : { home: (over.ht ?? [1, 0])[0], away: (over.ht ?? [1, 0])[1] },
    fulltime:
      over.ft === null
        ? { home: null, away: null }
        : { home: (over.ft ?? [2, 2])[0], away: (over.ft ?? [2, 2])[1] },
    extratime: { home: 1, away: 0 },
    penalty: { home: null, away: null },
  },
});
const doc = (rows: unknown[], errors: unknown = []) =>
  JSON.stringify({ get: 'fixtures', errors, results: rows.length, response: rows });

describe('parseApiFootballFixtures', () => {
  it('reads each fixture with its 90-minute and half-time scores', () => {
    const parsed = parseApiFootballFixtures(doc([row({ status: 'AET' })]))!;
    expect(parsed.errors).toEqual([]);
    expect(parsed.fixtures).toEqual([
      {
        id: 1,
        kickoff: new Date('2026-11-14T16:00:00Z'),
        home: 'Mlada Boleslav',
        away: 'Plzen',
        homeId: 574,
        awayId: 571,
        league: 'Czech Liga',
        country: 'Czech-Republic',
        status: 'AET',
        // The score after 90 minutes, not the final score with extra time (goals 3-2).
        fullTime: { home: 2, away: 2 },
        halfTime: { home: 1, away: 0 },
      },
    ]);
  });

  it('keeps a team id only when it is a positive whole number', () => {
    const ids = (pair: [unknown, unknown]) => {
      const [fixture] = parseApiFootballFixtures(doc([row({ ids: pair })]))!.fixtures;
      return [fixture?.homeId, fixture?.awayId];
    };
    expect(ids([42, 49])).toEqual([42, 49]);
    expect(ids(['42', 0])).toEqual([null, null]);
    expect(ids([-3, 1.5])).toEqual([null, null]);
    expect(ids([undefined, 2 ** 60])).toEqual([null, null]);
  });

  it('reports the errors API-Football returns, and has no score while a match is not played', () => {
    const refused = parseApiFootballFixtures(doc([], { token: 'Error/Missing application key' }))!;
    expect(refused).toEqual({ fixtures: [], errors: ['token: Error/Missing application key'] });
    const upcoming = parseApiFootballFixtures(doc([row({ status: 'NS', ft: null, ht: null })]))!;
    expect(upcoming.fixtures[0]).toMatchObject({ status: 'NS', fullTime: null, halfTime: null });
  });

  it('skips broken rows, returns null for anything else, and never throws', () => {
    expect(
      parseApiFootballFixtures(doc([{ fixture: { id: 'x' } }, row({})]))!.fixtures,
    ).toHaveLength(1);
    expect(parseApiFootballFixtures('not json')).toBeNull();
    expect(parseApiFootballFixtures('{"response":{}}')).toBeNull();
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        parseApiFootballFixtures(JSON.stringify(value));
      }),
    );
  });

  it('builds the day URL', () => {
    expect(apiFootballFixturesUrl('2026-11-14')).toBe(
      'https://v3.football.api-sports.io/fixtures?date=2026-11-14',
    );
  });
});

describe('sameTeamName', () => {
  it('accepts the spellings of one club and refuses different clubs', () => {
    expect(sameTeamName('FK Mlada Boleslav', 'Mlada Boleslav')).toBe(true);
    expect(sameTeamName('FC Viktoria Plzen', 'Viktoria Plzeň')).toBe(true);
    expect(sameTeamName('Amazulu', 'AmaZulu FC')).toBe(true);
    expect(sameTeamName('Manchester United', 'Manchester Utd')).toBe(true);
    expect(sameTeamName('Manchester United', 'Manchester City')).toBe(false);
    expect(sameTeamName('Mamelodi Sundowns', 'Mamelodi Sundowns FC')).toBe(true);
    expect(sameTeamName('Sparta Prague', 'Slavia Prague')).toBe(false);
    expect(sameTeamName('Dinamo Tbilisi', 'Dinamo Batumi')).toBe(false);
    expect(sameTeamName('Real Madrid', 'Atletico Madrid')).toBe(false);
  });

  it('property: symmetric, and every name is its own spelling', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 30 }),
        fc.string({ minLength: 1, maxLength: 30 }),
        (a, b) => {
          expect(sameTeamName(a, b)).toBe(sameTeamName(b, a));
        },
      ),
    );
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z]{3,12}( [A-Za-z]{3,12}){0,2}$/), (name) => {
        expect(sameTeamName(name, name)).toBe(true);
      }),
    );
  });
});

describe('matchApiFootballFixture', () => {
  const fixtures = parseApiFootballFixtures(
    doc([
      row({ id: 1 }),
      row({ id: 2, home: 'Sparta Prague', away: 'Slavia Prague' }),
      row({ id: 3, date: '2026-11-14T19:00:00+00:00', home: 'Mlada Boleslav', away: 'Plzen' }),
    ]),
  )!.fixtures;
  const match = (over: Partial<{ home: string; away: string; kickoff: Date }> = {}) => ({
    home: 'FK Mlada Boleslav',
    away: 'FC Viktoria Plzen',
    kickoff: new Date('2026-11-14T16:00:00Z'),
    ...over,
  });

  it('finds the one fixture with both teams near the kickoff', () => {
    expect(matchApiFootballFixture(match(), fixtures)?.id).toBe(1);
    expect(
      matchApiFootballFixture(match({ kickoff: new Date('2026-11-14T16:10:00Z') }), fixtures)?.id,
    ).toBe(1);
  });

  it('finds Arabic spellings at the identical kickoff only (sound)', () => {
    const saudi = parseApiFootballFixtures(
      doc([
        row({ id: 7, date: '2026-12-14T12:25:00+00:00', home: 'Afif', away: 'Al-Wajj' }),
        row({ id: 8, date: '2026-12-14T12:25:00+00:00', home: 'Al Qalah', away: 'Al Gottah' }),
      ]),
    )!.fixtures;
    const at = (home: string, away: string, k = '2026-12-14T12:25:00Z') => ({
      home,
      away,
      kickoff: new Date(k),
    });
    expect(matchApiFootballFixture(at('Afif FC', 'Al Wej SC'), saudi)?.id).toBe(7);
    expect(matchApiFootballFixture(at('Al Qala FC', 'Al Ghota SC'), saudi)?.id).toBe(8);
    expect(
      matchApiFootballFixture(at('Al Qala FC', 'Al Ghota SC', '2026-12-14T12:30:00Z'), saudi),
    ).toBeNull();
  });

  it('finds nothing for a swapped, distant, unknown or doubled match', () => {
    expect(
      matchApiFootballFixture(
        match({ home: 'FC Viktoria Plzen', away: 'FK Mlada Boleslav' }),
        fixtures,
      ),
    ).toBeNull();
    expect(
      matchApiFootballFixture(match({ kickoff: new Date('2026-11-14T17:00:00Z') }), fixtures),
    ).toBeNull();
    expect(matchApiFootballFixture(match({ home: 'Banik Ostrava' }), fixtures)).toBeNull();
    const doubled: ApiFootballFixture[] = [...fixtures, { ...fixtures[0]!, id: 9 }];
    expect(matchApiFootballFixture(match(), doubled)).toBeNull();
  });

  it('R27: sameDay finds the one fixture of the same two teams that day at another kickoff', () => {
    const at = (kickoff: string, over: Partial<{ home: string; away: string }> = {}) =>
      match({ kickoff: new Date(kickoff), ...over });
    const sameDay = { sameDay: true };
    // Two such fixtures that day (16:00 and 19:00): none.
    expect(matchApiFootballFixture(at('2026-11-14T17:00:00Z'), fixtures, sameDay)).toBeNull();
    const one = fixtures.filter((f) => f.id !== 3);
    // The board 30 minutes late (Maceratese v Termoli, 13 Dec) or 90 (Erbil v Naft): found.
    expect(matchApiFootballFixture(at('2026-11-14T16:30:00Z'), one, sameDay)?.id).toBe(1);
    expect(matchApiFootballFixture(at('2026-11-14T17:30:00Z'), one, sameDay)?.id).toBe(1);
    expect(matchApiFootballFixture(at('2026-11-14T14:30:00Z'), one, sameDay)?.id).toBe(1);
    // Not asked for, another day, one team only, or home and away the other way round: none.
    expect(matchApiFootballFixture(at('2026-11-14T17:30:00Z'), one)).toBeNull();
    expect(matchApiFootballFixture(at('2026-11-15T00:30:00Z'), one, sameDay)).toBeNull();
    expect(
      matchApiFootballFixture(at('2026-11-14T17:30:00Z', { home: 'Banik Ostrava' }), one, sameDay),
    ).toBeNull();
    expect(
      matchApiFootballFixture(
        at('2026-11-14T17:30:00Z', { home: 'FC Viktoria Plzen', away: 'FK Mlada Boleslav' }),
        one,
        sameDay,
      ),
    ).toBeNull();
  });
});

describe("matchApiFootballFixture: the boards' names (owner, 14 Dec 2026)", () => {
  const at = '2026-12-13T15:00:00+00:00';
  const kickoff = new Date('2026-12-13T15:00:00Z');
  const fixtures = parseApiFootballFixtures(
    doc([
      row({
        id: 11,
        date: at,
        home: 'Real Betis II',
        away: 'Puente Genil',
        league: 'Segunda División RFEF - Group 4',
        country: 'Spain',
      }),
      row({
        id: 12,
        date: at,
        home: 'Espanyol W',
        away: 'Sevilla W',
        league: 'Primera División Femenina',
        country: 'Spain',
      }),
      row({
        id: 13,
        date: at,
        home: 'Malaga City',
        away: 'Málaga II',
        league: 'Tercera División RFEF - Group 9',
        country: 'Spain',
      }),
      row({
        id: 14,
        date: at,
        home: 'Al Ahli',
        away: 'Al Ittihad',
        league: 'Pro League',
        country: 'Saudi-Arabia',
      }),
      row({
        id: 15,
        date: at,
        home: 'Al Ahli',
        away: 'Al Ittihad',
        league: 'Premier League',
        country: 'Bahrain',
      }),
      row({
        id: 16,
        date: at,
        home: 'Tainan City',
        away: 'Tatung',
        league: 'Premier League',
        country: 'Chinese-Taipei',
      }),
    ]),
  )!.fixtures;

  it("reads reserve and women's marks, club forms and the league's marks", () => {
    expect(
      matchApiFootballFixture(
        { home: 'Real Betis B', away: 'AD San Fermin Puente Genil', kickoff },
        fixtures,
      )?.id,
    ).toBe(11);
    expect(
      matchApiFootballFixture(
        {
          home: 'Espanyol (Wom)',
          away: 'Sevilla (Wom)',
          kickoff,
          league: 'Primera Division - Women',
        },
        fixtures,
      )?.id,
    ).toBe(12);
    // The men's sides are not the women's.
    expect(
      matchApiFootballFixture({ home: 'Espanyol', away: 'Sevilla', kickoff }, fixtures),
    ).toBeNull();
  });

  it('takes one team the same and the other alike when no fixture has both', () => {
    expect(
      matchApiFootballFixture(
        { home: 'FC Malaga City', away: 'Atletico Malagueno', kickoff },
        fixtures,
      )?.id,
    ).toBe(13);
    expect(
      matchApiFootballFixture(
        { home: 'Tainan City', away: 'Taiwan Leopard Cat', kickoff },
        fixtures,
      ),
    ).toBeNull();
  });

  it("keeps to the board league's country: one club name in two countries is never guessed", () => {
    const query = { home: 'Al Ahli', away: 'Al Ittihad', kickoff };
    expect(matchApiFootballFixture(query, fixtures)).toBeNull();
    expect(matchApiFootballFixture({ ...query, country: 'SA' }, fixtures)?.id).toBe(14);
    expect(matchApiFootballFixture({ ...query, country: 'BH' }, fixtures)?.id).toBe(15);
    expect(matchApiFootballFixture({ ...query, country: 'EG' }, fixtures)).toBeNull();
    expect(
      matchApiFootballFixture(
        { home: 'Real Betis B', away: 'Puente Genil', kickoff, country: 'PT' },
        fixtures,
      ),
    ).toBeNull();
  });
});

describe('Narobet-only results by fixture id (docs/plans/narobet-events.md)', () => {
  it('asks for 1 to 20 fixture ids in one request', () => {
    expect(apiFootballFixturesByIdsUrl([1640380, 7])).toBe(
      'https://v3.football.api-sports.io/fixtures?ids=1640380-7',
    );
    expect(() => apiFootballFixturesByIdsUrl([])).toThrow(RangeError);
    expect(() => apiFootballFixturesByIdsUrl(Array.from({ length: 21 }, (_, i) => i + 1))).toThrow(
      RangeError,
    );
    expect(() => apiFootballFixturesByIdsUrl([0])).toThrow(RangeError);
  });

  const start = new Date('2026-11-22T15:00:00Z');
  const fixture = (over: Partial<ApiFootballFixture> = {}): ApiFootballFixture => ({
    id: 5001,
    kickoff: start,
    home: 'Testland Rovers',
    away: 'Mockville Athletic',
    homeId: null,
    awayId: null,
    league: null,
    country: null,
    status: 'FT',
    fullTime: { home: 2, away: 1 },
    halfTime: { home: 1, away: 0 },
    ...over,
  });
  const decide = (f: ApiFootballFixture, mrz: Parameters<typeof decideNarobetResult>[0]['mrz']) =>
    decideNarobetResult({ startTime: start, closeLeadMs: 5 * 60_000, fixture: f, mrz });

  it('applies a finished score, and waits for one that is not', () => {
    expect(decide(fixture(), null)).toEqual({
      kind: 'apply',
      score: { home: 2, away: 1 },
      halfTime: { home: 1, away: 0 },
    });
    expect(decide(fixture({ status: '2H' }), null)).toEqual({ kind: 'wait' });
    expect(decide(fixture({ status: 'PST' }), null)).toEqual({ kind: 'wait' });
    expect(decide(fixture({ fullTime: null }), null)).toEqual({ kind: 'wait' });
  });

  it('leaves a match that started before our betting closed to a person', () => {
    // Betting closed at 14:55; a start up to 5 minutes before that is tolerated.
    const tolerated = new Date(start.getTime() - 5 * 60_000 - LATE_KICKOFF_TOLERANCE_MS);
    expect(decide(fixture({ kickoff: tolerated }), null).kind).toBe('apply');
    const early = new Date(tolerated.getTime() - 1);
    expect(decide(fixture({ kickoff: early }), null)).toEqual({ kind: 'late_kickoff' });
    // A later real kickoff is no risk.
    expect(decide(fixture({ kickoff: new Date(start.getTime() + 3_600_000) }), null).kind).toBe(
      'apply',
    );
  });

  it('holds a 90-minute score mr-z confirmed differently; otherwise mr-z does not block', () => {
    const mrz = (home: number, away: number, confirmed = true) => ({
      status: 'FT',
      home,
      away,
      confirmed,
    });
    expect(decide(fixture(), mrz(2, 1)).kind).toBe('apply');
    expect(decide(fixture(), mrz(1, 1))).toEqual({ kind: 'disagrees' });
    expect(decide(fixture(), mrz(1, 1, false)).kind).toBe('apply');
    // After extra time mr-z's score may include it: not compared.
    expect(decide(fixture({ status: 'AET' }), mrz(3, 1)).kind).toBe('apply');
  });
});
