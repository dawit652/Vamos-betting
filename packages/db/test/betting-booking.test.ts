import { randomBytes, randomUUID } from 'node:crypto';
import { birr, isBookingNumber } from '@vamos/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BOOKING_CODE_TTL_MS,
  bookingCodeStatus,
  createBookingCode,
  decodeBetCursor,
  DomainError,
  encodeBetCursor,
  getUserBet,
  listUserBets,
  loadBookingCode,
  setMarketStatus,
  settleEventBets,
  type CatalogIds,
  type GameSettings,
} from '../src/index';
import {
  createBettingDatabase,
  createEvent,
  finish,
  place,
  reprice,
  type TestDb,
  type TestEvent,
} from './betting-fixtures';
import { createUser, dropTestDatabase, fund } from './helpers';
import { bookingCodes } from '../src/schema/betting';

let handle: TestDb;
let ids: CatalogIds;
let settings: GameSettings;
let a: TestEvent;
let b: TestEvent;

beforeAll(async () => {
  ({ handle, ids, settings } = await createBettingDatabase());
  a = await createEvent(handle.db, ids);
  b = await createEvent(handle.db, ids);
});

afterAll(async () => {
  await dropTestDatabase(handle);
});

async function domainError(promise: Promise<unknown>): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainError) return error;
    throw error;
  }
  throw new Error('expected a DomainError');
}

const create = (
  legs: Array<{ selectionId: string }>,
  options: { now?: Date; userId?: string } = {},
) =>
  createBookingCode(handle.db, {
    legs,
    now: options.now ?? new Date(),
    userId: options.userId ?? null,
    randomBytes: (n) => randomBytes(n),
  });

describe('booking codes', () => {
  it('creates a 6-digit code and loads it with current odds', async () => {
    const userId = await createUser(handle.db);
    const now = new Date();
    const booked = await create([{ selectionId: a.home }, { selectionId: b.over }], {
      now,
      userId,
    });
    expect(isBookingNumber(booked.code)).toBe(true);
    expect(booked.expiresAt).toEqual(new Date(now.getTime() + BOOKING_CODE_TTL_MS));

    await reprice(handle.db, b.over, 2050);
    // Typed with a space or a dash, as said at a counter or shared in a chat.
    const typed = `${booked.code.slice(0, 3)} -${booked.code.slice(3)}`;
    const loaded = await loadBookingCode(handle.db, typed, new Date());
    expect(loaded.code).toBe(booked.code);
    expect(
      loaded.legs.map((leg) => [leg.selectionId, leg.available, leg.currentOddsMilli]),
    ).toEqual([
      [a.home, true, 2000],
      [b.over, true, 2050],
    ]);
    expect(loaded.legs[0]?.selection?.homeTeam.en).toBe('Arsenal');
  });

  it("keeps a visitor's stake with the slip ID, within the stake limits (GS3)", async () => {
    const now = new Date();
    const slipId = await createBookingCode(handle.db, {
      legs: [{ selectionId: a.home }],
      now,
      randomBytes: (n) => randomBytes(n),
      stake: birr(20),
    });
    expect(slipId.stake).toBe(birr(20));
    expect((await loadBookingCode(handle.db, slipId.code, new Date())).stake).toBe(birr(20));
    // A shared slip has none.
    const shared = await create([{ selectionId: a.home }]);
    expect((await loadBookingCode(handle.db, shared.code, new Date())).stake).toBeNull();
    // Below the minimum stake: refused like a bet.
    await expect(
      createBookingCode(handle.db, {
        legs: [{ selectionId: a.home }],
        now,
        randomBytes: (n) => randomBytes(n),
        stake: 1n,
      }),
    ).rejects.toMatchObject({ code: 'slip_invalid' });
  });

  it('shows legs that became unavailable after booking', async () => {
    const own = await createEvent(handle.db, ids);
    const booked = await create([{ selectionId: own.over }]);
    await handle.db.transaction((tx) => setMarketStatus(tx, own.marketIds.ou, 'suspended'));
    const loaded = await loadBookingCode(handle.db, booked.code, new Date());
    expect(loaded.legs[0]).toMatchObject({ available: false, reason: 'suspended' });
  });

  it('404 for unknown or malformed codes, 410 once expired', async () => {
    for (const code of ['ZZZZZZ', 'abc', '', 'O0O0O0', '012345', '1234567']) {
      expect(await domainError(loadBookingCode(handle.db, code, new Date()))).toMatchObject({
        status: 404,
        code: 'booking_code_not_found',
      });
    }
    const now = new Date();
    const booked = await create([{ selectionId: a.draw }], { now });
    const expired = await domainError(
      loadBookingCode(handle.db, booked.code, new Date(now.getTime() + BOOKING_CODE_TTL_MS)),
    );
    expect(expired).toMatchObject({ status: 410, code: 'booking_code_expired' });
  });

  it('Check coupon (GS4): awaiting payment with its stake until it expires; null if unknown', async () => {
    for (const code of ['ZZZZZZ', 'abc', '', '012345']) {
      expect(await bookingCodeStatus(handle.db, code, new Date())).toBeNull();
    }
    const now = new Date();
    const slip = await createBookingCode(handle.db, {
      legs: [{ selectionId: a.away }],
      stake: birr(50),
      now,
      userId: null,
      randomBytes: (n) => randomBytes(n),
    });
    const spoken = `${slip.code.slice(0, 3)} ${slip.code.slice(3)}`;
    expect(await bookingCodeStatus(handle.db, spoken, now)).toEqual({
      code: slip.code,
      state: 'awaiting_payment',
      stake: birr(50),
      createdAt: slip.createdAt,
      expiresAt: slip.expiresAt,
      soldAt: null,
      // Its picks, for Check coupon's per-match results (owner, 2 Dec 2026).
      selectionIds: [a.away],
    });
    const later = new Date(now.getTime() + BOOKING_CODE_TTL_MS);
    expect(await bookingCodeStatus(handle.db, slip.code, later)).toMatchObject({
      state: 'expired',
      soldAt: null,
    });
  });

  it('refuses unavailable selections and malformed slips', async () => {
    const unknown = randomUUID();
    expect(await domainError(create([{ selectionId: unknown }]))).toMatchObject({
      status: 409,
      code: 'selection_unavailable',
      details: { selections: [{ selectionId: unknown, reason: 'not_found' }] },
    });
    for (const [legs, code] of [
      [[], 'no_selections'],
      [[{ selectionId: a.home }, { selectionId: a.home }], 'duplicate_selection'],
      [[{ selectionId: a.home }, { selectionId: a.over }], 'duplicate_event'],
    ] as const) {
      const error = await domainError(create([...legs]));
      expect(error).toMatchObject({ status: 422, code: 'slip_invalid' });
      expect((error.details as { errors: Array<{ code: string }> }).errors[0]?.code).toBe(code);
    }
  });

  it('draws another code on a collision', async () => {
    const fixed = Uint8Array.from([1, 2, 3, 4, 5, 6]);
    const first = await createBookingCode(handle.db, {
      legs: [{ selectionId: b.home }],
      now: new Date(),
      randomBytes: () => fixed,
    });
    let calls = 0;
    const second = await createBookingCode(handle.db, {
      legs: [{ selectionId: b.home }],
      now: new Date(),
      randomBytes: (n) => {
        calls += 1;
        return calls === 1 ? fixed : randomBytes(n);
      },
    });
    expect(calls).toBe(2);
    expect(second.code).not.toBe(first.code);
  });

  it('takes over a code whose slip has expired (the 900,000 numbers are reused)', async () => {
    const fixed = Uint8Array.from([9, 8, 7, 6, 5, 4]);
    const longAgo = new Date(Date.now() - BOOKING_CODE_TTL_MS - 60_000);
    const old = await createBookingCode(handle.db, {
      legs: [{ selectionId: b.home }],
      now: longAgo,
      randomBytes: () => fixed,
    });
    const now = new Date();
    const fresh = await createBookingCode(handle.db, {
      legs: [{ selectionId: a.draw }],
      now,
      randomBytes: () => fixed,
    });
    expect(fresh.code).toBe(old.code);
    const loaded = await loadBookingCode(handle.db, fresh.code, now);
    expect(loaded.legs.map((leg) => leg.selectionId)).toEqual([a.draw]);
  });

  it('still loads an older letter code until it expires', async () => {
    const now = new Date();
    await handle.db.insert(bookingCodes).values({
      code: 'K7MX9P',
      legs: [{ selectionId: a.home }],
      createdAt: now,
      expiresAt: new Date(now.getTime() + 3_600_000),
    });
    const loaded = await loadBookingCode(handle.db, 'k7m x9p', now);
    expect(loaded.code).toBe('K7MX9P');
    expect(loaded.legs.map((leg) => leg.selectionId)).toEqual([a.home]);
  });
});

describe('my bets', () => {
  it('lists open and settled bets newest first with a cursor', async () => {
    const userId = await createUser(handle.db);
    await fund(handle.db, userId, birr(1_000));
    const own = await createEvent(handle.db, ids);
    const base = Date.now();
    const placed: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const { bet } = await place(handle.db, userId, {
        stake: birr(10),
        legs: [{ selectionId: own.home, oddsMilli: 2000 }],
        settings,
        now: new Date(base + i * 1000),
      });
      placed.push(bet.id);
    }
    const lost = await place(handle.db, userId, {
      stake: birr(10),
      legs: [{ selectionId: a.away, oddsMilli: 3500 }],
      settings,
      now: new Date(base + 5000),
    });

    const page1 = await listUserBets(handle.db, { userId, status: 'open', limit: 2 });
    expect(page1.items.map((bet) => bet.id)).toEqual([lost.bet.id, placed[2]]);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await listUserBets(handle.db, {
      userId,
      status: 'open',
      limit: 2,
      cursor: page1.nextCursor!,
    });
    expect(page2.items.map((bet) => bet.id)).toEqual([placed[1], placed[0]]);
    expect(page2.nextCursor).toBeNull();
    expect(page2.items[0]?.legs[0]?.selection).toMatchObject({
      code: '1',
      marketType: '1x2',
      homeTeam: { en: 'Arsenal' },
    });

    expect((await listUserBets(handle.db, { userId, status: 'settled', limit: 10 })).items).toEqual(
      [],
    );
    await finish(handle.db, a.eventId, 2, 0);
    await handle.db.transaction((tx) => settleEventBets(tx, a.eventId, new Date()));
    const settled = await listUserBets(handle.db, { userId, status: 'settled', limit: 10 });
    expect(settled.items.map((bet) => [bet.id, bet.status])).toEqual([[lost.bet.id, 'lost']]);
    expect(
      (await listUserBets(handle.db, { userId, status: 'open', limit: 10 })).items,
    ).toHaveLength(3);
    // The bet history's filters (owner, 30 Nov 2026): All, Pending, Won, Lost, Refund.
    const filtered = async (status: 'all' | 'won' | 'lost' | 'refund') =>
      (await listUserBets(handle.db, { userId, status, limit: 10 })).items.map((bet) => bet.id);
    expect(await filtered('lost')).toEqual([lost.bet.id]);
    expect(await filtered('won')).toEqual([]);
    expect(await filtered('refund')).toEqual([]);
    expect(await filtered('all')).toEqual([lost.bet.id, placed[2], placed[1], placed[0]]);
  });

  it('getUserBet returns only the player’s own bet', async () => {
    const userId = await createUser(handle.db);
    await fund(handle.db, userId, birr(100));
    const { bet } = await place(handle.db, userId, {
      stake: birr(10),
      legs: [{ selectionId: b.draw, oddsMilli: 3200 }],
      settings,
    });
    expect((await getUserBet(handle.db, userId, bet.id))?.id).toBe(bet.id);
    expect(await getUserBet(handle.db, await createUser(handle.db), bet.id)).toBeNull();
    expect(await getUserBet(handle.db, userId, 'not-a-uuid')).toBeNull();
  });

  it('cursors round-trip and junk is 400 invalid_cursor', async () => {
    const cursor = { placedAt: new Date(1_791_500_000_123), id: randomUUID() };
    expect(decodeBetCursor(encodeBetCursor(cursor))).toEqual(cursor);
    for (const junk of ['', 'abc', Buffer.from('1.x').toString('base64url')]) {
      expect(() => decodeBetCursor(junk)).toThrow(DomainError);
    }
    // The last millisecond of year 9999 is the latest cursor time.
    const latest = { placedAt: new Date('9999-12-31T23:59:59.999Z'), id: randomUUID() };
    expect(decodeBetCursor(encodeBetCursor(latest))).toEqual(latest);
    const userId0 = await createUser(handle.db);
    await expect(
      listUserBets(handle.db, {
        userId: userId0,
        status: 'settled',
        limit: 5,
        cursor: encodeBetCursor(latest),
      }),
    ).resolves.toMatchObject({ items: [] });
    // Later times are valid JS dates whose ISO form Postgres cannot read: 400, not 500.
    for (const millis of ['253402300800000', '999999999999999']) {
      const crafted = Buffer.from(`${millis}.${randomUUID()}`).toString('base64url');
      expect(() => decodeBetCursor(crafted)).toThrow(DomainError);
      await expect(
        listUserBets(handle.db, { userId: userId0, status: 'open', limit: 5, cursor: crafted }),
      ).rejects.toMatchObject({ status: 400, code: 'invalid_cursor' });
    }
    const userId = await createUser(handle.db);
    await expect(
      listUserBets(handle.db, { userId, status: 'open', limit: 5, cursor: 'nope' }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_cursor' });
    await expect(listUserBets(handle.db, { userId, status: 'open', limit: 0 })).rejects.toThrow(
      RangeError,
    );
  });
});
