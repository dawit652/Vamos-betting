import { randomBytes, randomUUID } from 'node:crypto';
import {
  getBalance,
  loadGameSettings,
  placeBet,
  postTransaction,
  resultEvent,
  setEventBettingOpen,
  settleEventBets,
  upsertFixture,
} from '@vamos/db';
import { users } from '@vamos/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { voidPostponedEvents } from '../src/pipeline/postponed-voids';
import { runPromotion } from '../src/tasks/promote';
import {
  ARSENAL_CHELSEA_JSON,
  ARSENAL_CHELSEA_OF,
  createHarness,
  finishedOf,
  HOUR,
  jsonDoc,
  KICKOFF,
  MINUTE,
  ofDoc,
  SETUP_TIMEOUT,
  TEST_TIMEOUT,
  URL_A,
  URL_B,
  type Harness,
  type HarnessOptions,
  type JsonEvent,
} from './helpers';

/**
 * Rule R26 (owner, 18 Dec 2026: a postponed match is removed from the placed bets after 5 hours;
 * docs/scraper.md R26) through the real pipeline on a real Postgres: openfootball `src-a` and the
 * generic-json `src-b` as an API-Football source (upstream api-sports) that maps PST to postponed.
 * The time is the harness clock.
 */

let h: Harness;
afterEach(async () => {
  await h?.close();
}, SETUP_TIMEOUT);

const STAFF = { adminId: '6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d' };
const STAKE = 5_000n;
const FUNDS = 100_000n;
/** src-b lists a match that ended days ago, so its freshness is known and its reports count. */
const OLD_JSON: JsonEvent = {
  id: 3,
  kick: '2026-10-25T15:00:00Z',
  h: 'Liverpool',
  a: 'Everton',
  st: 'FT',
  hs: '1',
  as: '0',
  hth: '0',
  hta: '0',
};
const POSTPONED: JsonEvent = { ...ARSENAL_CHELSEA_JSON, st: 'PST' };

const rows = async <T = Record<string, unknown>>(query: string, params: unknown[] = []) =>
  (await h.pool.query<T>(query, params)).rows;

/** Both sources list Arsenal v Chelsea at KICKOFF; one promotion pass creates the event. */
async function start(options: HarnessOptions = { upstreamB: 'api-sports' }): Promise<string> {
  h = await createHarness(options);
  h.serve(URL_B, jsonDoc([OLD_JSON, ARSENAL_CHELSEA_JSON]));
  await h.run('src-b');
  h.serve(URL_A, ofDoc([ARSENAL_CHELSEA_OF]));
  await h.run('src-a');
  await runPromotion(h.ctx);
  const [event] = await rows<{ id: string }>(
    `SELECT id FROM events WHERE feed_provider = 'scraped' AND home_team_id = $1`,
    [h.team('Arsenal')],
  );
  return event!.id;
}

/** src-b reports the match postponed at the harness time. */
async function reportPostponed(): Promise<void> {
  h.serve(URL_B, jsonDoc([OLD_JSON, POSTPONED]));
  await h.run('src-b');
}

const eventRow = async (id: string) =>
  (
    await rows<{ status: string; resulted_at: Date | null; start_time: Date }>(
      `SELECT status, resulted_at, start_time FROM events WHERE id = $1`,
      [id],
    )
  )[0]!;

const marketStatuses = async (eventId: string) =>
  (
    await rows<{ status: string }>(
      `SELECT DISTINCT status FROM markets WHERE event_id = $1 ORDER BY status`,
      [eventId],
    )
  ).map((r) => r.status);

const voidAudits = (eventId: string) =>
  rows<{ metadata: Record<string, unknown> }>(
    `SELECT metadata FROM audit_log WHERE action = 'scrape.result.postponed_voided' AND target_id = $1`,
    [eventId],
  );

/** The home selection of the event's 1x2 market. */
async function homeSelection(eventId: string): Promise<{ selectionId: string; oddsMilli: number }> {
  const [row] = await rows<{ id: string; odds_milli: number }>(
    `SELECT s.id, s.odds_milli FROM selections s JOIN markets m ON m.id = s.market_id
      WHERE m.event_id = $1 AND m.key = '1x2' AND s.code = '1'`,
    [eventId],
  );
  return { selectionId: row!.id, oddsMilli: row!.odds_milli };
}

/** Another match (Tottenham v Newcastle, 2 hours after KICKOFF) on the test feed, home at 2.00. */
async function otherEvent(): Promise<string> {
  const { eventId } = await h.ctx.db.transaction((tx) =>
    upsertFixture(
      tx,
      {
        feedProvider: 'test-feed',
        feedRef: `r26:${randomUUID()}`,
        sport: 'football',
        competitionId: h.premier,
        homeTeamId: h.team('Tottenham'),
        awayTeamId: h.team('Newcastle'),
        startTime: new Date(KICKOFF.getTime() + 2 * HOUR),
      },
      [
        {
          type: '1x2',
          line: null,
          selections: [
            { code: '1', oddsMilli: 2000 },
            { code: 'X', oddsMilli: 3200 },
            { code: '2', oddsMilli: 3500 },
          ],
        },
      ],
    ),
  );
  return eventId;
}

/** A player with play money (a demo_topup posting), as the worker's tests fund one. */
async function fundedPlayer(): Promise<string> {
  const [user] = await h.ctx.db
    .insert(users)
    .values({
      phone: '+251911002626',
      passwordHash: 'x',
      dateOfBirth: '1990-01-01',
      status: 'active',
      termsAcceptedAt: h.now(),
    })
    .returning({ id: users.id });
  const userId = user!.id;
  await h.ctx.db.transaction((tx) =>
    postTransaction(tx, {
      type: 'demo_topup',
      idempotencyKey: `r26-topup:${userId}`,
      entries: [
        { account: { kind: 'house_demo_funding' }, amount: -FUNDS },
        { account: { kind: 'player_cash', userId }, amount: FUNDS },
      ],
    }),
  );
  return userId;
}

const settle = (eventId: string) =>
  h.ctx.db.transaction((tx) => settleEventBets(tx, eventId, h.now()));

const betRow = async (betId: string) =>
  (
    await rows<{
      status: string;
      settled_gross_payout: bigint | null;
      settled_tax: bigint | null;
      settled_net_payout: bigint | null;
    }>(
      `SELECT status, settled_gross_payout, settled_tax, settled_net_payout FROM bets WHERE id = $1`,
      [betId],
    )
  )[0]!;

const legStates = async (betId: string) =>
  (
    await rows<{ event_id: string; state: string }>(
      `SELECT event_id, state FROM bet_legs WHERE bet_id = $1 ORDER BY position`,
      [betId],
    )
  ).map((r) => ({ eventId: r.event_id, state: r.state }));

describe('R26: a postponed match is voided 5 hours after its kickoff', () => {
  it(
    'an open multi: nothing before 5 hours; at 5 hours the match is void and the multi settles on its other leg',
    async () => {
      const eventId = await start();
      await h.ctx.db.transaction((tx) => setEventBettingOpen(tx, eventId, true, STAFF));
      const other = await otherEvent();
      const userId = await fundedPlayer();
      const legs = [await homeSelection(eventId), await homeSelection(other)];
      expect(legs[1]!.oddsMilli).toBe(2000);
      const { bet } = await h.ctx.db.transaction(async (tx) =>
        placeBet(tx, {
          userId,
          legs,
          stake: STAKE,
          policy: 'none',
          idempotencyKey: `r26-bet-${randomUUID()}`,
          now: h.now(),
          settings: await loadGameSettings(tx),
          randomBytes: (n) => randomBytes(n),
        }),
      );
      const betId = bet.id;
      expect(await getBalance(h.ctx.db, { kind: 'player_cash', userId })).toBe(FUNDS - STAKE);

      // Three hours after kickoff API-Football says postponed: betting closes, a person is asked,
      // nothing is voided.
      h.at(new Date(KICKOFF.getTime() + 3 * HOUR));
      await reportPostponed();
      await runPromotion(h.ctx);
      expect(await eventRow(eventId)).toMatchObject({ status: 'scheduled', resulted_at: null });
      const asked = await rows<{ kind: string }>(
        `SELECT kind FROM scrape_review_items
          WHERE status = 'open' AND kind = 'cancellation_proposed' AND payload->>'eventId' = $1`,
        [eventId],
      );
      expect(asked.length).toBeGreaterThan(0);

      // The other match ends 2-0: its leg is won, the multi waits for the postponed leg.
      h.at(new Date(KICKOFF.getTime() + 4 * HOUR));
      await h.ctx.db.transaction((tx) =>
        resultEvent(tx, other, { status: 'finished', score: { home: 2, away: 0 } }),
      );
      await settle(other);
      expect((await betRow(betId)).status).toBe('open');
      expect(await legStates(betId)).toEqual([
        { eventId, state: 'open' },
        { eventId: other, state: 'won' },
      ]);

      // One minute before 5 hours: still nothing.
      h.at(new Date(KICKOFF.getTime() + 5 * HOUR - MINUTE));
      await reportPostponed();
      expect(await voidPostponedEvents(h.ctx)).toEqual({
        checked: 0,
        voided: 0,
        deferred: 0,
        failed: 0,
      });
      await runPromotion(h.ctx);
      expect(await eventRow(eventId)).toMatchObject({ status: 'scheduled', resulted_at: null });
      expect(await voidAudits(eventId)).toEqual([]);

      // 5 hours after kickoff, still postponed: the promotion pass voids the match.
      h.at(new Date(KICKOFF.getTime() + 5 * HOUR));
      await reportPostponed();
      await runPromotion(h.ctx);
      const voided = await eventRow(eventId);
      expect(voided.status).toBe('postponed');
      expect(voided.resulted_at).not.toBeNull();
      expect(new Date(voided.start_time).toISOString()).toBe(KICKOFF.toISOString());
      expect(await marketStatuses(eventId)).toEqual(['void']);
      const audits = await voidAudits(eventId);
      expect(audits).toHaveLength(1);
      expect(audits[0]!.metadata).toMatchObject({
        rule: 'R26',
        start: KICKOFF.toISOString(),
        openBets: 1,
        openStake: String(STAKE),
      });
      expect(audits[0]!.metadata.reports).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceId: 'src-b',
            upstream: 'api-sports',
            status: 'postponed',
          }),
        ]),
      );
      // The worker settles on event.resulted; every question about the match is answered.
      expect(
        await h.count(
          `SELECT count(*) AS n FROM outbox_events WHERE type = 'event.resulted' AND aggregate_id = $1`,
          [eventId],
        ),
      ).toBe(1);
      expect(
        await h.count(
          `SELECT count(*) AS n FROM scrape_review_items WHERE status = 'open' AND payload->>'eventId' = $1`,
          [eventId],
        ),
      ).toBe(0);

      // Settlement: the postponed leg counts as 1.00, the multi is won at the other leg's 2.00.
      await settle(eventId);
      expect(await legStates(betId)).toEqual([
        { eventId, state: 'void' },
        { eventId: other, state: 'won' },
      ]);
      const settled = await betRow(betId);
      expect(settled).toMatchObject({
        status: 'won',
        settled_gross_payout: STAKE * 2n,
        settled_tax: 0n,
        settled_net_payout: STAKE * 2n,
      });
      expect(await getBalance(h.ctx.db, { kind: 'player_cash', userId })).toBe(
        FUNDS - STAKE + STAKE * 2n,
      );

      // A second pass: the match is resulted, nothing more happens.
      h.advance(10 * MINUTE);
      await reportPostponed();
      expect(await voidPostponedEvents(h.ctx)).toEqual({
        checked: 0,
        voided: 0,
        deferred: 0,
        failed: 0,
      });
      await runPromotion(h.ctx);
      expect(await voidAudits(eventId)).toHaveLength(1);
      expect((await eventRow(eventId)).status).toBe('postponed');
    },
    TEST_TIMEOUT,
  );

  it(
    'with no bet it is voided too, and the match listed again on another day is a new event',
    async () => {
      const eventId = await start();
      h.at(new Date(KICKOFF.getTime() + 2 * HOUR));
      await reportPostponed();
      await runPromotion(h.ctx);
      h.at(new Date(KICKOFF.getTime() + 5 * HOUR));
      await reportPostponed();
      expect(await voidPostponedEvents(h.ctx)).toEqual({
        checked: 1,
        voided: 1,
        deferred: 0,
        failed: 0,
      });
      expect((await eventRow(eventId)).status).toBe('postponed');
      expect((await voidAudits(eventId))[0]!.metadata).toMatchObject({
        rule: 'R26',
        openBets: 0,
        openStake: '0',
      });

      // Both sources list the match again three days later: a new event, the voided one stays.
      h.advance(HOUR);
      h.serve(
        URL_B,
        jsonDoc([OLD_JSON, { ...ARSENAL_CHELSEA_JSON, kick: '2026-11-05T15:00:00Z' }]),
      );
      await h.run('src-b');
      h.serve(URL_A, ofDoc([{ ...ARSENAL_CHELSEA_OF, date: '2026-11-05' }]));
      await h.run('src-a');
      await runPromotion(h.ctx);
      const events = await rows<{ id: string; status: string; start_time: Date }>(
        `SELECT id, status, start_time FROM events
          WHERE feed_provider = 'scraped' AND home_team_id = $1 ORDER BY start_time`,
        [h.team('Arsenal')],
      );
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({ id: eventId, status: 'postponed' });
      expect(new Date(events[0]!.start_time).toISOString()).toBe(KICKOFF.toISOString());
      expect(events[1]!.id).not.toBe(eventId);
      expect(events[1]!.status).toBe('scheduled');
      expect(new Date(events[1]!.start_time).toISOString()).toBe('2026-11-05T15:00:00.000Z');
    },
    TEST_TIMEOUT,
  );

  it(
    'a source reporting the match played stops it: nothing is voided',
    async () => {
      const eventId = await start();
      h.at(new Date(KICKOFF.getTime() + 2 * HOUR));
      await reportPostponed();
      await runPromotion(h.ctx);
      h.at(new Date(KICKOFF.getTime() + 5 * HOUR));
      await reportPostponed();
      h.serve(URL_A, ofDoc([finishedOf([2, 1], [1, 0])]));
      await h.run('src-a');
      expect(await voidPostponedEvents(h.ctx)).toEqual({
        checked: 1,
        voided: 0,
        deferred: 0,
        failed: 0,
      });
      expect(await eventRow(eventId)).toMatchObject({ status: 'scheduled', resulted_at: null });
      expect(await voidAudits(eventId)).toEqual([]);
    },
    TEST_TIMEOUT,
  );

  it(
    'a source that is not API-Football or a board saying postponed is not enough',
    async () => {
      const eventId = await start({ upstreamB: 'example-api' });
      h.at(new Date(KICKOFF.getTime() + 2 * HOUR));
      await reportPostponed();
      await runPromotion(h.ctx);
      h.at(new Date(KICKOFF.getTime() + 5 * HOUR));
      await reportPostponed();
      expect(await voidPostponedEvents(h.ctx)).toEqual({
        checked: 1,
        voided: 0,
        deferred: 0,
        failed: 0,
      });
      await runPromotion(h.ctx);
      expect(await eventRow(eventId)).toMatchObject({ status: 'scheduled', resulted_at: null });
      expect(await voidAudits(eventId)).toEqual([]);
    },
    TEST_TIMEOUT,
  );
});
