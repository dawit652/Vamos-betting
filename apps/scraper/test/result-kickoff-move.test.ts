import { randomUUID } from 'node:crypto';
import { eventInJackpot, nobodyBetOn, type DbExecutor } from '@vamos/db';
import { betLegs, bets, jackpotGames, jackpotRounds, users } from '@vamos/db/schema';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { promoteFixtures } from '../src/pipeline/promote-fixtures';
import { applyConfirmedResult } from '../src/pipeline/promote-results';
import {
  ARSENAL_CHELSEA_JSON,
  ARSENAL_CHELSEA_OF,
  createHarness,
  jsonDoc,
  ofDoc,
  SETUP_TIMEOUT,
  TEST_TIMEOUT,
  URL_A,
  URL_B,
  type Harness,
} from './helpers';

/**
 * R1b (G5, 4 Dec 2026): a result accepted on another kickoff because nothing was at stake is
 * re-checked under the event's lock. A bet (online or shop ticket) or a jackpot game that came in
 * meanwhile holds it.
 */

let h: Harness;
afterEach(async () => {
  await h?.close();
}, SETUP_TIMEOUT);

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await h.pool.query<T>(sql, params)).rows;

async function createdEvent(): Promise<{ eventId: string; feedRef: string }> {
  h = await createHarness();
  h.serve(URL_A, ofDoc([ARSENAL_CHELSEA_OF]));
  h.serve(URL_B, jsonDoc([ARSENAL_CHELSEA_JSON]));
  await h.run('src-a');
  await h.run('src-b');
  expect((await promoteFixtures(h.ctx)).created).toBe(1);
  const [event] = await rows<{ id: string; feed_ref: string }>(
    `SELECT id, feed_ref FROM events WHERE feed_provider = 'scraped'`,
  );
  return { eventId: event!.id, feedRef: event!.feed_ref };
}

const oneXTwo = (eventId: string) =>
  rows<{ id: string; market_id: string; code: string }>(
    `SELECT s.id, s.market_id, s.code FROM selections s JOIN markets m ON m.id = s.market_id
      WHERE m.event_id = $1 AND m.key = '1x2'`,
    [eventId],
  );

const apply = (eventId: string, feedRef: string) =>
  applyConfirmedResult(h.ctx, {
    eventId,
    feedRef,
    score: { home: 2, away: 1, htHome: 1, htAway: 0 },
    upstreams: ['api-sports'],
    sources: ['src-b'],
    observations: [],
    via: 'auto',
    nothingAtStake: true,
  });

const resultedAt = async (eventId: string) =>
  (
    await rows<{ resulted_at: Date | null }>(`SELECT resulted_at FROM events WHERE id = $1`, [
      eventId,
    ])
  )[0]!.resulted_at;

async function openBet(eventId: string, db: DbExecutor = h.ctx.db): Promise<void> {
  const [selection] = await oneXTwo(eventId);
  const [user] = await db
    .insert(users)
    .values({
      phone: '+251911000078',
      passwordHash: 'x',
      dateOfBirth: '1990-01-01',
      status: 'active',
      termsAcceptedAt: h.now(),
    })
    .returning({ id: users.id });
  const [bet] = await db
    .insert(bets)
    .values({
      userId: user!.id,
      shortId: 'R1B0001',
      betType: 'single',
      stake: 100_000n,
      totalOddsMilli: 2000n,
      potentialGrossPayout: 200_000n,
      potentialBonus: 0n,
      potentialTax: 0n,
      potentialNetPayout: 200_000n,
      status: 'open',
      oddsChangePolicy: 'none',
      idempotencyKey: randomUUID(),
      terms: { betRules: {}, multiBonus: {}, tax: {} },
      placedAt: h.now(),
    })
    .returning({ id: bets.id });
  await db.insert(betLegs).values({
    betId: bet!.id,
    position: 0,
    eventId,
    marketId: selection!.market_id,
    selectionId: selection!.id,
    oddsMilli: 2000,
    requestedOddsMilli: 2000,
    isLive: false,
    state: 'open',
  });
}

async function jackpotGame(eventId: string): Promise<void> {
  const selections = await oneXTwo(eventId);
  const code = (c: string) => selections.find((s) => s.code === c)!.id;
  const [round] = await h.ctx.db
    .insert(jackpotRounds)
    .values({
      templateCode: 'daily9',
      status: 'scheduled',
      gameCount: 1,
      costPerCombination: 1_000n,
      maxCombinations: 8,
      pool: 100_000n,
      terms: { template: {}, tax: {} } as never,
      closesAt: new Date(h.now().getTime() + 3_600_000),
      createdAt: h.now(),
    })
    .returning({ id: jackpotRounds.id });
  await h.ctx.db.insert(jackpotGames).values({
    roundId: round!.id,
    position: 0,
    eventId,
    marketId: selections[0]!.market_id,
    homeSelectionId: code('1'),
    drawSelectionId: code('X'),
    awaySelectionId: code('2'),
  });
}

describe('R1b: nothing at stake is re-checked under the lock (G5)', () => {
  it(
    'applies with nothing at stake',
    async () => {
      const { eventId, feedRef } = await createdEvent();
      expect(await eventInJackpot(h.ctx.db, eventId)).toBe(false);
      expect(await nobodyBetOn(h.ctx.db, eventId)).toBe(true);
      expect((await apply(eventId, feedRef)).applied).toBe(true);
      expect(await resultedAt(eventId)).not.toBeNull();
    },
    TEST_TIMEOUT,
  );

  it(
    'an open bet that came in meanwhile holds the result',
    async () => {
      const { eventId, feedRef } = await createdEvent();
      await openBet(eventId);
      expect(await nobodyBetOn(h.ctx.db, eventId)).toBe(false);
      expect((await apply(eventId, feedRef)).applied).toBe(false);
      expect(await resultedAt(eventId)).toBeNull();
    },
    TEST_TIMEOUT,
  );

  it(
    'a jackpot game holds the result',
    async () => {
      const { eventId, feedRef } = await createdEvent();
      await jackpotGame(eventId);
      expect(await nobodyBetOn(h.ctx.db, eventId)).toBe(false);
      expect(await eventInJackpot(h.ctx.db, eventId)).toBe(true);
      expect((await apply(eventId, feedRef)).applied).toBe(false);
      expect(await resultedAt(eventId)).toBeNull();
    },
    TEST_TIMEOUT,
  );

  it(
    'a bet being placed while the result is applied holds it (the selections are locked first)',
    async () => {
      const { eventId, feedRef } = await createdEvent();
      let locked!: () => void;
      let release!: () => void;
      const isLocked = new Promise<void>((resolve) => (locked = resolve));
      const released = new Promise<void>((resolve) => (release = resolve));
      // Bet placement holds its selections FOR SHARE until it commits.
      const placing = h.ctx.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT s.id FROM selections s JOIN markets m ON m.id = s.market_id
                WHERE m.event_id = ${eventId} FOR SHARE OF s`,
        );
        await openBet(eventId, tx);
        locked();
        await released;
      });
      await isLocked;
      const applying = apply(eventId, feedRef);
      // Wait until the apply is blocked on a row lock, then let the bet commit.
      for (let i = 0; i < 100; i++) {
        const [row] = await rows<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (row!.n > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      release();
      await placing;
      expect((await applying).applied).toBe(false);
      expect(await resultedAt(eventId)).toBeNull();
    },
    TEST_TIMEOUT,
  );
});
