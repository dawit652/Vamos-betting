import { describe, expect, it } from 'vitest';
import {
  foldMrpPage,
  mrpMessagesPath,
  newMrpState,
  parseMrpPage,
  pissbettMarkets,
  pissbettMatches,
} from './pissbett';

/**
 * pissbett1's WebSocket messages as mr-p serves them (`/api/ws/messages`), in the shapes seen on
 * 10 Dec 2026 (docs/plans/mr-p-board.md); names, ids and prices are synthetic.
 */

const SENT = Date.parse('2026-12-10T18:00:00Z');
const KICKOFF_S = Date.parse('2026-12-11T15:00:00Z') / 1000;
const NOW = new Date('2026-12-10T18:05:00Z');

const market = (code: string, prices: Record<string, number>, handicap = '', blocked = 0) => ({
  key: `${code}|${handicap}|`,
  code,
  handicap,
  param: '',
  blocked,
  prices: Object.entries(prices).map(([c, rate]) => ({ code: c, rate, blocked: 0 })),
});

const MARKETS = [
  market('1x2', { '1': 1.5, '2': 6.2, X: 4.1 }),
  market('DC', { '12': 1.2, '1X': 1.1, X2: 2.4 }),
  market('BTS', { Yes: 1.85, No: 1.95 }),
  market('OU', { Over: 1.9, Under: 1.9 }, '2.5'),
  market('OU', { Over: 1.4, Under: 2.9 }, '2'), // a whole line: not offered
  market('OU', { Over: 1.6, Under: 2.3 }, '2.25'), // a quarter line: not offered
  market('AH', { '1': 2.4, '2': 1.55 }, '-1.5'), // home -1.5 dearer than its 1X2 win: agrees
  market('AH', { '1': 1.1, '2': 6.5 }, '1.5'),
  market('EH', { '1': 2, X: 3, '2': 4 }, '-1'), // not read
];

const event = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  upcoming: 1,
  isLive: 0,
  startDate: KICKOFF_S,
  unix: KICKOFF_S,
  blocked: 0,
  sport: { id: 50 },
  country: { id: 47 },
  league: { id: 52 },
  team1: { id: 1 },
  team2: { id: 2 },
  markets: MARKETS,
  ...extra,
});

const page = (messages: unknown[], extra: Partial<Record<string, unknown>> = {}) =>
  JSON.stringify({
    route: 'direct',
    sessionId: 3,
    reset: false,
    oldest: 1,
    next: 1 + messages.length,
    gap: false,
    more: false,
    messages: messages.map((data, i) => ({
      seq: i + 1,
      at: '2026-12-10T18:00:01.000Z',
      socket: 'wss://ws.test/uws-player',
      ...(typeof data === 'string' ? { event: data } : { data }),
    })),
    ...extra,
  });

const MENU = {
  menu: { live: 1, prematch: 2 },
  sports: [{ id: 50, name: 'Football' }],
  countries: [{ id: 47, name: 'England' }],
  leagues: [
    { id: 52, name: 'Premier League', country: { id: 47 }, sport: { id: 50 } },
    { id: 99, name: 'ITF Somewhere', country: { id: 112 }, sport: { id: 52 } },
  ],
  wsUuid: 'x',
};

const TOP = {
  action: 'subscribeToTopEvents',
  requestId: 'r1',
  total: 3,
  hasMore: false,
  serverSentAt: SENT,
  teams: [
    { id: 1, name: 'Home FC' },
    { id: 2, name: 'Away FC' },
    { id: 3, name: 'Third FC' },
  ],
  events: [
    event(7001),
    event(7002, { sport: { id: 52 }, league: { id: 99 } }), // tennis: not read
    event(7003, { team1: { id: 3 }, team2: { id: 4 } }), // team 4 is named by a later update
  ],
};

function built(messages: unknown[]): ReturnType<typeof foldMrpPage> {
  return foldMrpPage(newMrpState(), parseMrpPage(page(messages))!);
}

describe("mr-p's messages page", () => {
  it('reads the cursor, the flags and the messages', () => {
    const p = parseMrpPage(page(['opened', MENU, { action: 'ping' }], { more: true, gap: true }))!;
    expect(p).toMatchObject({ sessionId: 3, next: 4, more: true, gap: true, reset: false });
    expect(p.messages.map((m) => m.event ?? 'data')).toEqual(['opened', 'data', 'data']);
    expect(mrpMessagesPath(null, null)).toBe('/api/ws/messages');
    expect(mrpMessagesPath(57, 3)).toBe('/api/ws/messages?since=57&session=3');
  });

  it('answers null for a document that is not one', () => {
    expect(parseMrpPage('nope')).toBeNull();
    expect(parseMrpPage(JSON.stringify({ messages: [] }))).toBeNull();
    expect(parseMrpPage(JSON.stringify({ sessionId: 1, next: 2 }))).toBeNull();
  });
});

describe("pissbett1's board from the snapshot", () => {
  it('names the football matches and maps their markets, priced as of the snapshot', () => {
    const state = built(['opened', MENU, TOP, { action: 'ping' }]);
    expect([state.sessionId, state.next, state.snapshotAt?.getTime()]).toEqual([3, 5, SENT]);
    const { matches, unnamed } = pissbettMatches(state, NOW);
    expect(unnamed).toBe(1); // 7003: team 4 has no name yet
    expect(matches).toHaveLength(1);
    const [m] = matches;
    expect(m).toMatchObject({
      id: '7001',
      home: 'Home FC',
      away: 'Away FC',
      leagueKey: 'pb-52',
      leagueName: 'Premier League',
      leagueGroup: 'England',
      sportTypeId: 50,
      expired: false,
    });
    expect(m!.kickoff.getTime()).toBe(KICKOFF_S * 1000);
    expect(m!.pricesAt?.getTime()).toBe(SENT);
    expect(m!.markets.map((x) => `${x.type}:${x.line ?? ''}`)).toEqual([
      '1x2:',
      'dc:',
      'btts:',
      'ou:2.5',
      'ah:-1.5',
      'ah:1.5',
    ]);
    expect(m!.markets[0]!.prices).toEqual([
      { code: '1', priceMilli: 1500 },
      { code: 'X', priceMilli: 4100 },
      { code: '2', priceMilli: 6200 },
    ]);
    expect(m!.markets[2]!.prices).toEqual([
      { code: 'yes', priceMilli: 1850 },
      { code: 'no', priceMilli: 1950 },
    ]);
    expect(m!.dropped).toBe(2); // the whole and the quarter total
  });

  it('merges later names and flags: a named team appears, a live match expires', () => {
    const state = built([
      MENU,
      TOP,
      {
        action: 'update',
        teams: [{ id: 4, name: 'Fourth FC' }],
        events: [{ id: 7001, isLive: 1 }],
      },
      { events: [{ id: 7003, meta: { prices: 10 } }] },
    ]);
    const { matches, unnamed } = pissbettMatches(state, NOW);
    expect(unnamed).toBe(0);
    expect(matches.find((m) => m.id === '7003')?.away).toBe('Fourth FC');
    expect(matches.find((m) => m.id === '7001')?.expired).toBe(true);
    // Past its kickoff, a match expires too.
    expect(pissbettMatches(state, new Date(KICKOFF_S * 1000)).matches.every((m) => m.expired)).toBe(
      true,
    );
  });

  it('M1: a kickoff an update moves is taken at once, not with the next snapshot', () => {
    const earlier = KICKOFF_S - 30 * 60;
    const state = built([
      MENU,
      TOP,
      {
        action: 'update',
        teams: [{ id: 4, name: 'Fourth FC' }],
        events: [
          { id: 7001, startDate: earlier },
          { id: 7003, startDate: 'x' },
        ],
      },
    ]);
    const { matches } = pissbettMatches(state, NOW);
    expect(matches.find((m) => m.id === '7001')?.kickoff).toEqual(new Date(earlier * 1000));
    // Not a number: the snapshot's kickoff stays.
    expect(matches.find((m) => m.id === '7003')?.kickoff).toEqual(new Date(KICKOFF_S * 1000));
  });

  it('a rebuilt session page, or another session, starts again; a later snapshot replaces the events', () => {
    const first = built([MENU, TOP]);
    const again = foldMrpPage(first, parseMrpPage(page([MENU], { reset: true, next: 9 }))!);
    expect([again.events.size, again.snapshotAt, again.next]).toEqual([0, null, 9]);
    const other = foldMrpPage(built([MENU, TOP]), parseMrpPage(page([MENU], { sessionId: 4 }))!);
    expect([other.sessionId, other.events.size]).toEqual([4, 0]);
    const later = foldMrpPage(
      built([MENU, TOP]),
      parseMrpPage(page([{ ...TOP, serverSentAt: SENT + 600_000, events: [event(7009)] }]))!,
    );
    expect([...later.events.keys()]).toEqual([7009]);
    expect(later.snapshotAt?.getTime()).toBe(SENT + 600_000);
  });

  it("keeps each list's latest snapshot; a match in several is priced as of the newest", () => {
    const upcoming = {
      action: 'subscribeToUpcomingEvents',
      requestId: 'upcoming-50--1',
      total: 1264,
      hasMore: true,
      serverSentAt: SENT + 60_000,
      teams: [{ id: 5, name: 'Fifth FC' }],
      events: [event(7001), event(7004, { team1: { id: 5 }, team2: { id: 1 } })],
    };
    // Leaving a page: the same actions answer with the events as { id, r: 1 }, no markets.
    const leftTop = {
      action: 'subscribeToTopEvents',
      requestId: 'unsubscribe-from-top-events',
      total: 0,
      serverSentAt: SENT + 90_000,
      teams: [],
      events: [{ id: 7001, r: 1 }],
    };
    const sports = {
      action: 'subscribeToSports',
      requestId: 'filter-sports-[50]-1-2',
      serverSentAt: SENT + 120_000,
      teams: [],
      events: [event(7005, { team1: { id: 2 }, team2: { id: 5 } })],
    };
    const leftSports = { ...sports, serverSentAt: SENT + 150_000, events: [{ id: 7005, r: 1 }] };
    const state = built([MENU, TOP, leftTop, upcoming, sports, leftSports]);
    expect(state.snapshotAt?.getTime()).toBe(SENT + 120_000);
    const at = (s: typeof state) =>
      Object.fromEntries(
        pissbettMatches(s, NOW).matches.map((m) => [m.id, (m.pricesAt?.getTime() ?? 0) - SENT]),
      );
    // 7003's away team is still unnamed; 7002 is tennis.
    expect(at(state)).toEqual({ '7001': 60_000, '7004': 60_000, '7005': 120_000 });

    // A later top snapshot replaces only the top list; an update reaches every list's copy.
    const later = foldMrpPage(
      state,
      parseMrpPage(
        page(
          [
            { ...TOP, serverSentAt: SENT + 600_000, events: [event(7009)] },
            { action: 'update', events: [{ id: 7004, isLive: 1 }] },
            // Updates carry the menu's counts and a few leagues: the names stay.
            { action: 'update', menu: { live: 3 }, leagues: [{ id: 52, count: 9 }], teams: [] },
          ],
          { next: 20 },
        ),
      )!,
    );
    expect(at(later)).toEqual({ '7001': 60_000, '7004': 60_000, '7005': 120_000, '7009': 600_000 });
    const live = pissbettMatches(later, NOW).matches.find((m) => m.id === '7004');
    expect(live?.expired).toBe(true);
  });
});

describe('pissbett1 markets', () => {
  it('drops incomplete, blocked and doubled books; handicaps against the 1X2 go', () => {
    const blockedPrice = {
      ...market('BTS', { Yes: 1.8, No: 2 }),
      prices: [
        { code: 'Yes', rate: 1.8, blocked: 1 },
        { code: 'No', rate: 2, blocked: 0 },
      ],
    };
    const out = pissbettMarkets([
      market('1x2', { '1': 1.5, X: 4.1 }), // incomplete
      market('DC', { '12': 1.2, '1X': 1.1, X2: 2.4 }, '', 1), // blocked
      blockedPrice,
      market('OU', { Over: 1.9, Under: 1.9 }, '2.5'),
      market('OU', { Over: 1.8, Under: 2 }, '2.5'), // the same line twice: neither
    ]);
    expect(out).toEqual({ markets: [], dropped: 5 });
    // Home -1.5 cheaper than the home win: the sign is wrong, the handicaps are not trusted.
    const wrongSign = pissbettMarkets([
      market('1x2', { '1': 1.5, '2': 6.2, X: 4.1 }),
      market('AH', { '1': 1.2, '2': 4.5 }, '-1.5'),
    ]);
    expect(wrongSign.markets.map((m) => m.type)).toEqual(['1x2']);
    expect(wrongSign.dropped).toBe(1);
  });
});
