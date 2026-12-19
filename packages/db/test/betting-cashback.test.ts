import { randomBytes, randomUUID } from 'node:crypto';
import { birr, businessDateOf, serializeRetailTicketLimits } from '@vamos/core';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  getOwnerReport,
  postTransaction,
  settleEventBets,
  settlePlacedBet,
  type CatalogIds,
  type GameSettings,
} from '../src/index';
import { assignStaffShop, createShop, openShift } from '../src/cashier/index';
import { runReconciliationChecks } from '../src/compliance/index';
import { getBalance } from '../src/ledger/index';
import {
  expireRetailTickets,
  findTicketByNumber,
  payRetailTicket,
  publicTicketStatus,
  sellRetailTicket,
} from '../src/retail/index';
import {
  adminUsers,
  agents,
  betCashbacks,
  bets,
  ledgerTransactions,
  outboxEvents,
  selections,
} from '../src/schema/index';
import { createBettingDatabase, createEvent, finish, place, type TestDb } from './betting-fixtures';
import { cash, createUser, dropTestDatabase, fund, uniqueKey } from './helpers';

/** Cashback on lost multis (owner, 18 Dec 2026; core cashbackFor; betting/cashback.ts). */

let handle: TestDb;
let ids: CatalogIds;
let settings: GameSettings;

beforeAll(async () => {
  ({ handle, ids, settings } = await createBettingDatabase());
});

afterAll(async () => {
  await dropTestDatabase(handle);
});

const PROMOTIONS = { kind: 'house_promotions' } as const;
const RETAIL_PAYABLE = { kind: 'house_retail_payable' } as const;

async function player(amount = birr(1_000)): Promise<string> {
  const userId = await createUser(handle.db);
  await fund(handle.db, userId, amount);
  return userId;
}

/** One event per leg, each leg backing the home team at its price. */
async function legsAt(odds: number[]) {
  const events = [];
  for (const home of odds) events.push(await createEvent(handle.db, ids, { odds: { home } }));
  return {
    events,
    legs: events.map((event, i) => ({ selectionId: event.home, oddsMilli: odds[i]! })),
  };
}

type Leg = Awaited<ReturnType<typeof createEvent>>;
/** The home team wins (the leg won) or loses (the leg lost). */
const win = (event: Leg) => finish(handle.db, event.eventId, 1, 0);
const lose = (event: Leg) => finish(handle.db, event.eventId, 0, 1);
const settle = (eventId: string) =>
  handle.db.transaction((tx) => settleEventBets(tx, eventId, new Date()));
const settleBet = (betId: string, now = new Date()) =>
  handle.db.transaction((tx) => settlePlacedBet(tx, betId, now));

async function cashbackRow(betId: string) {
  const [row] = await handle.db.select().from(betCashbacks).where(eq(betCashbacks.betId, betId));
  return row ?? null;
}

/** The bet's cashback ledger transactions (keys with the bet id as ID, sorted). */
async function cashbackPostings(betId: string): Promise<string[]> {
  const rows = await handle.db
    .select({ key: ledgerTransactions.idempotencyKey })
    .from(ledgerTransactions)
    .where(
      and(
        eq(ledgerTransactions.type, 'cashback'),
        eq(ledgerTransactions.refType, 'bet'),
        eq(ledgerTransactions.refId, betId),
      ),
    )
    .orderBy(ledgerTransactions.idempotencyKey);
  return rows.map((row) => row.key.replace(betId, 'ID')).sort();
}

/** The retail payable check of the reconciliation (what shop tickets owe = retail payable). */
async function retailPayableReconciles(): Promise<boolean> {
  const result = await runReconciliationChecks(handle.db, {
    businessDate: businessDateOf(new Date()),
    balanceAfterGraceMs: 0,
  });
  const check = result.checks.find((c) => c.check === 'retail_payable');
  if (check === undefined) throw new Error('no retail_payable check');
  return check.ok && result.mismatches.every((m) => m.check !== 'retail_payable');
}

async function cashbackEvents(betId: string) {
  const rows = await handle.db
    .select({ payload: outboxEvents.payload })
    .from(outboxEvents)
    .where(and(eq(outboxEvents.aggregateId, betId), eq(outboxEvents.type, 'bet.cashback')))
    .orderBy(outboxEvents.id);
  return rows.map((row) => row.payload as Record<string, unknown>);
}

describe('online cashback', () => {
  it("the owner's example: 5 matches, one lost at 2.40, win odds 35 → the stake back", async () => {
    const userId = await player();
    const { events, legs } = await legsAt([2500, 2000, 3500, 2000, 2400]);
    const placed = await place(handle.db, userId, { stake: birr(20), legs, settings });
    const cashBefore = await getBalance(handle.db, cash(userId));
    const promotionsBefore = await getBalance(handle.db, PROMOTIONS);
    for (const event of events.slice(0, 4)) await win(event);
    await lose(events[4]!);
    for (const event of events) await settle(event.eventId);

    const [bet] = await handle.db.select().from(bets).where(eq(bets.id, placed.bet.id));
    expect(bet).toMatchObject({ status: 'lost', settledNetPayout: 0n });
    expect(await cashbackRow(placed.bet.id)).toMatchObject({
      amount: birr(20),
      multiplier: 1,
      winOddsMilli: 35_000n,
      lostLegs: 1,
      countedLegs: 5,
      revision: 1,
      status: 'credited',
    });
    expect(await getBalance(handle.db, cash(userId))).toBe(cashBefore + birr(20));
    expect(await getBalance(handle.db, PROMOTIONS)).toBe(promotionsBefore - birr(20));
    expect(await cashbackPostings(placed.bet.id)).toEqual(['cashback:ID:1']);
    expect(await cashbackEvents(placed.bet.id)).toEqual([
      expect.objectContaining({ userId, amount: '2000', previous: '0', revision: 1 }),
    ]);

    // Settling again changes nothing: one cashback per bet.
    expect(await settleBet(placed.bet.id)).toMatchObject({ outcome: 'unchanged' });
    expect(await getBalance(handle.db, cash(userId))).toBe(cashBefore + birr(20));
    expect(await cashbackPostings(placed.bet.id)).toEqual(['cashback:ID:1']);
    expect(await cashbackEvents(placed.bet.id)).toHaveLength(1);
  });

  it('a multi lost at its first match waits for its other legs, then gets its cashback', async () => {
    const userId = await player();
    const { events, legs } = await legsAt([2000, 2000, 2000, 3000, 6000]);
    const placed = await place(handle.db, userId, { stake: birr(50), legs, settings });
    await lose(events[0]!);
    expect(await settleBet(placed.bet.id)).toMatchObject({ outcome: 'settled', status: 'lost' });
    expect(await cashbackRow(placed.bet.id)).toBeNull();
    const cashBefore = await getBalance(handle.db, cash(userId));
    for (const event of events.slice(1, 4)) await win(event);
    expect(await settleBet(placed.bet.id)).toMatchObject({ outcome: 'unchanged' });
    expect(await cashbackRow(placed.bet.id)).toBeNull();

    await win(events[4]!);
    // Win odds 2 × 2 × 3 × 6 = 72: from 42 to 79, twice the stake.
    expect(await settleBet(placed.bet.id)).toMatchObject({ outcome: 'cashback', status: 'lost' });
    expect(await cashbackRow(placed.bet.id)).toMatchObject({
      amount: birr(100),
      multiplier: 2,
      winOddsMilli: 72_000n,
    });
    expect(await getBalance(handle.db, cash(userId))).toBe(cashBefore + birr(100));
  });

  it('a lost multi of 4 matches, one with 2 lost of 5, or with win odds under 18 gets none', async () => {
    const userId = await player();
    const four = await legsAt([3000, 3000, 3000, 3000]);
    const twoLost = await legsAt([3000, 3000, 3000, 3000, 3000]);
    const low = await legsAt([2000, 2000, 2000, 2000, 6000]);
    const bets4 = await place(handle.db, userId, { stake: birr(20), legs: four.legs, settings });
    const bets2 = await place(handle.db, userId, { stake: birr(20), legs: twoLost.legs, settings });
    const betsLow = await place(handle.db, userId, { stake: birr(20), legs: low.legs, settings });
    for (const event of four.events.slice(1)) await win(event);
    await lose(four.events[0]!);
    for (const event of twoLost.events.slice(2)) await win(event);
    await lose(twoLost.events[0]!);
    await lose(twoLost.events[1]!);
    // Win odds 2 × 2 × 2 × 2 = 16.
    for (const event of low.events.slice(0, 4)) await win(event);
    await lose(low.events[4]!);
    for (const placed of [bets4, bets2, betsLow]) {
      expect(await settleBet(placed.bet.id)).toMatchObject({ status: 'lost' });
      expect(await cashbackRow(placed.bet.id)).toBeNull();
      expect(await cashbackPostings(placed.bet.id)).toEqual([]);
    }
  });
});

describe('corrections', () => {
  it('a corrected leg that moves the cashback reverses the old one and pays the new one', async () => {
    const userId = await player();
    const { events, legs } = await legsAt([2000, 2000, 2000, 3000, 6000]);
    const placed = await place(handle.db, userId, { stake: birr(10), legs, settings });
    for (const event of events.slice(0, 4)) await win(event);
    await lose(events[4]!);
    // Win odds 2 × 2 × 2 × 3 = 24: once the stake.
    await settleBet(placed.bet.id);
    expect(await cashbackRow(placed.bet.id)).toMatchObject({ amount: birr(10), revision: 1 });
    const cashBefore = await getBalance(handle.db, cash(userId));

    // Corrected: the 6.00 leg won, the first one lost. Win odds 72: twice the stake.
    await win(events[4]!);
    await lose(events[0]!);
    expect(await settleBet(placed.bet.id)).toMatchObject({
      outcome: 'cashback',
      status: 'lost',
      version: 0,
    });
    expect(await cashbackRow(placed.bet.id)).toMatchObject({
      amount: birr(20),
      multiplier: 2,
      revision: 2,
      status: 'credited',
    });
    expect(await cashbackPostings(placed.bet.id)).toEqual([
      'cashback-reverse:ID:1',
      'cashback:ID:1',
      'cashback:ID:2',
    ]);
    expect(await getBalance(handle.db, cash(userId))).toBe(cashBefore + birr(10));
    expect((await cashbackEvents(placed.bet.id)).at(-1)).toMatchObject({
      amount: '2000',
      previous: '1000',
      revision: 2,
    });
  });

  it('won → lost pays the cashback with the correction; lost → won takes it back', async () => {
    const userId = await player();
    const { events, legs } = await legsAt([2000, 2000, 2000, 3000, 6000]);
    const placed = await place(handle.db, userId, { stake: birr(10), legs, settings });
    for (const event of events) await win(event);
    expect(await settleBet(placed.bet.id)).toMatchObject({ outcome: 'settled', status: 'won' });
    await lose(events[0]!);
    expect(await settleBet(placed.bet.id)).toMatchObject({ outcome: 'resettled', status: 'lost' });
    expect(await cashbackRow(placed.bet.id)).toMatchObject({ amount: birr(20), revision: 1 });

    await win(events[0]!);
    expect(await settleBet(placed.bet.id)).toMatchObject({ outcome: 'resettled', status: 'won' });
    expect(await cashbackRow(placed.bet.id)).toMatchObject({
      amount: birr(20),
      revision: 1,
      status: 'reversed',
    });
    expect(await cashbackPostings(placed.bet.id)).toEqual([
      'cashback-reverse:ID:1',
      'cashback:ID:1',
    ]);

    // Lost again: a new cashback, never the old one re-used.
    await lose(events[0]!);
    expect(await settleBet(placed.bet.id)).toMatchObject({ outcome: 'resettled', status: 'lost' });
    expect(await cashbackRow(placed.bet.id)).toMatchObject({
      amount: birr(20),
      revision: 2,
      status: 'credited',
    });
  });

  it('a correction that reopens a leg takes the cashback back with the settlement', async () => {
    const userId = await player();
    const { events, legs } = await legsAt([2000, 2000, 2000, 3000, 6000]);
    const placed = await place(handle.db, userId, { stake: birr(10), legs, settings });
    for (const event of events.slice(0, 4)) await win(event);
    await lose(events[4]!);
    await settleBet(placed.bet.id);
    const cashBefore = await getBalance(handle.db, cash(userId));
    // The lost leg's result is withdrawn: open again.
    await handle.db
      .update(selections)
      .set({ result: null })
      .where(eq(selections.marketId, events[4]!.marketIds['1x2']));
    expect(await settleBet(placed.bet.id)).toMatchObject({ outcome: 'reopened', status: 'open' });
    expect(await cashbackRow(placed.bet.id)).toMatchObject({ status: 'reversed' });
    expect(await getBalance(handle.db, cash(userId))).toBe(cashBefore - birr(10));
  });

  it('a correction the player cannot cover any more is blocked with the cashback held', async () => {
    const userId = await player(birr(10));
    const { events, legs } = await legsAt([2000, 2000, 2000, 3000, 6000]);
    const placed = await place(handle.db, userId, { stake: birr(10), legs, settings });
    for (const event of events.slice(0, 4)) await win(event);
    await lose(events[4]!);
    await settleBet(placed.bet.id);
    expect(await getBalance(handle.db, cash(userId))).toBe(birr(10));
    // The player spends the cashback.
    await handle.db.transaction((tx) =>
      postTransaction(tx, {
        type: 'withdrawal',
        idempotencyKey: uniqueKey('withdraw'),
        entries: [
          { account: cash(userId), amount: -birr(10) },
          { account: { kind: 'house_demo_funding' }, amount: birr(10) },
        ],
      }),
    );
    // Corrected: a second leg lost (2 lost of 5: no cashback).
    await lose(events[0]!);
    expect(await settleBet(placed.bet.id)).toMatchObject({
      outcome: 'correction_blocked',
      status: 'lost',
    });
    expect(await cashbackRow(placed.bet.id)).toMatchObject({
      amount: birr(10),
      revision: 1,
      status: 'credited',
    });
    expect(await cashbackPostings(placed.bet.id)).toEqual(['cashback:ID:1']);
    const [blocked] = await handle.db
      .select({ payload: outboxEvents.payload })
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.aggregateId, placed.bet.id),
          eq(outboxEvents.type, 'bet.correction_blocked'),
        ),
      );
    expect(blocked?.payload).toMatchObject({
      current: 'lost',
      corrected: 'lost',
      shortfall: '1000',
      cashback: { held: { amount: '1000', status: 'credited' }, due: null },
    });

    // Once the player holds the money again, the sweep's retry takes it back.
    await fund(handle.db, userId, birr(10));
    expect(await settleBet(placed.bet.id)).toMatchObject({ outcome: 'cashback', status: 'lost' });
    expect(await cashbackRow(placed.bet.id)).toMatchObject({ status: 'reversed' });
    const [row] = await handle.db.select().from(bets).where(eq(bets.id, placed.bet.id));
    expect(row?.settlementRetryAt).toBeNull();
  });
});

describe('shop tickets', () => {
  async function staff(role: 'admin' | 'cashier'): Promise<string> {
    const [row] = await handle.db
      .insert(adminUsers)
      .values({
        email: `${role}-${randomUUID()}@example.com`,
        passwordHash: 'not-a-real-hash',
        displayName: `Test ${role}`,
        role,
      })
      .returning({ id: adminUsers.id });
    return row!.id;
  }

  /** A cashier with an open shift at an HQ shop (expiry days as given). */
  async function counter(expiryDays?: number) {
    const admin = await staff('admin');
    const [house] = await handle.db.select().from(agents).where(eq(agents.isHouse, true));
    if (expiryDays !== undefined) {
      await handle.db
        .update(agents)
        .set({ ticketLimits: serializeRetailTicketLimits({ expiryDays }) })
        .where(eq(agents.id, house!.id));
    }
    const shop = await handle.db.transaction((tx) =>
      createShop(tx, {
        agentId: house!.id,
        code: `cb-${randomUUID().slice(0, 6)}`,
        name: 'Cashback Counter',
        address: '',
        receiptWidthMm: 80,
        approvalThreshold: birr(10_000),
        adminId: admin,
        now: new Date(),
      }),
    );
    const cashier = await staff('cashier');
    await handle.db.transaction((tx) =>
      assignStaffShop(tx, { staffId: cashier, shopId: shop.id, adminId: admin, now: new Date() }),
    );
    const shift = await handle.db.transaction((tx) =>
      openShift(tx, {
        staffId: cashier,
        shopId: shop.id,
        openingFloat: birr(500),
        now: new Date(),
      }),
    );
    return { shop, cashier, shift };
  }

  it('a lost ticket owes its cashback, paid once at the counter like a winner', async () => {
    const desk = await counter();
    const { events, legs } = await legsAt([2500, 2000, 3500, 2000, 2400]);
    const sold = await handle.db.transaction((tx) =>
      sellRetailTicket(tx, {
        staffId: desk.cashier,
        shiftId: desk.shift.id,
        legs,
        stake: birr(20),
        policy: 'none',
        idempotencyKey: `ticket-${randomUUID()}`,
        settings,
        now: new Date(),
        randomBytes: (n) => randomBytes(n),
      }),
    );
    const payableBefore = await getBalance(handle.db, RETAIL_PAYABLE);
    for (const event of events.slice(0, 4)) await win(event);
    await lose(events[4]!);
    for (const event of events) await settle(event.eventId);

    expect(await cashbackRow(sold.bet.id)).toMatchObject({ amount: birr(20), status: 'owed' });
    expect(await getBalance(handle.db, RETAIL_PAYABLE)).toBe(payableBefore + birr(20));
    // No push to anyone: the holder is paid at the counter.
    expect((await cashbackEvents(sold.bet.id))[0]).not.toHaveProperty('userId');
    expect(await findTicketByNumber(handle.db, sold.bet.shortId)).toMatchObject({
      betStatus: 'lost',
      state: 'payable',
      amount: birr(20),
      cashback: birr(20),
    });
    expect(await publicTicketStatus(handle.db, sold.bet.shortId)).toMatchObject({
      state: 'payable',
      amount: birr(20),
      cashback: birr(20),
    });
    expect(await retailPayableReconciles()).toBe(true);

    const key = `payout-${randomUUID()}`;
    const pay = () =>
      handle.db.transaction((tx) =>
        payRetailTicket(tx, {
          number: sold.bet.shortId,
          staffId: desk.cashier,
          shiftId: desk.shift.id,
          idempotencyKey: key,
          payoutCode: sold.payoutCode,
          now: new Date(),
        }),
      );
    expect(await pay()).toMatchObject({ outcome: 'paid', amount: birr(20), replayed: false });
    expect(await pay()).toMatchObject({ outcome: 'paid', amount: birr(20), replayed: true });
    expect(await getBalance(handle.db, RETAIL_PAYABLE)).toBe(payableBefore);
    expect(await cashbackRow(sold.bet.id)).toMatchObject({
      status: 'paid',
      paidBy: desk.cashier,
    });
    expect(await findTicketByNumber(handle.db, sold.bet.shortId)).toMatchObject({
      state: 'paid',
      amount: birr(20),
      cashback: birr(20),
    });

    // Paid at the counter: a later correction never takes it back.
    await lose(events[0]!);
    expect(await settleBet(sold.bet.id)).toMatchObject({ outcome: 'correction_blocked' });
    expect(await cashbackRow(sold.bet.id)).toMatchObject({ status: 'paid' });
    expect(await retailPayableReconciles()).toBe(true);
  });

  it('an owed cashback not collected within the expiry days goes to revenue', async () => {
    const desk = await counter(1);
    const { events, legs } = await legsAt([2500, 2000, 3500, 2000, 2400]);
    const sold = await handle.db.transaction((tx) =>
      sellRetailTicket(tx, {
        staffId: desk.cashier,
        shiftId: desk.shift.id,
        legs,
        stake: birr(20),
        policy: 'none',
        idempotencyKey: `ticket-${randomUUID()}`,
        settings,
        now: new Date(),
        randomBytes: (n) => randomBytes(n),
      }),
    );
    for (const event of events.slice(0, 4)) await win(event);
    await lose(events[4]!);
    for (const event of events) await settle(event.eventId);
    const payable = await getBalance(handle.db, RETAIL_PAYABLE);
    const later = new Date(Date.now() + 3 * 86_400_000);
    expect(await handle.db.transaction((tx) => expireRetailTickets(tx, { now: later }))).toBe(1);
    expect(await getBalance(handle.db, RETAIL_PAYABLE)).toBe(payable - birr(20));
    expect(await cashbackRow(sold.bet.id)).toMatchObject({ status: 'expired' });
    expect(await findTicketByNumber(handle.db, sold.bet.shortId)).toMatchObject({
      state: 'expired',
      cashback: birr(20),
    });
    expect(await retailPayableReconciles()).toBe(true);
    // Settling it again changes nothing (the expired cashback matches what is due).
    expect(await settleBet(sold.bet.id)).toMatchObject({ outcome: 'unchanged' });
  });

  it('a ticket that expired as a winner gets no cashback when a correction makes it lost', async () => {
    const desk = await counter(1);
    const { events, legs } = await legsAt([2500, 2000, 3500, 2000, 2400]);
    const sold = await handle.db.transaction((tx) =>
      sellRetailTicket(tx, {
        staffId: desk.cashier,
        shiftId: desk.shift.id,
        legs,
        stake: birr(20),
        policy: 'none',
        idempotencyKey: `ticket-${randomUUID()}`,
        settings,
        now: new Date(),
        randomBytes: (n) => randomBytes(n),
      }),
    );
    for (const event of events) await win(event);
    for (const event of events) await settle(event.eventId);
    const later = new Date(Date.now() + 3 * 86_400_000);
    expect(await handle.db.transaction((tx) => expireRetailTickets(tx, { now: later }))).toBe(1);
    // Another ticket's unpaid win in retail payable, so the correction's reversal goes through.
    const other = await createEvent(handle.db, ids);
    await handle.db.transaction((tx) =>
      sellRetailTicket(tx, {
        staffId: desk.cashier,
        shiftId: desk.shift.id,
        legs: [{ selectionId: other.home, oddsMilli: 2000 }],
        stake: birr(2_000),
        policy: 'none',
        idempotencyKey: `ticket-${randomUUID()}`,
        settings,
        now: new Date(),
        randomBytes: (n) => randomBytes(n),
      }),
    );
    await win(other);
    await settle(other.eventId);
    await lose(events[4]!);
    expect(await settleBet(sold.bet.id)).toMatchObject({ outcome: 'resettled', status: 'lost' });
    expect(await cashbackRow(sold.bet.id)).toBeNull();
    expect(await cashbackPostings(sold.bet.id)).toEqual([]);
  });
});

describe('owner reports', () => {
  it('report the cashback from the ledger, and every check passes', async () => {
    const report = () => {
      const now = new Date();
      return getOwnerReport(handle.db, { period: 'day', date: businessDateOf(now), now });
    };
    const before = (await report()).figures.cashback;
    const userId = await player();
    const { events, legs } = await legsAt([2500, 2000, 3500, 2000, 2400]);
    await place(handle.db, userId, { stake: birr(30), legs, settings });
    for (const event of events.slice(0, 4)) await win(event);
    await lose(events[4]!);
    for (const event of events) await settle(event.eventId);
    const after = await report();
    expect(after.figures.cashback.total - before.total).toBe(birr(30));
    expect(after.figures.cashback.online - before.online).toBe(birr(30));
    expect(after.checks.every((check) => check.ok)).toBe(true);
    // A category of its own, never 'other' (test funding is 'other').
    expect(after.totals.some((t) => t.category === 'other' && t.type === 'cashback')).toBe(false);
    expect(after.totals.some((t) => t.category === 'cashback')).toBe(true);
  });
});
