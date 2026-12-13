import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  boardOddsSummary,
  getBoardPricing,
  getBoardEvents,
  getPissbettEvents,
  latestBoardOdds,
  setBoardPricing,
  setBoardEvents,
  setPissbettEvents,
  upsertBoardOdds,
  type BoardOddsInput,
} from '../src/scrape/index';
import { auditLog } from '../src/schema/index';
import { dropTestDatabase } from './helpers';
import {
  createScrapeDatabase,
  createScrapedEvent,
  SYSTEM,
  type ScrapeTestContext,
} from './scrape-fixtures';

/**
 * pissbett1 (mr-p) and meribets (mr-r), two boards side by side (docs/plans/mr-p-board.md,
 * docs/plans/mr-r-board.md): a match on both boards is not a conflict, each board has its own summary
 * and its own back office switch.
 */

let ctx: ScrapeTestContext;

beforeAll(async () => {
  ctx = await createScrapeDatabase();
});

afterAll(async () => {
  await dropTestDatabase(ctx.handle);
});

const NOW = new Date('2026-11-21T10:00:00Z');
const KICK = new Date('2026-11-22T16:30:00Z');
const MAX_AGE = 30 * 60_000;
const oneX2 = (home: number) => [
  {
    type: '1x2',
    line: null,
    prices: [
      { code: '1', priceMilli: home },
      { code: 'X', priceMilli: 3600 },
      { code: '2', priceMilli: 4200 },
    ],
  },
];

const row = (
  board: 'pissbett' | 'meribets',
  key: string,
  eventId: string,
  home: number,
): BoardOddsInput => ({
  sourceKey: `${board}:${key}`,
  board,
  competitionRaw: 'England. Premier League',
  homeRaw: 'Arsenal',
  awayRaw: 'Chelsea',
  kickoff: KICK,
  homeTeamId: null,
  awayTeamId: null,
  eventId,
  markets: oneX2(home),
  pricesAt: NOW,
  observedAt: NOW,
});

describe('boards: pissbett1 and meribets', () => {
  it('a match on both boards: each board reads its own row, no conflict', async () => {
    const { eventId } = await createScrapedEvent(ctx, { startTime: KICK });
    await ctx.handle.db.transaction((tx) =>
      upsertBoardOdds(tx, [
        row('pissbett', '1', eventId, 1850),
        row('meribets', 'cm-1', eventId, 1900),
      ]),
    );
    const read = (board: 'pissbett' | 'meribets') =>
      latestBoardOdds(ctx.handle.db, { eventId, now: NOW, maxAgeMs: MAX_AGE, board });
    expect((await read('pissbett'))?.sourceKey).toBe('pissbett:1');
    expect((await read('meribets'))?.sourceKey).toBe('meribets:cm-1');
    expect((await read('meribets'))?.markets[0]?.prices[0]?.priceMilli).toBe(1900);

    // Two rows of ONE board on the event is still a conflict.
    await ctx.handle.db.transaction((tx) =>
      upsertBoardOdds(tx, [row('meribets', 'cm-2', eventId, 1950)]),
    );
    expect(await read('meribets')).toBeNull();
    expect((await read('pissbett'))?.sourceKey).toBe('pissbett:1');
  });

  it('summarises each board on its own', async () => {
    const meribets = await boardOddsSummary(ctx.handle.db, {
      now: NOW,
      maxAgeMs: MAX_AGE,
      limit: 10,
      board: 'meribets',
    });
    const pissbett = await boardOddsSummary(ctx.handle.db, {
      now: NOW,
      maxAgeMs: MAX_AGE,
      limit: 10,
      board: 'pissbett',
    });
    expect(meribets).toMatchObject({ upcoming: 2, linked: 2, fresh: 2 });
    expect(pissbett).toMatchObject({ upcoming: 1, linked: 1, fresh: 1 });
  });

  it('the mr-r switch is off by default, its own setting, and audited', async () => {
    expect((await getBoardPricing(ctx.handle.db, 'meribets')).enabled).toBe(false);
    const on = await ctx.handle.db.transaction((tx) =>
      setBoardPricing(tx, 'meribets', true, SYSTEM),
    );
    expect(on.enabled).toBe(true);
    // mr-p's switch is not touched.
    expect((await getBoardPricing(ctx.handle.db, 'pissbett')).enabled).toBe(false);
    const audits = await ctx.handle.db
      .select({ metadata: auditLog.metadata })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'scrape.meribets_pricing.updated'),
          eq(auditLog.targetId, 'meribets_pricing'),
        ),
      );
    expect(audits).toHaveLength(1);
    expect(audits[0]!.metadata).toMatchObject({
      before: { enabled: false },
      after: { enabled: true },
    });
    // Setting the same value again writes nothing.
    await ctx.handle.db.transaction((tx) => setBoardPricing(tx, 'meribets', true, SYSTEM));
    const again = await ctx.handle.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(eq(auditLog.action, 'scrape.meribets_pricing.updated'));
    expect(again).toHaveLength(1);
  });

  it('mr-p-only matches: off by default, a switch apart from the mr-r one, audited', async () => {
    expect((await getPissbettEvents(ctx.handle.db)).enabled).toBe(false);
    const on = await ctx.handle.db.transaction((tx) =>
      setPissbettEvents(tx, { enabled: true, horizonDays: 14 }, SYSTEM),
    );
    expect(on).toMatchObject({ enabled: true, horizonDays: 14 });
    // mr-r's switch is not touched, and its own changes leave mr-p's alone.
    expect((await getBoardEvents(ctx.handle.db, 'meribets_events')).enabled).toBe(false);
    await ctx.handle.db.transaction((tx) =>
      setBoardEvents(tx, { enabled: true }, SYSTEM, 'meribets_events'),
    );
    expect(await getPissbettEvents(ctx.handle.db)).toMatchObject({
      enabled: true,
      horizonDays: 14,
    });
    const audits = await ctx.handle.db
      .select({ metadata: auditLog.metadata })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'scrape.pissbett_events.updated'),
          eq(auditLog.targetId, 'pissbett_events'),
        ),
      );
    expect(audits).toHaveLength(1);
    expect(audits[0]!.metadata).toMatchObject({
      before: { enabled: false, horizonDays: 30 },
      after: { enabled: true, horizonDays: 14 },
    });
    await expect(
      ctx.handle.db.transaction((tx) => setPissbettEvents(tx, { horizonDays: 31 }, SYSTEM)),
    ).rejects.toThrow(RangeError);
  });
});
