import { describe, expect, it } from 'vitest';
import {
  narobetDetailEndpoint,
  narobetListEndpoint,
  narobetMatch,
  narobetProxyPath,
  narobetResult,
  parseNarobetDetail,
  parseNarobetList,
  type NarobetDetail,
} from './narobet';

/**
 * Narobet's own JSON as the mr-z1 proxy passes it through, in the shape of narobet.bet's answers
 * (list sample of 10 Dec 2026, detail as mr-z read it); names and prices are synthetic.
 */
const fixture = (overrides: Record<string, unknown> = {}) => ({
  id: 'cm-abc',
  homeTeam: { id: 't1', name: 'Arsenal', shortName: null, logo: null },
  awayTeam: { id: 't2', name: 'Chelsea', shortName: null, logo: null },
  league: {
    id: 'l1',
    name: 'Premier League',
    logo: null,
    country: 'England',
    sport: { id: 's1', name: 'Football', slug: 'football' },
    rank: 1,
  },
  status: 'SCHEDULED',
  kickoffAt: '2026-11-22T16:30:00.000Z',
  homeScore: null,
  awayScore: null,
  minute: null,
  odds: [
    { marketType: '1X2', selection: 'HOME', odds: 1.85 },
    { marketType: '1X2', selection: 'DRAW', odds: 3.6 },
    { marketType: '1X2', selection: 'AWAY', odds: 4.2 },
    { marketType: 'OVER_UNDER', selection: 'OVER_2.5', odds: 1.8 },
    { marketType: 'OVER_UNDER', selection: 'UNDER_2.5', odds: 2.0 },
  ],
  ...overrides,
});

const book = (prices: Record<string, unknown>) =>
  Object.entries(prices).map(([selection, odds]) => ({ selection, odds }));

const detailDoc = (overrides: Record<string, unknown> = {}) => ({
  fixture: {
    ...fixture(),
    apiId: 1631645,
    league: { ...fixture().league, apiId: 39 },
    result: null,
    markets: {
      '1X2': book({ HOME: 1.85, DRAW: 3.6, AWAY: 4.2 }),
      DOUBLE_CHANCE: book({ HOME_DRAW: 1.22, HOME_AWAY: 1.3, DRAW_AWAY: 1.9 }),
      OVER_UNDER: book({
        'OVER_2.5': 1.8,
        'UNDER_2.5': 2.0,
        'OVER_1.5': 1.25,
        'UNDER_1.5': 3.8,
        'OVER_3.5': 3.1,
      }),
      BTTS: book({ YES: 1.7, NO: 2.05 }),
      DRAW_NO_BET: book({ HOME: 1.35, AWAY: 3.1 }),
      FIRST_HALF_WINNER: book({ HOME: 2.4, DRAW: 2.1, AWAY: 4.8 }),
      EXACT_SCORE: book({ '1:0': 7.5 }),
    },
    ...overrides,
  },
});

const NOW = new Date('2026-11-21T10:00:00.000Z');
const READ_AT = new Date('2026-11-21T09:58:00.000Z');

const listOf = (...fixtures: unknown[]) =>
  parseNarobetList(
    JSON.stringify({
      fixtures,
      pagination: { page: 1, limit: 500, total: fixtures.length, totalPages: 1 },
    }),
  )!;

const detailOf = (overrides: Record<string, unknown> = {}) =>
  parseNarobetDetail(JSON.stringify(detailDoc(overrides))) as NarobetDetail;

describe('the Narobet proxy paths', () => {
  it('encodes the whole endpoint, so its query reaches Narobet', () => {
    expect(narobetListEndpoint('SCHEDULED', '2026-12-10')).toBe(
      '/api/sports/fixtures?status=SCHEDULED&limit=500&date=2026-12-10&sportSlug=football',
    );
    expect(narobetListEndpoint('SCHEDULED', '2026-12-10', 2)).toBe(
      '/api/sports/fixtures?status=SCHEDULED&limit=500&page=2&date=2026-12-10&sportSlug=football',
    );
    expect(narobetDetailEndpoint('cm/x')).toBe('/api/sports/fixtures/cm%2Fx');
    expect(narobetProxyPath('/api/sports/fixtures?status=FINISHED&date=2026-12-09')).toBe(
      '/api/fetch?endpoint=%2Fapi%2Fsports%2Ffixtures%3Fstatus%3DFINISHED%26date%3D2026-12-09',
    );
  });
});

describe("Narobet's day list", () => {
  it('reads each fixture with the books it carries', () => {
    const list = listOf(fixture());
    expect(list.rejected).toBe(0);
    expect(list.totalPages).toBe(1);
    const [f] = list.fixtures;
    expect(f).toMatchObject({
      id: 'cm-abc',
      home: 'Arsenal',
      away: 'Chelsea',
      status: 'SCHEDULED',
      league: 'Premier League',
      country: 'England',
      homeScore: null,
      awayScore: null,
    });
    expect(f!.kickoff.toISOString()).toBe('2026-11-22T16:30:00.000Z');
    expect(f!.markets['1X2']).toEqual({ HOME: 1.85, DRAW: 3.6, AWAY: 4.2 });
  });

  it('rejects entries that are not fixtures and leaves bad prices out', () => {
    const list = listOf(
      fixture({ homeTeam: { name: '' } }),
      fixture({ awayTeam: { name: 'Arsenal' } }),
      fixture({ kickoffAt: 'tomorrow' }),
      fixture({ id: null }),
      42,
      fixture({ odds: [{ marketType: '1X2', selection: 'HOME', odds: 1 }, 'junk'] }),
    );
    expect(list.rejected).toBe(5);
    expect(list.fixtures[0]!.markets).toEqual({});
  });

  it('answers null for a document that is not a fixtures list', () => {
    expect(parseNarobetList('not json')).toBeNull();
    expect(parseNarobetList(JSON.stringify([]))).toBeNull();
    expect(parseNarobetList(JSON.stringify({ error: 'boom' }))).toBeNull();
    expect(parseNarobetList(JSON.stringify({ fixtures: [] }))).toEqual({
      fixtures: [],
      rejected: 0,
      totalPages: 1,
    });
  });
});

describe("Narobet's match detail", () => {
  it("reads API-Football's ids and maps every supported market, complete books only", () => {
    const [f] = listOf(fixture()).fixtures;
    const m = narobetMatch(f!, { detail: detailOf(), readAt: READ_AT }, NOW);
    expect(m).toMatchObject({
      id: 'cm-abc',
      apiId: 1631645,
      leagueApiId: 39,
      league: 'Premier League',
      country: 'England',
      home: 'Arsenal',
      away: 'Chelsea',
      pastKickoff: false,
    });
    expect(m.pricesAt).toEqual(READ_AT);
    expect(m.markets.map((x) => `${x.type}:${x.line ?? ''}`)).toEqual([
      '1x2:',
      'ht_1x2:',
      'dc:',
      'btts:',
      'dnb:',
      'ou:1.5',
      'ou:2.5',
    ]);
    expect(m.markets[1]).toEqual({
      type: 'ht_1x2',
      line: null,
      prices: [
        { code: '1', priceMilli: 2400 },
        { code: 'X', priceMilli: 2100 },
        { code: '2', priceMilli: 4800 },
      ],
    });
    expect(m.markets[6]!.prices).toEqual([
      { code: 'over', priceMilli: 1800 },
      { code: 'under', priceMilli: 2000 },
    ]);
    // OVER_3.5 has no UNDER_3.5: that line is dropped (EXACT_SCORE is simply not read).
    expect(m.dropped).toBe(1);
  });

  it('without a detail: the list books, but no prices time (not priced yet)', () => {
    const [f] = listOf(fixture()).fixtures;
    const m = narobetMatch(f!, null, NOW);
    expect(m.apiId).toBeNull();
    expect(m.pricesAt).toBeNull();
    expect(m.markets.map((x) => `${x.type}:${x.line ?? ''}`)).toEqual(['1x2:', 'ou:2.5']);
  });

  it('drops incomplete or unpriceable books; flags a scheduled match past its kickoff', () => {
    const [f] = listOf(fixture({ kickoffAt: '2026-11-21T09:00:00.000Z' })).fixtures;
    const detail = detailOf({
      markets: { '1X2': book({ HOME: 1.85, DRAW: 3.6 }), BTTS: book({ YES: 'n/a', NO: 2.05 }) },
    });
    const m = narobetMatch(f!, { detail, readAt: READ_AT }, NOW);
    expect(m.markets).toEqual([]);
    expect(m.dropped).toBe(2);
    expect(m.pastKickoff).toBe(true);
  });

  it("is 'gone' without a fixture and null for anything else", () => {
    expect(parseNarobetDetail(JSON.stringify({ fixture: null }))).toBe('gone');
    expect(parseNarobetDetail(JSON.stringify({}))).toBe('gone');
    expect(parseNarobetDetail(JSON.stringify({ fixture: 'x' }))).toBeNull();
    expect(parseNarobetDetail(JSON.stringify({ fixture: { id: '' } }))).toBeNull();
    expect(parseNarobetDetail('nope')).toBeNull();
  });
});

describe("Narobet's result (the cross-check of Narobet-only matches)", () => {
  const finished = (overrides: Record<string, unknown> = {}) =>
    detailOf({
      status: 'FINISHED',
      homeScore: 2,
      awayScore: 0,
      result: { statusShort: 'FT', manualResult: false },
      ...overrides,
    });

  it('confirms a finished match with both scores', () => {
    expect(narobetResult(finished(), new Date('2026-11-23T00:00:00Z'))).toEqual({
      status: 'FT',
      home: 2,
      away: 0,
      confirmed: true,
    });
  });

  it('never confirms by hand, unfinished, before kickoff or without a score', () => {
    const later = new Date('2026-11-23T00:00:00Z');
    for (const d of [
      finished({ result: { statusShort: 'FT', manualResult: true } }),
      finished({ result: { statusShort: 'NS' } }),
      finished({ result: null }),
      finished({ status: 'LIVE' }),
      finished({ awayScore: null }),
      finished({ homeScore: -1 }),
    ]) {
      expect(narobetResult(d, later).confirmed).toBe(false);
    }
    expect(narobetResult(finished(), NOW).confirmed).toBe(false);
  });
});
