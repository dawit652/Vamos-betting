import { birr } from '@vamos/core';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eventInJackpot, nothingAtStakeOn, type CatalogIds } from '../src/index';
import { jackpotRounds } from '../src/schema/index';
import { createBettingDatabase, createEvent, type TestDb } from './betting-fixtures';
import { createUser, dropTestDatabase, fund } from './helpers';
import { createGames, enter, HOUR, openRound } from './jackpot-fixtures';

/**
 * A jackpot game is at stake only while a round depends on it (owner, 15 Dec 2026): a round still
 * taking entries, or a closed one with an entry still open. Twelve closed rounds nobody entered had
 * asked the owner about their 50 games again every day.
 */

let handle: TestDb;
let ids: CatalogIds;

beforeAll(async () => {
  ({ handle, ids } = await createBettingDatabase());
});

afterAll(async () => {
  await dropTestDatabase(handle);
});

/** A round of three games kicking off within the hour, `entries` entries placed, then `closed`. */
async function round(entries: number, close: boolean): Promise<string[]> {
  const games = await createGames(handle.db, ids, 3, new Date(Date.now() + HOUR));
  const r = await openRound(handle.db, games);
  for (let i = 0; i < entries; i += 1) {
    const userId = await createUser(handle.db);
    await fund(handle.db, userId, birr(100));
    await enter(handle.db, userId, r.id, [['1'], ['X'], ['2']]);
  }
  if (close) {
    await handle.db
      .update(jackpotRounds)
      .set({ status: 'closed', closedAt: new Date() })
      .where(eq(jackpotRounds.id, r.id));
  }
  return games.map((g) => g.eventId);
}

async function stake(eventId: string) {
  return {
    inJackpot: await eventInJackpot(handle.db, eventId),
    nothing: await nothingAtStakeOn(handle.db, eventId),
  };
}

describe('a jackpot game is at stake only while a round depends on it (15 Dec 2026)', () => {
  it('a round still taking entries holds its games, entered or not', async () => {
    const [eventId] = await round(0, false);
    expect(await stake(eventId!)).toEqual({ inJackpot: true, nothing: false });
  });

  it('a closed round with an open entry holds its games', async () => {
    const [eventId] = await round(1, true);
    expect(await stake(eventId!)).toEqual({ inJackpot: true, nothing: false });
  });

  it('a closed round nobody entered holds nothing', async () => {
    const [eventId] = await round(0, true);
    expect(await stake(eventId!)).toEqual({ inJackpot: false, nothing: true });
  });

  it('a match in no round at all holds nothing', async () => {
    const event = await createEvent(handle.db, ids);
    expect(await stake(event.eventId)).toEqual({ inJackpot: false, nothing: true });
  });
});
