import { birr } from '@vamos/core';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  boardLeaguesMissingResults,
  halfTimeMarketsOf,
  leagueMissesResults,
  resultEvent,
  upsertFixture,
  type CatalogIds,
  type GameSettings,
} from '../src/index';
import { events, markets, scrapeBoardResults, selections } from '../src/schema/index';
import { createBettingDatabase, createEvent, place, type TestDb } from './betting-fixtures';
import { createUser, dropTestDatabase, fund } from './helpers';

/**
 * R20 (owner, 14 Dec 2026: "make nahubet adaptable: issues that frequently occur, learn and handle
 * them"): a board league whose board-only matches go without the result the results tasks apply is
 * held back. R21: with no half-time score anywhere, the half-time markets nobody bet on are void.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let handle: TestDb;
let ids: CatalogIds;
let settings: GameSettings;
let premierLeague: string;
/** A second board league (another seeded football competition). */
let laLiga: string;

beforeAll(async () => {
  ({ handle, ids, settings } = await createBettingDatabase());
  premierLeague = ids.competitions.get('football/premier-league')!;
  // Any other seeded football competition plays a second board league.
  laLiga = [...ids.competitions].find(
    ([key, id]) => key.startsWith('football/') && id !== premierLeague,
  )![1];
  expect(premierLeague).toBeDefined();
  expect(laLiga).toBeDefined();
});

afterAll(async () => {
  await dropTestDatabase(handle);
});

/** A board match of `competitionId` that kicked off `ago` ms before `now`, resulted or not. */
async function boardMatch(
  now: Date,
  competitionId: string,
  ago: number,
  options: { feedProvider?: string; applied?: boolean } = {},
): Promise<string> {
  const { eventId } = await createEvent(handle.db, ids);
  const kickoff = new Date(now.getTime() - ago);
  await handle.db
    .update(events)
    .set({ feedProvider: options.feedProvider ?? 'meribets', competitionId, startTime: kickoff })
    .where(eq(events.id, eventId));
  if (options.applied === true) {
    await handle.db.insert(scrapeBoardResults).values({
      eventId,
      fixtureId: 0,
      status: 'mr-r',
      home: 1,
      away: 0,
      htHome: 0,
      htAway: 0,
      firstSeenAt: new Date(kickoff.getTime() + 2 * HOUR),
      lastSeenAt: new Date(kickoff.getTime() + 2 * HOUR),
      appliedAt: new Date(kickoff.getTime() + 2 * HOUR),
    });
  }
  return eventId;
}

describe('board leagues that miss results (R20)', () => {
  it('holds back a league once a tenth of its recent matches went without an applied result', async () => {
    const now = new Date();
    // La Liga (as a board league here): ten matches resulted by the boards, one not: 1 of 11.
    for (let i = 0; i < 10; i += 1) {
      await boardMatch(now, laLiga, (i + 1) * DAY, { applied: true, feedProvider: 'pissbett' });
    }
    await boardMatch(now, laLiga, 4 * HOUR);
    // Not counted: not due yet (kicked off an hour ago), older than the record, or ours.
    await boardMatch(now, laLiga, HOUR);
    await boardMatch(now, laLiga, 15 * DAY);
    await boardMatch(now, laLiga, 5 * HOUR, { feedProvider: 'scraped' });
    // Premier League (a board league here): its only due match has no result.
    await boardMatch(now, premierLeague, 5 * HOUR);

    expect(await boardLeaguesMissingResults(handle.db, { now })).toEqual([
      { competitionId: premierLeague, matches: 1, missed: 1 },
    ]);

    // A second miss in La Liga: 2 of 12, held back too.
    await boardMatch(now, laLiga, 6 * HOUR);
    const held = await boardLeaguesMissingResults(handle.db, { now });
    expect(held).toHaveLength(2);
    expect(held).toContainEqual({ competitionId: laLiga, matches: 12, missed: 2 });
  });

  it('weighs a league by its share of misses', () => {
    expect(leagueMissesResults({ matches: 0, missed: 0 })).toBe(false);
    expect(leagueMissesResults({ matches: 30, missed: 0 })).toBe(false);
    expect(leagueMissesResults({ matches: 1, missed: 1 })).toBe(true);
    expect(leagueMissesResults({ matches: 10, missed: 1 })).toBe(true);
    expect(leagueMissesResults({ matches: 11, missed: 1 })).toBe(false);
    expect(leagueMissesResults({ matches: 20, missed: 2 })).toBe(true);
  });
});

/** A board match with 1X2 and half-time 1X2, kicking off in 3 hours; its markets by type. */
async function halfTimeMatch(): Promise<{
  eventId: string;
  market: Record<'1x2' | 'ht_1x2', string>;
  htHome: string;
}> {
  const competitionId = premierLeague;
  const teams = (name: string) => ids.teams.get(`football/${name}`)!;
  const result = await handle.db.transaction((tx) =>
    upsertFixture(
      tx,
      {
        feedProvider: 'meribets',
        feedRef: `ht:${randomUUID()}`,
        sport: 'football',
        competitionId,
        homeTeamId: teams('Arsenal'),
        awayTeamId: teams('Chelsea'),
        startTime: new Date(Date.now() + 3 * HOUR),
      },
      ['1x2', 'ht_1x2'].map((type) => ({
        type,
        line: null,
        selections: [
          { code: '1', oddsMilli: 2000 },
          { code: 'X', oddsMilli: 3200 },
          { code: '2', oddsMilli: 3500 },
        ],
      })),
    ),
  );
  const rows = await handle.db
    .select({ type: markets.type, marketId: markets.id, code: selections.code, id: selections.id })
    .from(selections)
    .innerJoin(markets, eq(markets.id, selections.marketId))
    .where(eq(markets.eventId, result.eventId));
  const of = (type: string) => rows.find((r) => r.type === type && r.code === '1')!;
  return {
    eventId: result.eventId,
    market: { '1x2': of('1x2').marketId, ht_1x2: of('ht_1x2').marketId },
    htHome: of('ht_1x2').id,
  };
}

describe('no half-time score anywhere (R21)', () => {
  it('finds the half-time markets and whether anybody bet on one', async () => {
    const quiet = await halfTimeMatch();
    const betOn = await halfTimeMatch();
    const userId = await createUser(handle.db);
    await fund(handle.db, userId, birr(100));
    await place(handle.db, userId, {
      stake: birr(10),
      legs: [{ selectionId: betOn.htHome, oddsMilli: 2000 }],
      settings,
    });
    const score = { home: 2, away: 1 };
    expect(
      await handle.db.transaction((tx) => halfTimeMarketsOf(tx, quiet.eventId, score)),
    ).toEqual([{ marketId: quiet.market.ht_1x2, bets: false }]);
    expect(
      await handle.db.transaction((tx) => halfTimeMarketsOf(tx, betOn.eventId, score)),
    ).toEqual([{ marketId: betOn.market.ht_1x2, bets: true }]);

    // Without the half-time score resultEvent refuses, unless the half-time markets are voided.
    await expect(
      handle.db.transaction((tx) => resultEvent(tx, quiet.eventId, { status: 'finished', score })),
    ).rejects.toThrow(RangeError);
    const outcome = await handle.db.transaction((tx) =>
      resultEvent(
        tx,
        quiet.eventId,
        { status: 'finished', score },
        { voidMarketIds: new Set([quiet.market.ht_1x2]) },
      ),
    );
    expect(outcome).toMatchObject({ outcome: 'resulted', marketsSettled: 1, marketsVoided: 1 });
    const statuses = await handle.db
      .select({ id: markets.id, status: markets.status })
      .from(markets)
      .where(eq(markets.eventId, quiet.eventId));
    expect(new Map(statuses.map((m) => [m.id, m.status]))).toEqual(
      new Map([
        [quiet.market['1x2'], 'settled'],
        [quiet.market.ht_1x2, 'void'],
      ]),
    );
    // Once resulted nothing is left to settle.
    expect(
      await handle.db.transaction((tx) => halfTimeMarketsOf(tx, quiet.eventId, score)),
    ).toEqual([]);
  });
});
