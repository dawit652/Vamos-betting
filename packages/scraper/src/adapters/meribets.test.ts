import { describe, expect, it } from 'vitest';
import {
  foldMrrTopPage,
  meribetsMarkets,
  meribetsMatches,
  mrrTopPath,
  newMrrTopState,
  parseMrrTopPage,
} from './meribets';

/**
 * mr-r's `/api/top` answers in the shape its README documents (dawit652/mr-r, branch
 * migrate-to-meribets-01ovzn, 12 Dec 2026): each match with the main line of its main markets.
 */
const sel = (name: string, price: number, open = true) => ({
  id: String(Math.round(price * 1000)),
  typeId: '1',
  name,
  price,
  open,
});
const market = (id: number, name: string, line: number | null, selections: unknown[]) => ({
  id,
  name,
  lines: [{ line, main: true, selections }],
});
const MATCH_RESULT = market(9715498, 'Match Result', null, [
  sel('W1', 1.5),
  sel('Draw', 4.2),
  sel('W2', 6.0),
]);
const DOUBLE_CHANCE = market(9715499, 'Double Chance', null, [
  sel('1X', 1.12),
  sel('12', 1.25),
  sel('X2', 2.5),
]);
const BTTS = market(9715508, 'Both Teams To Score', null, [sel('Yes', 1.9), sel('No', 1.85)]);
const TOTAL = market(9715500, 'Total Goals', 2.5, [
  sel('Over (2.5)', 1.8),
  sel('Under (2.5)', 1.9),
]);
const HANDICAP = market(97110046, 'Asian Handicap', -1.5, [
  sel('Manchester City (-1.5)', 2.1),
  sel('Bradford City (+1.5)', 1.7),
]);

const topMatch = (overrides: Record<string, unknown> = {}) => ({
  id: 31447631,
  sportId: 6046,
  sport: 'Football',
  leagueId: 564,
  league: 'EFL Cup',
  countryId: 97257,
  country: 'England',
  homeId: 3101,
  home: 'Manchester City',
  awayId: 3102,
  away: 'Bradford City',
  kickoff: '2026-12-14T19:00:00.000Z',
  oddsAt: '2026-12-14T18:28:41.000Z',
  markets: [MATCH_RESULT, DOUBLE_CHANCE, BTTS, TOTAL, HANDICAP],
  ...overrides,
});

const page = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    updatedAt: '2026-12-14T18:30:08.000Z',
    stale: false,
    next: 1797112019273,
    reset: false,
    total: 1,
    offset: 0,
    more: false,
    removed: [],
    matches: [topMatch()],
    ...overrides,
  });

const codes = (m: { type: string; line: string | null }) => `${m.type}:${m.line ?? ''}`;

describe('mrrTopPath', () => {
  it('asks for the whole football feed, then for what changed', () => {
    expect(mrrTopPath(null)).toBe('/api/top?sport=6046');
    expect(mrrTopPath(57)).toBe('/api/top?sport=6046&since=57');
  });
});

describe('parseMrrTopPage', () => {
  it('reads an answer', () => {
    const parsed = parseMrrTopPage(page({ removed: [31000001, 'x'] }));
    expect(parsed).not.toBeNull();
    expect(parsed!.next).toBe(1797112019273);
    expect(parsed!.removed).toEqual(['31000001']);
    expect(parsed!.matches).toHaveLength(1);
    expect(parsed!.matches[0]).toMatchObject({
      id: '31447631',
      leagueId: '564',
      league: 'EFL Cup',
      country: 'England',
      home: 'Manchester City',
      away: 'Bradford City',
    });
    expect(parsed!.matches[0]!.kickoff.toISOString()).toBe('2026-12-14T19:00:00.000Z');
    expect(parsed!.matches[0]!.oddsAt?.toISOString()).toBe('2026-12-14T18:28:41.000Z');
  });

  it('is null for anything else', () => {
    expect(parseMrrTopPage('<html>')).toBeNull();
    expect(parseMrrTopPage('{"matches": []}')).toBeNull();
    expect(parseMrrTopPage('{"next": 1}')).toBeNull();
  });

  it('leaves out matches it cannot read, and other sports', () => {
    const parsed = parseMrrTopPage(
      page({
        matches: [
          topMatch({ id: null }),
          topMatch({ kickoff: 'soon' }),
          topMatch({ sportId: 48242 }),
          topMatch({ id: 2, markets: null, oddsAt: null }),
        ],
      }),
    );
    expect(parsed!.matches.map((m) => m.id)).toEqual(['2']);
    expect(parsed!.matches[0]!.markets).toBeNull();
  });
});

describe('foldMrrTopPage', () => {
  const two = parseMrrTopPage(page({ matches: [topMatch({ id: 1 }), topMatch({ id: 2 })] }))!;

  it('a whole read replaces the feed', () => {
    const before = foldMrrTopPage(newMrrTopState(), two, true);
    const after = foldMrrTopPage(
      before,
      parseMrrTopPage(page({ next: 9, matches: [topMatch({ id: 3 })] }))!,
      true,
    );
    expect([...after.matches.keys()]).toEqual(['3']);
    expect(after.next).toBe(9);
  });

  it('a change removes first, then replaces what it serves', () => {
    const before = foldMrrTopPage(newMrrTopState(), two, true);
    const change = parseMrrTopPage(
      page({ next: 10, removed: [1], matches: [topMatch({ id: 2, home: 'Man City' })] }),
    )!;
    const after = foldMrrTopPage(before, change, false);
    expect([...after.matches.keys()]).toEqual(['2']);
    expect(after.matches.get('2')!.home).toBe('Man City');
    expect(after.next).toBe(10);
  });

  it('a reset starts over', () => {
    const before = foldMrrTopPage(newMrrTopState(), two, true);
    const reset = parseMrrTopPage(page({ next: 3, reset: true, matches: [topMatch({ id: 7 })] }))!;
    expect([...foldMrrTopPage(before, reset, false).matches.keys()]).toEqual(['7']);
  });
});

describe('meribetsMarkets', () => {
  const map = (markets: unknown[]) => meribetsMarkets(markets, 'Manchester City', 'Bradford City');

  it('maps the five markets it is sure of', () => {
    const { markets, dropped } = map([MATCH_RESULT, DOUBLE_CHANCE, BTTS, TOTAL, HANDICAP]);
    expect(dropped).toBe(0);
    expect(markets.map(codes)).toEqual(['1x2:', 'dc:', 'btts:', 'ou:2.5', 'ah:-1.5']);
    expect(markets[0]!.prices).toEqual([
      { code: '1', priceMilli: 1500 },
      { code: 'X', priceMilli: 4200 },
      { code: '2', priceMilli: 6000 },
    ]);
    expect(markets[3]!.prices).toEqual([
      { code: 'over', priceMilli: 1800 },
      { code: 'under', priceMilli: 1900 },
    ]);
    expect(markets[4]!.prices).toEqual([
      { code: '1', priceMilli: 2100 },
      { code: '2', priceMilli: 1700 },
    ]);
  });

  it('reads the handicap from either side, in any order', () => {
    const swapped = market(1, 'Asian Handicap', 1.5, [
      sel('Bradford City (+1.5)', 1.7),
      sel('Manchester City (-1.5)', 2.1),
    ]);
    expect(map([MATCH_RESULT, swapped]).markets.map(codes)).toEqual(['1x2:', 'ah:-1.5']);
  });

  it('drops a book with a suspended selection, a bad price or a selection missing', () => {
    const closed = market(1, 'Match Result', null, [
      sel('W1', 1.5),
      sel('Draw', 4.2, false),
      sel('W2', 6),
    ]);
    const free = market(2, 'Both Teams To Score', null, [sel('Yes', 1.0), sel('No', 1.85)]);
    const short = market(3, 'Double Chance', null, [sel('1X', 1.12), sel('X2', 2.5)]);
    const { markets, dropped } = map([closed, free, short]);
    expect(markets).toEqual([]);
    expect(dropped).toBe(3);
  });

  it('never guesses: other markets, team names it does not know, lines that disagree', () => {
    const teamTotal = market(1, 'Total Goals - Manchester City', 1.5, [
      sel('Over (1.5)', 1.6),
      sel('Under (1.5)', 2.2),
    ]);
    const stranger = market(2, 'Asian Handicap', -1.5, [
      sel('Man City (-1.5)', 2.1),
      sel('Bradford City (+1.5)', 1.7),
    ]);
    const uneven = market(3, 'Asian Handicap', -1.5, [
      sel('Manchester City (-1.5)', 2.1),
      sel('Bradford City (+0.5)', 1.7),
    ]);
    const mixed = market(4, 'Total Goals', 2.5, [sel('Over (2.5)', 1.8), sel('Under (3.5)', 1.4)]);
    const { markets, dropped } = map([MATCH_RESULT, teamTotal, stranger, uneven, mixed]);
    expect(markets.map(codes)).toEqual(['1x2:']);
    expect(dropped).toBe(3);
  });

  it('leaves out quarter lines and the markets of one half', () => {
    const quarter = market(1, 'Asian Handicap', -0.75, [
      sel('Manchester City (-0.75)', 1.9),
      sel('Bradford City (+0.75)', 1.9),
    ]);
    const half = {
      ...market(2, 'Match Result', null, [sel('W1', 2), sel('Draw', 2.2), sel('W2', 5)]),
      sequence: 1,
    };
    const { markets, dropped } = map([MATCH_RESULT, quarter, half]);
    expect(markets.map(codes)).toEqual(['1x2:']);
    expect(dropped).toBe(2);
  });

  it('trusts a market met twice in neither copy', () => {
    const { markets } = map([MATCH_RESULT, TOTAL, TOTAL]);
    expect(markets.map(codes)).toEqual(['1x2:']);
  });

  it('drops the handicaps when their sign disagrees with the 1X2', () => {
    // The home side is the favourite, yet the handicap gives it a start of 1.5 goals at a long price.
    const wrongWay = market(1, 'Asian Handicap', 1.5, [
      sel('Manchester City (+1.5)', 2.6),
      sel('Bradford City (-1.5)', 1.45),
    ]);
    expect(map([MATCH_RESULT, wrongWay]).markets.map(codes)).toEqual(['1x2:']);
  });

  it('is empty without markets', () => {
    expect(meribetsMarkets(null, 'A', 'B')).toEqual({ markets: [], dropped: 0 });
  });
});

describe('meribetsMatches', () => {
  const now = new Date('2026-12-14T18:30:00.000Z');

  it('serves the board matches with their league key, country and prices time', () => {
    const state = foldMrrTopPage(
      newMrrTopState(),
      parseMrrTopPage(
        page({
          matches: [
            topMatch(),
            topMatch({ id: 2, home: null }),
            topMatch({ id: 3, kickoff: '2026-12-14T18:00:00.000Z' }),
          ],
        }),
      )!,
      true,
    );
    const { matches, unnamed } = meribetsMatches(state, now);
    expect(unnamed).toBe(1);
    expect(matches).toHaveLength(2);
    expect(matches[0]).toMatchObject({
      id: '31447631',
      home: 'Manchester City',
      away: 'Bradford City',
      leagueKey: 'mb-564',
      leagueName: 'EFL Cup',
      leagueGroup: 'England',
      sportTypeId: 6046,
      expired: false,
      dropped: 0,
    });
    expect(matches[0]!.pricesAt?.toISOString()).toBe('2026-12-14T18:28:41.000Z');
    expect(matches[0]!.markets).toHaveLength(5);
    expect(matches[1]!.expired).toBe(true);
  });
});
