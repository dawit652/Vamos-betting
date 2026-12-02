import { randomUUID } from 'node:crypto';
import {
  CompetitionsResponse,
  EventDetail,
  EventListResponse,
  SearchResponse,
  SportsResponse,
  type EventSummary,
} from '@vamos/contracts';
import type { Database } from '@vamos/db';
import {
  categories,
  competitionAliases,
  competitions,
  events,
  sports,
  teamAliases,
} from '@vamos/db/schema';
import { eq, sql } from 'drizzle-orm';
import { normalizeName } from '@vamos/scraper';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  decodeEventCursor,
  encodeEventCursor,
  addisAbabaDay,
} from '../src/modules/catalog/queries';
import { isSelectionOpen } from '../src/modules/catalog/views';
import {
  insertCategory,
  insertCompetition,
  insertEvent,
  insertMarket,
  insertSport,
  insertTeam,
  ONE_X_TWO,
} from './fixtures';
import { createTestContext, type TestContext } from './helpers';

// ---------------------------------------------------------------------------

const NOW = new Date('2026-10-08T12:00:00.000Z'); // 15:00 in Addis Ababa
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const hours = (n: number) => minutes(n * 60);

let ctx: TestContext;
let db: Database;

const ids = {} as Record<
  | 'football'
  | 'premier'
  | 'ethiopian'
  | 'caf'
  | 'closedCup'
  | 'nba'
  | 'atp'
  | 'arsenal'
  | 'chelsea'
  | 'liverpool'
  | 'stGeorge'
  | 'fasil'
  | 'ahly'
  | 'wydad'
  | 'celtics'
  | 'lakers'
  | 'sinner'
  | 'alcaraz',
  string
>;
const ev = {} as Record<
  | 'live'
  | 'soon'
  | 'tomorrow'
  | 'caf'
  | 'far'
  | 'finished'
  | 'inactive'
  | 'cancelled'
  | 'closedBetting'
  | 'nbaLive'
  | 'nbaSoon',
  { id: string; gameId: number }
>;
const atpEvents: string[] = [];
let soonMarkets: Record<string, Awaited<ReturnType<typeof insertMarket>>> = {};

/** A match that is listed: open for betting with an open 1X2 (the lists show nothing else). */
async function listedEvent(db: Database, fixture: Parameters<typeof insertEvent>[1]) {
  const event = await insertEvent(db, fixture);
  await insertMarket(db, event.id, '1x2', null, ONE_X_TWO);
  return event;
}
beforeAll(async () => {
  // These tests change the data and count queries, so they run with the list cache off.
  ctx = await createTestContext({ CATALOG_CACHE_SECONDS: '0' });
  ctx.clock.now = NOW;
  db = ctx.db.db;

  await insertSport(db, 'football', { en: 'Football', am: 'እግር ኳስ' }, 10);
  await insertSport(db, 'basketball', { en: 'Basketball', am: 'የቅርጫት ኳስ' }, 20);
  await insertSport(db, 'tennis', { en: 'Tennis', am: 'ቴኒስ' }, 30);
  await insertSport(db, 'volleyball', { en: 'Volleyball' }, 40, false);

  const england = await insertCategory(db, 'football', 'england', { en: 'England' }, 10, 'GB');
  const ethiopia = await insertCategory(
    db,
    'football',
    'ethiopia',
    { en: 'Ethiopia', am: 'ኢትዮጵያ' },
    20,
  );
  const africa = await insertCategory(db, 'football', 'africa', { en: 'Africa' }, 30);
  const usa = await insertCategory(db, 'basketball', 'usa', { en: 'USA' }, 10);
  const international = await insertCategory(db, 'tennis', 'international', { en: 'World' }, 10);

  ids.premier = await insertCompetition(db, {
    sportId: 'football',
    categoryId: england,
    slug: 'premier-league',
    name: { en: 'Premier League', am: 'ፕሪሚየር ሊግ' },
    featured: true,
    sortOrder: 10,
  });
  ids.closedCup = await insertCompetition(db, {
    sportId: 'football',
    categoryId: england,
    slug: 'closed-cup',
    name: { en: 'Closed Cup' },
    active: false,
    sortOrder: 20,
  });
  ids.ethiopian = await insertCompetition(db, {
    sportId: 'football',
    categoryId: ethiopia,
    slug: 'ethiopian-premier-league',
    name: { en: 'Ethiopian Premier League', am: 'የኢትዮጵያ ፕሪምየር ሊግ' },
    featured: true,
  });
  ids.caf = await insertCompetition(db, {
    sportId: 'football',
    categoryId: africa,
    slug: 'caf-champions-league',
    name: { en: 'CAF Champions League' },
    sortOrder: 10,
  });
  await insertCompetition(db, {
    sportId: 'football',
    categoryId: africa,
    slug: 'caf-confederation-cup',
    name: { en: 'CAF Confederation Cup' },
    sortOrder: 20,
  });
  ids.nba = await insertCompetition(db, {
    sportId: 'basketball',
    categoryId: usa,
    slug: 'nba',
    name: { en: 'NBA' },
    featured: true,
  });
  ids.atp = await insertCompetition(db, {
    sportId: 'tennis',
    categoryId: international,
    slug: 'atp-tour',
    name: { en: 'ATP Tour' },
    featured: true,
  });

  ids.arsenal = await insertTeam(db, 'football', 'Arsenal', { en: 'Arsenal' });
  ids.chelsea = await insertTeam(db, 'football', 'Chelsea', { en: 'Chelsea' });
  ids.liverpool = await insertTeam(db, 'football', 'Liverpool', { en: 'Liverpool' });
  ids.stGeorge = await insertTeam(db, 'football', 'St George', {
    en: 'Saint George',
    am: 'ቅዱስ ጊዮርጊስ',
  });
  ids.fasil = await insertTeam(db, 'football', 'Fasil Kenema', {
    en: 'Fasil Kenema',
    am: 'ፋሲል ከነማ',
  });
  ids.ahly = await insertTeam(db, 'football', 'Al Ahly', { en: 'Al Ahly' });
  ids.wydad = await insertTeam(db, 'football', 'Wydad', { en: 'Wydad AC' });
  ids.celtics = await insertTeam(db, 'basketball', 'Celtics', { en: 'Boston Celtics' });
  ids.lakers = await insertTeam(db, 'basketball', 'Lakers', { en: 'Los Angeles Lakers' });
  ids.sinner = await insertTeam(db, 'tennis', 'Sinner', { en: 'Jannik Sinner' });
  ids.alcaraz = await insertTeam(db, 'tennis', 'Alcaraz', { en: 'Carlos Alcaraz' });

  const pl = { sportId: 'football', competitionId: ids.premier };
  ev.live = await insertEvent(db, {
    ...pl,
    homeTeamId: ids.arsenal,
    awayTeamId: ids.chelsea,
    startTime: minutes(-30),
    status: 'live',
    liveMinute: 31,
    period: '1H',
    score: [1, 0],
  });
  await insertMarket(db, ev.live.id, 'cs', null, [['1-0', 6500]], 'closed');
  await insertMarket(
    db,
    ev.live.id,
    'btts',
    null,
    [
      ['yes', 1700],
      ['no', 2050],
    ],
    'suspended',
  );
  await insertMarket(db, ev.live.id, '1x2', null, ONE_X_TWO);
  await insertMarket(db, ev.live.id, 'ou', '2.5', [
    ['under', 1950],
    ['over', 1850],
  ]);
  await insertMarket(
    db,
    ev.live.id,
    'dnb',
    null,
    [
      ['1', 1300],
      ['2', 3300],
    ],
    'settled',
  );

  ev.soon = await insertEvent(db, {
    sportId: 'football',
    competitionId: ids.ethiopian,
    homeTeamId: ids.stGeorge,
    awayTeamId: ids.fasil,
    startTime: hours(2),
    gameId: 123,
  });
  soonMarkets = {
    htOneXTwo: await insertMarket(db, ev.soon.id, 'ht_1x2', null, ONE_X_TWO),
    ou25: await insertMarket(db, ev.soon.id, 'ou', '2.5', [
      ['over', 2100],
      ['under', 1720],
    ]),
    cs: await insertMarket(db, ev.soon.id, 'cs', null, [
      ['other', 9000],
      ['1-0', 6000],
      ['0-0', 8000],
    ]),
    oneXTwo: await insertMarket(db, ev.soon.id, '1x2', null, [
      ['X', 3100],
      ['2', 3900, 'suspended'],
      ['1', 2000],
    ]),
    ou15: await insertMarket(
      db,
      ev.soon.id,
      'ou',
      '1.5',
      [
        ['over', 1400],
        ['under', 2800],
      ],
      'suspended',
    ),
    dc: await insertMarket(db, ev.soon.id, 'dc', null, [
      ['X2', 1900],
      ['12', 1300],
      ['1X', 1250],
    ]),
    // Not a market type of the catalogue, or not one of football: never shown or counted.
    unknown: await insertMarket(db, ev.soon.id, 'corners', null, []),
    otherSport: await insertMarket(db, ev.soon.id, 'ml', null, [['1', 1500]]),
  };

  ev.tomorrow = await insertEvent(db, {
    ...pl,
    homeTeamId: ids.liverpool,
    awayTeamId: ids.arsenal,
    startTime: hours(30),
  });
  await insertMarket(db, ev.tomorrow.id, '1x2', null, ONE_X_TWO);
  ev.caf = await insertEvent(db, {
    sportId: 'football',
    competitionId: ids.caf,
    homeTeamId: ids.ahly,
    awayTeamId: ids.wydad,
    startTime: hours(3),
  });
  // Listed matches are open for betting with an open market (owner, 23 Nov 2026).
  await insertMarket(db, ev.caf.id, '1x2', null, ONE_X_TWO);
  ev.far = await insertEvent(db, {
    ...pl,
    homeTeamId: ids.chelsea,
    awayTeamId: ids.liverpool,
    // Beyond the 30-day upcoming window (UPCOMING_WINDOW_MS).
    startTime: hours(31 * 24),
  });
  await insertMarket(db, ev.far.id, '1x2', null, ONE_X_TWO);
  ev.finished = await insertEvent(db, {
    ...pl,
    homeTeamId: ids.chelsea,
    awayTeamId: ids.arsenal,
    startTime: hours(-3),
    status: 'finished',
    score: [2, 1],
    htScore: [1, 0],
  });
  await insertMarket(db, ev.finished.id, '1x2', null, [
    ['1', 1900, 'settled'],
    ['X', 3500, 'settled'],
    ['2', 4000, 'settled'],
  ]);
  ev.inactive = await insertEvent(db, {
    sportId: 'football',
    competitionId: ids.closedCup,
    homeTeamId: ids.arsenal,
    awayTeamId: ids.liverpool,
    startTime: hours(1),
  });
  ev.cancelled = await insertEvent(db, {
    ...pl,
    homeTeamId: ids.liverpool,
    awayTeamId: ids.chelsea,
    startTime: hours(1),
    status: 'cancelled',
  });
  ev.closedBetting = await insertEvent(db, {
    ...pl,
    homeTeamId: ids.arsenal,
    awayTeamId: ids.liverpool,
    startTime: hours(4),
    bettingOpen: false,
  });
  await insertMarket(db, ev.closedBetting.id, '1x2', null, ONE_X_TWO);

  ev.nbaLive = await insertEvent(db, {
    sportId: 'basketball',
    competitionId: ids.nba,
    homeTeamId: ids.celtics,
    awayTeamId: ids.lakers,
    startTime: minutes(-50),
    status: 'live',
    period: 'Q3',
    score: [71, 66],
  });
  await insertMarket(db, ev.nbaLive.id, 'total', '215.5', [
    ['over', 1900],
    ['under', 1900],
  ]);
  await insertMarket(db, ev.nbaLive.id, 'ml', null, [
    ['2', 2600],
    ['1', 1500],
  ]);
  ev.nbaSoon = await insertEvent(db, {
    sportId: 'basketball',
    competitionId: ids.nba,
    homeTeamId: ids.lakers,
    awayTeamId: ids.celtics,
    startTime: hours(5),
  });
  await insertMarket(db, ev.nbaSoon.id, 'ml', null, [
    ['1', 1500],
    ['2', 2500],
  ]);

  // 25 tennis matches for pagination: pairs share a start time, and two start
  // within the same millisecond (microsecond precision must survive the cursor).
  for (let i = 0; i < 25; i++) {
    const event = await insertEvent(db, {
      sportId: 'tennis',
      competitionId: ids.atp,
      homeTeamId: i % 2 === 0 ? ids.sinner : ids.alcaraz,
      awayTeamId: i % 2 === 0 ? ids.alcaraz : ids.sinner,
      startTime: hours(1 + Math.floor(i / 2)),
    });
    await insertMarket(db, event.id, 'winner', null, [
      ['1', 1800],
      ['2', 2000],
    ]);
    atpEvents.push(event.id);
  }
  await db.execute(
    sql`UPDATE ${events} SET start_time = '2026-10-08T13:00:00.123456Z' WHERE id = ${atpEvents[0]!}`,
  );
  await db.execute(
    sql`UPDATE ${events} SET start_time = '2026-10-08T13:00:00.123789Z' WHERE id = ${atpEvents[1]!}`,
  );
});

afterAll(async () => {
  await ctx?.close();
});

async function get(url: string) {
  return ctx.app.inject({ method: 'GET', url });
}

async function listIds(url: string): Promise<string[]> {
  const response = await get(url);
  expect(response.statusCode).toBe(200);
  return EventListResponse.parse(response.json()).items.map((item) => item.id);
}

/** Every page of a list, following nextCursor (from `start` when given). */
async function allPages(
  url: string,
  limit: number,
  start: string | null = null,
): Promise<EventSummary[][]> {
  const pages: EventSummary[][] = [];
  let cursor: string | null = start;
  do {
    const separator = url.includes('?') ? '&' : '?';
    const query: string = `${url}${separator}limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`;
    const response = await get(query);
    expect(response.statusCode).toBe(200);
    const body = EventListResponse.parse(response.json());
    pages.push(body.items);
    cursor = body.nextCursor;
  } while (cursor !== null && pages.length < 50);
  return pages;
}

describe('GET /sports', () => {
  it('lists active sports with live and next-30-day scheduled counts', async () => {
    const response = await get('/sports');
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=5');
    const body = SportsResponse.parse(response.json());
    expect(body.items).toEqual([
      // live: the PL match. upcoming: soon, tomorrow, caf (not closedBetting, not far,
      // finished, cancelled, or the inactive competition's match).
      {
        id: 'football',
        name: { en: 'Football', am: 'እግር ኳስ' },
        liveCount: 1,
        upcomingCount: 3,
      },
      {
        id: 'basketball',
        name: { en: 'Basketball', am: 'የቅርጫት ኳስ' },
        liveCount: 1,
        upcomingCount: 1,
      },
      { id: 'tennis', name: { en: 'Tennis', am: 'ቴኒስ' }, liveCount: 0, upcomingCount: 25 },
    ]);
  });
});

describe('GET /sports/:sport/competitions', () => {
  it('groups the active competitions by category with their event counts', async () => {
    const response = await get('/sports/football/competitions');
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=5');
    const body = CompetitionsResponse.parse(response.json());
    expect(body.items).toEqual([
      {
        // Names without Amharic get it from amharicName (@vamos/core).
        category: { slug: 'england', name: { en: 'England', am: 'እንግሊዝ' }, countryCode: 'GB' },
        competitions: [
          {
            slug: 'premier-league',
            name: { en: 'Premier League', am: 'ፕሪሚየር ሊግ' },
            eventCount: 2, // live, tomorrow (closedBetting is not listed: betting closed)
            featured: true,
          },
        ],
      },
      {
        category: {
          slug: 'ethiopia',
          name: { en: 'Ethiopia', am: 'ኢትዮጵያ' },
          countryCode: null,
        },
        competitions: [
          {
            slug: 'ethiopian-premier-league',
            name: { en: 'Ethiopian Premier League', am: 'የኢትዮጵያ ፕሪምየር ሊግ' },
            eventCount: 1,
            featured: true,
          },
        ],
      },
      {
        category: { slug: 'africa', name: { en: 'Africa', am: 'አፍሪካ' }, countryCode: null },
        competitions: [
          {
            slug: 'caf-champions-league',
            name: { en: 'CAF Champions League', am: 'የካፍ ሻምፒየንስ ሊግ' },
            eventCount: 1,
            featured: false,
          },
          {
            slug: 'caf-confederation-cup',
            name: { en: 'CAF Confederation Cup', am: 'የካፍ ኮንፌዴሬሽን ዋንጫ' },
            eventCount: 0,
            featured: false,
          },
        ],
      },
    ]);
  });

  it('is 404 for an unknown or inactive sport', async () => {
    for (const sport of ['cricket', 'volleyball', 'FOOTBALL']) {
      const response = await get(`/sports/${sport}/competitions`);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'not_found' } });
    }
  });
});

describe('GET /events', () => {
  it('defaults to football highlights: featured, live or within 24h, live first', async () => {
    const response = await get('/events');
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=5');
    const body = EventListResponse.parse(response.json());
    expect(body.items.map((item) => item.id)).toEqual([ev.live.id, ev.soon.id]);
    expect(body.nextCursor).toBeNull();
  });

  it('falls back to every league when no featured one has a match within 24h', async () => {
    const featured = await db.execute<{ id: string }>(
      sql`UPDATE competitions SET featured = false WHERE featured RETURNING id`,
    );
    try {
      const body = EventListResponse.parse(
        (await get('/events?filter=highlights&limit=100')).json(),
      );
      const ids = body.items.map((item) => item.id);
      // The featured leagues' matches are still there, and the others' too (the CAF match).
      expect(ids).toEqual(expect.arrayContaining([ev.live.id, ev.soon.id]));
      expect(ids).not.toContain(ev.closedBetting.id);
      expect(ids).toContain(ev.caf.id);
      // Not tomorrow's match beyond 24h, and in start order (live first).
      expect(ids).not.toContain(ev.tomorrow.id);
      const starts = body.items.map((item) => item.startTime);
      expect([...starts].sort()).toEqual(starts);
    } finally {
      const back = featured.rows.map((r) => r.id);
      if (back.length > 0) {
        await db.execute(
          sql`UPDATE competitions SET featured = true WHERE id IN (${sql.join(
            back.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        );
      }
    }
  });

  it('builds list rows with the main market, "+N markets" and game id', async () => {
    const body = EventListResponse.parse((await get('/events?filter=highlights')).json());
    const [live, soon, closed] = body.items;

    expect(live).toMatchObject({
      gameId: String(ev.live.gameId).padStart(4, '0'),
      sport: 'football',
      competition: {
        slug: 'premier-league',
        name: { en: 'Premier League', am: 'ፕሪሚየር ሊግ' },
        category: { en: 'England' },
      },
      home: { id: ids.arsenal, name: { en: 'Arsenal' }, shortName: 'Arsenal' },
      away: { id: ids.chelsea, name: { en: 'Chelsea' }, shortName: 'Chelsea' },
      startTime: minutes(-30).toISOString(),
      status: 'live',
      liveMinute: 31,
      period: '1H',
      score: { home: 1, away: 0 },
      // ou 2.5 (open) and btts (suspended); not cs (closed) or dnb (settled).
      marketCount: 2,
      // ou 2.5 (2) and btts (2).
      optionCount: 4,
    });
    expect(live?.mainMarket).toMatchObject({
      type: '1x2',
      line: null,
      name: { en: 'Match Result', am: 'የጨዋታ ውጤት' },
      status: 'open',
    });
    expect(live?.mainMarket?.selections.map((s) => [s.code, s.label, s.oddsMilli, s.open])).toEqual(
      [
        ['1', { en: 'Arsenal', am: 'Arsenal' }, 1850, true],
        ['X', { en: 'Draw', am: 'አቻ' }, 3400, true],
        ['2', { en: 'Chelsea', am: 'Chelsea' }, 4200, true],
      ],
    );

    expect(soon).toMatchObject({
      gameId: '0123',
      status: 'scheduled',
      score: null,
      liveMinute: null,
      // dc, ou 1.5 (suspended), ou 2.5, ht_1x2, cs; not the unknown market type.
      marketCount: 5,
      // Their selections: dc 3, ou 1.5 2, ou 2.5 2, ht_1x2 3, cs 3.
      optionCount: 13,
    });
    expect(soon?.home.name).toEqual({ en: 'Saint George', am: 'ቅዱስ ጊዮርጊስ' });
    expect(soon?.mainMarket?.selections.map((s) => [s.code, s.label.am, s.open])).toEqual([
      ['1', 'ቅዱስ ጊዮርጊስ', true],
      ['X', 'አቻ', true],
      ['2', 'ፋሲል ከነማ', false],
    ]);

    // Betting closed: not listed at all (owner, 23 Nov 2026), rather than a row of padlocks.
    expect(closed).toBeUndefined();
  });

  it('leaves out a match whose 1X2 is suspended, though its other markets are open (GS2)', async () => {
    const padlocked = await insertEvent(db, {
      sportId: 'football',
      competitionId: ids.caf,
      homeTeamId: ids.ahly,
      awayTeamId: ids.wydad,
      startTime: hours(5),
    });
    await insertMarket(db, padlocked.id, '1x2', null, ONE_X_TWO, 'suspended');
    await insertMarket(db, padlocked.id, 'ou', '2.5', [
      ['over', 1900],
      ['under', 1900],
    ]);
    try {
      expect(await listIds('/events?filter=upcoming')).not.toContain(padlocked.id);
      expect(await listIds('/events?filter=today')).not.toContain(padlocked.id);
    } finally {
      await db.execute(sql`DELETE FROM events WHERE id = ${padlocked.id}`);
    }
  });

  it('filters upcoming: scheduled within 30 days, in start order', async () => {
    expect(await listIds('/events?filter=upcoming')).toEqual([
      ev.soon.id,
      ev.caf.id,
      ev.tomorrow.id,
    ]);
    expect(await listIds('/events?filter=upcoming&sport=basketball')).toEqual([ev.nbaSoon.id]);
  });

  it('lists the Top leagues first, in their order, then the rest by start time (owner, 2 Dec 2026)', async () => {
    expect(await listIds('/events?filter=upcoming&top=premier-league')).toEqual([
      ev.tomorrow.id,
      ev.soon.id,
      ev.caf.id,
    ]);
    const top = 'top=caf-champions-league,premier-league';
    expect(await listIds(`/events?filter=upcoming&${top}`)).toEqual([
      ev.caf.id,
      ev.tomorrow.id,
      ev.soon.id,
    ]);
    // One by one, the same order: the cursor carries the rank, nothing repeats or goes missing.
    const pages = await allPages(`/events?filter=upcoming&${top}`, 1);
    expect(pages.flat().map((event) => event.id)).toEqual([ev.caf.id, ev.tomorrow.id, ev.soon.id]);
    // A cursor of one order is refused by the other; a slug list must be slugs.
    const first = await get('/events?filter=upcoming&limit=1&top=premier-league');
    const cursor = EventListResponse.parse(first.json()).nextCursor;
    expect(cursor).not.toBeNull();
    expect((await get(`/events?filter=upcoming&limit=1&cursor=${cursor}`)).statusCode).toBe(400);
    expect((await get('/events?filter=upcoming&top=Not%20A%20Slug')).statusCode).toBe(400);
  });

  it('filters live', async () => {
    expect(await listIds('/events?filter=live')).toEqual([ev.live.id]);
    const response = await get('/events?filter=live&sport=basketball');
    const body = EventListResponse.parse(response.json());
    expect(body.items.map((item) => item.id)).toEqual([ev.nbaLive.id]);
    expect(body.items[0]?.mainMarket?.type).toBe('ml');
    expect(body.items[0]?.marketCount).toBe(1);
    expect(body.items[0]?.score).toEqual({ home: 71, away: 66 });
  });

  it('filters by competition slug', async () => {
    expect(await listIds('/events?filter=upcoming&competition=premier-league')).toEqual([
      ev.tomorrow.id,
    ]);
    expect(await listIds('/events?filter=upcoming&competition=nope')).toEqual([]);
    // A competition slug of another sport matches nothing.
    expect(await listIds('/events?filter=live&competition=nba')).toEqual([]);
  });

  it('filters by startsWithinHours: from now, soonest first, paged', async () => {
    expect(await listIds('/events?filter=upcoming&startsWithinHours=1')).toEqual([]);
    expect(await listIds('/events?filter=upcoming&startsWithinHours=3')).toEqual([ev.soon.id]);
    expect(await listIds('/events?filter=upcoming&startsWithinHours=4')).toEqual([
      ev.soon.id,
      ev.caf.id,
    ]);
    expect(await listIds('/events?filter=upcoming&startsWithinHours=24')).toEqual([
      ev.soon.id,
      ev.caf.id,
    ]);
    const pages = await allPages('/events?filter=upcoming&startsWithinHours=24', 1);
    expect(pages.map((page) => page.map((item) => item.id))).toEqual([[ev.soon.id], [ev.caf.id]]);
  });

  it('filters by Addis Ababa day: today, a later day, and up to today + 30', async () => {
    // Today's tab: live or scheduled today; upcoming never lists what has started.
    expect(await listIds('/events?filter=today&day=2026-10-08')).toEqual(
      await listIds('/events?filter=today'),
    );
    expect(await listIds('/events?filter=upcoming&day=2026-10-08')).toEqual([
      ev.soon.id,
      ev.caf.id,
    ]);
    // 21:00 Addis on the 9th.
    expect(await listIds('/events?filter=upcoming&day=2026-10-09')).toEqual([ev.tomorrow.id]);
    expect(await listIds('/events?filter=today&day=2026-10-09')).toEqual([ev.tomorrow.id]);
    expect(await listIds('/events?filter=upcoming&day=2026-10-11')).toEqual([]);
    expect(await listIds('/events?filter=upcoming&day=2026-11-07')).toEqual([]); // today + 30
    // A match four weeks away is in Upcoming, on its day and in the whole 30-day list.
    const inFourWeeks = await listedEvent(db, {
      sportId: 'football',
      competitionId: ids.caf,
      homeTeamId: ids.ahly,
      awayTeamId: ids.wydad,
      startTime: hours(28 * 24),
    });
    try {
      expect(await listIds('/events?filter=upcoming&day=2026-11-05')).toEqual([inFourWeeks.id]);
      expect(await listIds('/events?filter=upcoming&competition=caf-champions-league')).toContain(
        inFourWeeks.id,
      );
    } finally {
      await db.delete(events).where(eq(events.id, inFourWeeks.id));
    }
    // Midnight Addis is 21:00 UTC: the day boundaries follow the Addis calendar.
    const lateOnNinth = await listedEvent(db, {
      sportId: 'football',
      competitionId: ids.caf,
      homeTeamId: ids.wydad,
      awayTeamId: ids.ahly,
      startTime: new Date('2026-10-09T20:59:59.999Z'),
    });
    const earlyOnTenth = await listedEvent(db, {
      sportId: 'football',
      competitionId: ids.caf,
      homeTeamId: ids.ahly,
      awayTeamId: ids.wydad,
      startTime: new Date('2026-10-09T21:00:00.000Z'),
    });
    try {
      expect(await listIds('/events?filter=upcoming&day=2026-10-09')).toEqual([
        ev.tomorrow.id,
        lateOnNinth.id,
      ]);
      expect(await listIds('/events?filter=upcoming&day=2026-10-10')).toEqual([earlyOnTenth.id]);
    } finally {
      await db.delete(events).where(eq(events.id, lateOnNinth.id));
      await db.delete(events).where(eq(events.id, earlyOnTenth.id));
    }
  });

  it('filters by country (category slug)', async () => {
    expect(await listIds('/events?filter=highlights&country=ethiopia')).toEqual([ev.soon.id]);
    expect(await listIds('/events?filter=today&country=africa')).toEqual([ev.caf.id]);
    expect(await listIds('/events?filter=highlights&country=england')).toEqual([ev.live.id]);
    expect(await listIds('/events?filter=today&country=nope')).toEqual([]);
    // A category of another sport matches nothing.
    expect(await listIds('/events?filter=live&country=usa')).toEqual([]);
    // Combines with day.
    expect(await listIds('/events?filter=upcoming&country=england&day=2026-10-09')).toEqual([
      ev.tomorrow.id,
    ]);
  });

  it("takes in every category of the same country: ours and the board's are one chip", async () => {
    const board = await insertCategory(db, 'football', 'hl-england', { en: 'England' }, 900, 'GB');
    const boardLeague = await insertCompetition(db, {
      sportId: 'football',
      categoryId: board,
      slug: 'hl-national-league',
      name: { en: 'National League' },
      sortOrder: 10,
    });
    const extra = await insertEvent(db, {
      sportId: 'football',
      competitionId: boardLeague,
      homeTeamId: ids.arsenal,
      awayTeamId: ids.chelsea,
      startTime: minutes(-20),
      status: 'live',
      liveMinute: 20,
      period: '1H',
      score: [0, 0],
    });
    try {
      for (const slug of ['england', 'hl-england']) {
        const found = await listIds(`/events?filter=live&country=${slug}`);
        expect(found, slug).toEqual(expect.arrayContaining([ev.live.id, extra.id]));
      }
      // A category without a country code stays only itself.
      expect(await listIds('/events?filter=today&country=africa')).toEqual([ev.caf.id]);
    } finally {
      await db.delete(events).where(eq(events.id, extra.id));
      await db.delete(competitions).where(eq(competitions.id, boardLeague));
      await db.delete(categories).where(eq(categories.id, board));
    }
  });

  it('returns the double chance market as mainMarket with market=dc', async () => {
    const body = EventListResponse.parse((await get('/events?filter=highlights&market=dc')).json());
    const byId = new Map(body.items.map((item) => [item.id, item]));
    expect(byId.get(ev.soon.id)?.mainMarket).toMatchObject({
      type: 'dc',
      selections: [
        { code: '1X', oddsMilli: 1250, label: { en: 'Saint George or Draw' } },
        { code: '12', oddsMilli: 1300 },
        { code: 'X2', oddsMilli: 1900 },
      ],
    });
    // No double chance market: null, the event is still listed.
    expect(byId.get(ev.live.id)?.mainMarket).toBeNull();
    expect(byId.size).toBe(2);
    // The default and '1x2' are the 1X2.
    for (const url of ['/events?filter=highlights', '/events?filter=highlights&market=1x2']) {
      const items = EventListResponse.parse((await get(url)).json()).items;
      expect(items.find((item) => item.id === ev.soon.id)?.mainMarket?.type).toBe('1x2');
    }
    // Other sports offer no double chance.
    const nba = EventListResponse.parse(
      (await get('/events?sport=basketball&filter=live&market=dc')).json(),
    );
    expect(nba.items.map((item) => item.mainMarket)).toEqual([null]);
  });

  it('filters today by the Addis Ababa calendar date (midnight is 21:00 UTC)', async () => {
    // 15:00 in Addis: today runs from 2026-10-07T21:00Z to 2026-10-08T21:00Z.
    expect(addisAbabaDay(NOW)).toEqual({
      start: new Date('2026-10-07T21:00:00.000Z'),
      end: new Date('2026-10-08T21:00:00.000Z'),
    });
    expect(await listIds('/events?filter=today')).toEqual([ev.live.id, ev.soon.id, ev.caf.id]);

    const beforeMidnight = await listedEvent(db, {
      sportId: 'football',
      competitionId: ids.caf,
      homeTeamId: ids.wydad,
      awayTeamId: ids.ahly,
      startTime: new Date('2026-10-08T20:59:59.999Z'),
    });
    const atMidnight = await listedEvent(db, {
      sportId: 'football',
      competitionId: ids.caf,
      homeTeamId: ids.ahly,
      awayTeamId: ids.wydad,
      startTime: new Date('2026-10-08T21:00:00.000Z'),
    });
    try {
      const today = await listIds('/events?filter=today&competition=caf-champions-league');
      expect(today).toEqual([ev.caf.id, beforeMidnight.id]);

      // At 21:00 UTC it is already tomorrow in Addis Ababa.
      ctx.clock.now = new Date('2026-10-08T21:00:00.000Z');
      expect(await listIds('/events?filter=today&competition=caf-champions-league')).toEqual([
        atMidnight.id,
      ]);
      // The CAF match kicked off at 15:00 UTC: by 20:59 it is no longer listed (not bettable,
      // and API-Football never reports in-play), the later one still is.
      ctx.clock.now = new Date('2026-10-08T20:59:59.999Z');
      expect(await listIds('/events?filter=today&competition=caf-champions-league')).toEqual([
        beforeMidnight.id,
      ]);
    } finally {
      ctx.clock.now = NOW;
      await db.delete(events).where(eq(events.id, beforeMidnight.id));
      await db.delete(events).where(eq(events.id, atMidnight.id));
    }
  });

  it('pages by (start time, id) without gaps or repeats', async () => {
    const all = EventListResponse.parse(
      (await get('/events?sport=tennis&filter=upcoming&limit=100')).json(),
    ).items;
    expect(all).toHaveLength(25);
    expect(new Set(all.map((item) => item.id))).toEqual(new Set(atpEvents));
    // Ordered by the exact start time (microseconds, so the two 13:00:00.123xxx
    // matches keep their order) and then id.
    const expected = await db.execute<{ id: string }>(
      sql`SELECT id FROM ${events} WHERE sport_id = 'tennis' ORDER BY start_time, id`,
    );
    expect(all.map((item) => item.id)).toEqual(expected.rows.map((row) => row.id));
    expect(all.slice(0, 2).map((item) => item.id)).toEqual(atpEvents.slice(0, 2));
    expect(all[0]?.startTime).toBe('2026-10-08T13:00:00.123Z');
    expect(all[1]?.startTime).toBe('2026-10-08T13:00:00.123Z');

    for (const limit of [1, 2, 7, 24, 25]) {
      const pages = await allPages('/events?sport=tennis&filter=upcoming', limit);
      expect(pages.flat().map((item) => item.id)).toEqual(all.map((item) => item.id));
      expect(pages.at(-1)?.length).toBeGreaterThan(0);
      for (const page of pages) expect(page.length).toBeLessThanOrEqual(limit);
    }
  });

  it('keeps its place when events are added before the cursor', async () => {
    const first = EventListResponse.parse(
      (await get('/events?sport=tennis&filter=upcoming&limit=10')).json(),
    );
    expect(first.nextCursor).not.toBeNull();
    const early = await insertEvent(db, {
      sportId: 'tennis',
      competitionId: ids.atp,
      homeTeamId: ids.sinner,
      awayTeamId: ids.alcaraz,
      startTime: minutes(10),
    });
    try {
      const rest = (
        await allPages('/events?sport=tennis&filter=upcoming', 10, first.nextCursor)
      ).flat();
      const seen = [...first.items, ...rest].map((item) => item.id);
      expect(seen).toHaveLength(25);
      expect(new Set(seen).size).toBe(25);
      expect(seen).not.toContain(early.id);
    } finally {
      await db.delete(events).where(eq(events.id, early.id));
    }
  });

  it('rejects malformed cursors and queries', async () => {
    const valid = encodeEventCursor({
      startTime: '2026-10-08T13:00:00.123456Z',
      id: randomUUID(),
    });
    expect(decodeEventCursor(valid).startTime).toBe('2026-10-08T13:00:00.123456Z');
    expect((await get(`/events?cursor=${valid}`)).statusCode).toBe(200);
    const yearOne = encodeEventCursor({
      startTime: '0001-01-01T00:00:00.000000Z',
      id: randomUUID(),
    });
    expect((await get(`/events?cursor=${yearOne}`)).statusCode).toBe(200);

    const bad = [
      'not a cursor!',
      Buffer.from('{"a":1}').toString('base64url'),
      Buffer.from(JSON.stringify(['2026-13-40T13:00:00.000000Z', randomUUID()])).toString(
        'base64url',
      ),
      Buffer.from(JSON.stringify(['2026-10-08T13:00:00.000000Z', 'x'])).toString('base64url'),
      Buffer.from(JSON.stringify(['2026-10-08T13:00:00Z', randomUUID()])).toString('base64url'),
      // Year 0000 is a valid JavaScript date but out of PostgreSQL's range (regression: was 500).
      Buffer.from(JSON.stringify(['0000-01-01T00:00:00.000000Z', randomUUID()])).toString(
        'base64url',
      ),
    ];
    for (const cursor of bad) {
      const response = await get(`/events?cursor=${encodeURIComponent(cursor)}`);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'invalid_cursor' } });
    }
    const days = [
      '2026-10-07', // yesterday (Addis)
      '2026-11-08', // today + 31
      '2026-02-30', // not a calendar date
      '2026-1-9',
      '20261009',
      'tomorrow',
    ];
    for (const day of days) {
      const response = await get(`/events?filter=upcoming&day=${day}`);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'validation_error' } });
    }
    for (const query of [
      'filter=soon',
      'sport=cricket',
      'limit=0',
      'limit=101',
      'market=ou',
      'country=',
    ]) {
      const response = await get(`/events?${query}`);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'validation_error' } });
    }
  });

  it('loads a page with a fixed number of queries (no N+1)', async () => {
    const pool = ctx.db.pool;
    const original = pool.query.bind(pool);
    let queries = 0;
    (pool as { query: unknown }).query = (...args: unknown[]) => {
      queries += 1;
      return (original as (...a: unknown[]) => unknown)(...args);
    };
    try {
      const response = await get('/events?sport=tennis&filter=upcoming&limit=25');
      expect(EventListResponse.parse(response.json()).items).toHaveLength(25);
      expect(queries).toBe(4); // events, markets, option counts, main-market selections
    } finally {
      (pool as { query: unknown }).query = original;
    }
  });
});

describe('GET /events/:id and /events/by-game-id/:gameId', () => {
  it('returns every market in display order with ordered, labelled selections', async () => {
    const response = await get(`/events/${ev.soon.id}`);
    expect(response.statusCode).toBe(200);
    const body = EventDetail.parse(response.json());
    expect(body.id).toBe(ev.soon.id);
    expect(body.gameId).toBe('0123');
    expect(body.htScore).toBeNull();
    expect(body.marketCount).toBe(5);
    expect(body.optionCount).toBe(13);
    expect(body.mainMarket?.id).toBe(soonMarkets.oneXTwo!.id);
    expect(body.markets.map((m) => [m.type, m.line, m.status, m.name.en])).toEqual([
      ['1x2', null, 'open', 'Match Result'],
      ['dc', null, 'open', 'Double Chance'],
      ['ou', '1.5', 'suspended', 'Total Goals Over/Under'],
      ['ou', '2.5', 'open', 'Total Goals Over/Under'],
      ['ht_1x2', null, 'open', 'Half-time Result'],
      ['cs', null, 'open', 'Correct Score'],
    ]);
    const byType = (type: string, line: string | null = null) =>
      body.markets.find((m) => m.type === type && m.line === line)!;
    expect(byType('dc').selections.map((s) => [s.code, s.label])).toEqual([
      ['1X', { en: 'Saint George or Draw', am: 'ቅዱስ ጊዮርጊስ ወይም አቻ' }],
      ['12', { en: 'Saint George or Fasil Kenema', am: 'ቅዱስ ጊዮርጊስ ወይም ፋሲል ከነማ' }],
      ['X2', { en: 'Draw or Fasil Kenema', am: 'አቻ ወይም ፋሲል ከነማ' }],
    ]);
    expect(byType('ou', '2.5').selections.map((s) => [s.code, s.label, s.oddsMilli])).toEqual([
      ['over', { en: 'Over 2.5', am: 'ከ2.5 በላይ' }, 2100],
      ['under', { en: 'Under 2.5', am: 'ከ2.5 በታች' }, 1720],
    ]);
    expect(byType('ou', '1.5').selections.every((s) => !s.open)).toBe(true);
    expect(byType('cs').selections.map((s) => s.code)).toEqual(['0-0', '1-0', 'other']);
    expect(byType('cs').selections[2]?.label).toEqual({ en: 'Any other score', am: 'ሌላ ውጤት' });
    expect(byType('1x2').selections.map((s) => s.id)).toEqual([
      soonMarkets.oneXTwo!.selectionIds['1'],
      soonMarkets.oneXTwo!.selectionIds['X'],
      soonMarkets.oneXTwo!.selectionIds['2'],
    ]);
  });

  it('finds an event by its Game ID, padded or not', async () => {
    const padded = await get('/events/by-game-id/0123');
    expect(padded.statusCode).toBe(200);
    expect(EventDetail.parse(padded.json()).id).toBe(ev.soon.id);
    const plain = await get('/events/by-game-id/123');
    expect(EventDetail.parse(plain.json()).id).toBe(ev.soon.id);

    const live = await get(`/events/by-game-id/${ev.nbaLive.gameId}`);
    const detail = EventDetail.parse(live.json());
    expect(detail.sport).toBe('basketball');
    expect(detail.markets.map((m) => [m.type, m.line])).toEqual([
      ['ml', null],
      ['total', '215.5'],
    ]);
  });

  it('shows finished events with their scores and closed selections', async () => {
    const body = EventDetail.parse((await get(`/events/${ev.finished.id}`)).json());
    expect(body.status).toBe('finished');
    expect(body.score).toEqual({ home: 2, away: 1 });
    expect(body.htScore).toEqual({ home: 1, away: 0 });
    expect(body.marketCount).toBe(0);
    expect(body.markets.flatMap((m) => m.selections).every((s) => !s.open)).toBe(true);
  });

  it('is 404 for events of an inactive competition or sport, like every list (regression)', async () => {
    // The closed cup's match is in no list, so it is not found by id or Game ID either.
    expect(await listIds('/events?filter=upcoming')).not.toContain(ev.inactive.id);
    for (const url of [`/events/${ev.inactive.id}`, `/events/by-game-id/${ev.inactive.gameId}`]) {
      const response = await get(url);
      expect(response.statusCode, url).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'not_found' } });
    }
    await db.update(sports).set({ active: false }).where(eq(sports.id, 'basketball'));
    try {
      expect((await get(`/events/${ev.nbaSoon.id}`)).statusCode).toBe(404);
      expect((await get(`/events/by-game-id/${ev.nbaLive.gameId}`)).statusCode).toBe(404);
    } finally {
      await db.update(sports).set({ active: true }).where(eq(sports.id, 'basketball'));
    }
    expect((await get(`/events/${ev.nbaSoon.id}`)).statusCode).toBe(200);
  });

  it('is 404 for unknown or malformed ids', async () => {
    for (const url of [
      `/events/${randomUUID()}`,
      '/events/not-a-uuid',
      '/events/1234',
      '/events/by-game-id/99999',
      '/events/by-game-id/99',
      '/events/by-game-id/abc',
      '/events/by-game-id/1234567',
    ]) {
      const response = await get(url);
      expect(response.statusCode, url).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'not_found' } });
    }
  });
});

describe('selection open flag', () => {
  const event = {
    status: 'scheduled',
    bettingOpen: true,
    startTime: hours(1),
    closeLeadMs: 0,
  } as const;
  const market = { status: 'open' } as const;
  const selection = { status: 'open' } as const;

  it('closes the close lead before the start time (a late feed cannot leave betting open)', () => {
    const late = { ...event, closeLeadMs: 5 * 60_000 };
    expect(isSelectionOpen(late, market, selection, minutes(54))).toBe(true);
    expect(isSelectionOpen(late, market, selection, minutes(55))).toBe(false);
    expect(isSelectionOpen(late, market, selection, minutes(59))).toBe(false);
  });

  it('is open only when selection, market and event all allow betting', () => {
    expect(isSelectionOpen(event, market, selection, NOW)).toBe(true);
    expect(isSelectionOpen({ ...event, status: 'live' }, market, selection, NOW)).toBe(true);
    expect(isSelectionOpen(event, market, { status: 'suspended' }, NOW)).toBe(false);
    expect(isSelectionOpen(event, market, { status: 'settled' }, NOW)).toBe(false);
    for (const status of ['suspended', 'closed', 'settled', 'void'] as const) {
      expect(isSelectionOpen(event, { status }, selection, NOW)).toBe(false);
    }
    expect(isSelectionOpen({ ...event, bettingOpen: false }, market, selection, NOW)).toBe(false);
    for (const status of ['finished', 'cancelled', 'postponed', 'abandoned'] as const) {
      expect(isSelectionOpen({ ...event, status }, market, selection, NOW)).toBe(false);
    }
    // Prematch betting closes at the start time, even before the kick-off is recorded.
    expect(isSelectionOpen(event, market, selection, hours(1))).toBe(false);
    expect(isSelectionOpen({ ...event, startTime: minutes(-30) }, market, selection, NOW)).toBe(
      false,
    );
    expect(
      isSelectionOpen(
        { ...event, status: 'live', startTime: minutes(-30) },
        market,
        selection,
        NOW,
      ),
    ).toBe(true);
  });

  it('closes a scheduled event past its start time in every view (regression)', async () => {
    const late = await insertEvent(db, {
      sportId: 'football',
      competitionId: ids.premier,
      homeTeamId: ids.liverpool,
      awayTeamId: ids.chelsea,
      startTime: minutes(-30),
    });
    await insertMarket(db, late.id, '1x2', null, ONE_X_TWO);
    try {
      const detail = EventDetail.parse((await get(`/events/${late.id}`)).json());
      expect(detail.status).toBe('scheduled');
      expect(detail.markets[0]?.selections.map((s) => s.open)).toEqual([false, false, false]);
      // Past its start it leaves the lists (owner, 23 Nov 2026), its page stays closed.
      expect(await listIds('/events?filter=today')).not.toContain(late.id);
      expect(await listIds('/events?filter=highlights')).not.toContain(late.id);
      // Until its start time the same event is open.
      ctx.clock.now = minutes(-31);
      const before = EventDetail.parse((await get(`/events/${late.id}`)).json());
      expect(before.markets[0]?.selections.every((s) => s.open)).toBe(true);
    } finally {
      ctx.clock.now = NOW;
      await db.delete(events).where(eq(events.id, late.id));
    }
  });

  it('follows suspensions and event status changes in the API', async () => {
    const before = EventDetail.parse((await get(`/events/${ev.tomorrow.id}`)).json());
    expect(before.markets[0]?.selections.every((s) => s.open)).toBe(true);

    await db.update(events).set({ status: 'postponed' }).where(eq(events.id, ev.tomorrow.id));
    try {
      const postponed = EventDetail.parse((await get(`/events/${ev.tomorrow.id}`)).json());
      expect(postponed.markets[0]?.selections.some((s) => s.open)).toBe(false);
      expect(postponed.score).toBeNull();
    } finally {
      await db.update(events).set({ status: 'scheduled' }).where(eq(events.id, ev.tomorrow.id));
    }
  });
});

describe('GET /search', () => {
  async function search(q: string, extra = '') {
    const response = await get(`/search?q=${encodeURIComponent(q)}${extra}`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=5');
    return SearchResponse.parse(response.json());
  }

  it('finds matches by team name, case-insensitively, with odds, in start order', async () => {
    const body = await search('ARSEN');
    // Live, then tomorrow (+30h); not closed-betting, finished, cancelled or inactive.
    expect(body.events.map((e) => e.id)).toEqual([ev.live.id, ev.tomorrow.id]);
    expect(body.events[1]?.mainMarket?.selections).toHaveLength(3);
    expect(body.competitions).toEqual([]);
  });

  it('matches the short name and the Amharic name as typed', async () => {
    expect((await search('St George')).events.map((e) => e.id)).toEqual([ev.soon.id]);
    expect((await search('ጊዮርጊስ')).events.map((e) => e.id)).toEqual([ev.soon.id]);
    expect((await search('ፋሲል')).events.map((e) => e.id)).toEqual([ev.soon.id]);
  });

  it('finds competitions by English and Amharic name, with category and event count', async () => {
    const body = await search('premier league');
    expect(body.competitions.map((c) => c.slug)).toEqual([
      'premier-league',
      'ethiopian-premier-league',
    ]);
    expect(body.competitions[0]).toEqual({
      slug: 'premier-league',
      sport: 'football',
      name: { en: 'Premier League', am: 'ፕሪሚየር ሊግ' },
      category: { slug: 'england', name: { en: 'England', am: 'እንግሊዝ' }, countryCode: 'GB' },
      eventCount: 2,
    });
    const amharic = await search('ፕሪምየር');
    expect(amharic.competitions.map((c) => c.slug)).toEqual(['ethiopian-premier-league']);
    expect(body.events).toEqual([]);
  });

  it('matches team and competition aliases (stored normalised)', async () => {
    const [teamAlias] = await db
      .insert(teamAliases)
      .values({
        sportId: 'football',
        aliasNorm: normalizeName('Wydad Casablanca'),
        teamId: ids.wydad,
      })
      .returning({ id: teamAliases.id });
    const [competitionAlias] = await db
      .insert(competitionAliases)
      .values({ sportId: 'football', aliasNorm: normalizeName('EPL'), competitionId: ids.premier })
      .returning({ id: competitionAliases.id });
    try {
      expect((await search('Wydad  CASABLANCA!')).events.map((e) => e.id)).toEqual([ev.caf.id]);
      expect((await search('epl')).competitions.map((c) => c.slug)).toEqual(['premier-league']);
    } finally {
      await db.delete(teamAliases).where(eq(teamAliases.id, teamAlias!.id));
      await db.delete(competitionAliases).where(eq(competitionAliases.id, competitionAlias!.id));
    }
    expect((await search('Casablanca')).events).toEqual([]);
  });

  it('limits to active sports, the 14-day window and an optional sport', async () => {
    expect((await search('celtics')).events.every((e) => e.sport === 'basketball')).toBe(true);
    expect((await search('celtics', '&sport=football')).events).toEqual([]);
    expect((await search('arsenal', '&sport=tennis')).events).toEqual([]);
    expect((await search('NBA')).competitions.map((c) => c.sport)).toEqual(['basketball']);
    expect((await search('NBA', '&sport=football')).competitions).toEqual([]);
    expect((await search('closed cup')).competitions).toEqual([]);
    const late = await insertEvent(db, {
      sportId: 'football',
      competitionId: ids.premier,
      homeTeamId: ids.wydad,
      awayTeamId: ids.ahly,
      startTime: hours(31 * 24),
    });
    try {
      expect((await search('wydad ac')).events.map((e) => e.id)).toEqual([ev.caf.id]);
    } finally {
      await db.delete(events).where(eq(events.id, late.id));
    }
  });

  it('refuses a query shorter than 2 characters or longer than 60', async () => {
    for (const q of ['', 'a', '  a ', 'x'.repeat(61)]) {
      const response = await get(`/search?q=${encodeURIComponent(q)}`);
      expect(response.statusCode, q).toBe(400);
    }
    expect((await get('/search')).statusCode).toBe(400);
  });

  it('treats LIKE wildcards in the query literally', async () => {
    for (const q of ['%%', '__', 'ars_nal', 'Ars%', '%senal', 'a\\r']) {
      const body = await search(q);
      expect(body.events, q).toEqual([]);
      expect(body.competitions, q).toEqual([]);
    }
  });
});
