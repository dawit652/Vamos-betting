import {
  finishRun,
  listSourceKickoffFacts,
  setEventBettingOpen,
  setSourceEnabled,
  startRun,
  upsertObservation,
} from '@vamos/db';
import {
  MIN_MATCH_DURATION_MS,
  SOURCE_STALE_AFTER_MS,
  type FixtureObservation,
  type ResolvedObservation,
} from '@vamos/scraper';
import { afterEach, describe, expect, it } from 'vitest';
import { closeBettingOnEarlierKickoff } from '../src/pipeline/kickoff-safety';
import { promoteFixtures, withoutBoardOnlyFixtures } from '../src/pipeline/promote-fixtures';
import { runSource } from '../src/pipeline/run-source';
import { ensureMrxFixtureSource, MRX_FIXTURE_SOURCE } from '../src/tasks/hulusport-fixtures';
import {
  ARSENAL_CHELSEA_JSON,
  ARSENAL_CHELSEA_OF,
  createHarness,
  jsonDoc,
  KICKOFF,
  MINUTE,
  ofDoc,
  SETUP_TIMEOUT,
  TEST_TIMEOUT,
  URL_A,
  URL_B,
  type Harness,
} from './helpers';
import { fakeHuluApi, fakeHuluReader, type FakeMatch } from './hulu-api';

/**
 * Hulusport's list as a second match feed for comparison (owner, 8 Dec 2026; docs/scraper.md 6.1b):
 * the mr-x source, written by the board's reader after each fresh list read, only for matches that
 * are our events, and compared with the other sources wherever kickoffs are compared.
 */

const STAFF = { adminId: '6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d' };
const DAY = 24 * 60 * MINUTE;

let h: Harness;
afterEach(async () => {
  await h?.close();
  // The pure tests below make no harness: never close one twice.
  h = undefined as unknown as Harness;
}, SETUP_TIMEOUT);

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await h.pool.query<T>(sql, params)).rows;

const ARSENAL: FakeMatch = {
  id: 2281709,
  home: 'Arsenal',
  away: 'Chelsea',
  kickoff: KICKOFF,
  league: { id: 17, name: 'Premier League', country: 'England' },
  markets: [{ type: '1x2', prices: { 1: 2, X: 3.4, 2: 3.6 } }],
};

/** A match nobody else lists: its teams do not resolve, so it is never written. */
const UNKNOWN: FakeMatch = {
  id: 2281710,
  home: 'Nobody United',
  away: 'Nowhere Town',
  kickoff: KICKOFF,
  league: { id: 99, name: 'Somewhere League', country: null },
  markets: [{ type: '1x2', prices: { 1: 2, X: 3.2, 2: 3.6 } }],
};

async function createdEvent(): Promise<string> {
  h = await createHarness();
  h.serve(URL_A, ofDoc([ARSENAL_CHELSEA_OF]));
  h.serve(URL_B, jsonDoc([ARSENAL_CHELSEA_JSON]));
  await h.run('src-a');
  await h.run('src-b');
  expect((await promoteFixtures(h.ctx)).created).toBe(1);
  const [event] = await rows<{ id: string }>(
    `SELECT id FROM events WHERE feed_provider = 'scraped'`,
  );
  return event!.id;
}

async function switchOn(): Promise<void> {
  await ensureMrxFixtureSource(h.ctx);
  await h.ctx.db.transaction((tx) => setSourceEnabled(tx, MRX_FIXTURE_SOURCE.id, true, STAFF));
}

const reader = (matches: FakeMatch[]) => {
  const api = fakeHuluApi(matches);
  return { api, ...fakeHuluReader(h.ctx, api, { prices: false, fixtures: true }) };
};

const mrxRuns = () =>
  rows<{ status: string; records_seen: number; records_accepted: number; error: string | null }>(
    `SELECT status, records_seen, records_accepted, error FROM scrape_runs
      WHERE source_id = 'mr-x' ORDER BY started_at, id`,
  );

const mrxFacts = async () =>
  (
    await listSourceKickoffFacts(h.ctx.db, {
      now: h.now(),
      minMatchDurationMs: MIN_MATCH_DURATION_MS,
      staleAfterMs: SOURCE_STALE_AFTER_MS,
    })
  ).find((f) => f.sourceId === MRX_FIXTURE_SOURCE.id);

describe('Hulusport as a second match feed (the mr-x source)', () => {
  it(
    'is made switched off, once, and is never run by the scheduler',
    async () => {
      await createdEvent();
      const made = await ensureMrxFixtureSource(h.ctx);
      expect(made).toMatchObject({
        id: 'mr-x',
        name: 'mr-x',
        adapter: 'board',
        upstream: 'mr-x',
        enabled: false,
      });
      await h.ctx.db.transaction((tx) => setSourceEnabled(tx, 'mr-x', true, STAFF));
      // Asked again: the person's switch stays as it is, and the creation is audited once.
      expect((await ensureMrxFixtureSource(h.ctx)).enabled).toBe(true);
      expect(
        await h.count(
          `SELECT count(*) AS n FROM audit_log
            WHERE action = 'scrape.source.upserted' AND target_id = 'mr-x'`,
        ),
      ).toBe(1);
      const skipped = await runSource(h.ctx, await h.source('mr-x'), { trigger: 'manual' });
      expect(skipped).toMatchObject({ status: 'skipped', runId: null });
      expect(await mrxRuns()).toEqual([]);
    },
    TEST_TIMEOUT,
  );

  it(
    "writes each fresh list read: only our events' matches, with the event's competition",
    async () => {
      const eventId = await createdEvent();
      await switchOn();
      const { api, read } = reader([ARSENAL, UNKNOWN]);

      const summary = await read();
      // List only: no match document, no board price, no board event while prices are off.
      expect(api.seen).toEqual(['/player/sport/config/', '/player/sport/events/prematch/']);
      expect(summary.fixtures).toBe(1);
      expect(await h.count(`SELECT count(*) AS n FROM scrape_board_odds`)).toBe(0);
      const [event] = await rows<Record<string, string>>(
        `SELECT competition_id, home_team_id, away_team_id FROM events WHERE id = $1`,
        [eventId],
      );
      const observations = await rows<Record<string, unknown>>(
        `SELECT source_key, kind, status, kickoff, competition_id, home_team_id, away_team_id
           FROM scrape_observations WHERE source_id = 'mr-x'`,
      );
      expect(observations).toEqual([
        {
          source_key: 'e2281709',
          kind: 'fixture',
          status: 'scheduled',
          kickoff: KICKOFF,
          competition_id: event!.competition_id,
          home_team_id: event!.home_team_id,
          away_team_id: event!.away_team_id,
        },
      ]);
      expect(await mrxRuns()).toEqual([
        { status: 'ok', records_seen: 2, records_accepted: 1, error: null },
      ]);

      // The list is read every 5 minutes: nothing is written in between.
      h.advance(2 * MINUTE);
      expect((await read()).fixtures).toBeNull();
      h.advance(3 * MINUTE);
      expect((await read()).fixtures).toBe(1);
      expect(await mrxRuns()).toHaveLength(2);
      // No unknown-name item for the names it could not link.
      expect(
        await h.count(
          `SELECT count(*) AS n FROM scrape_review_items
            WHERE kind IN ('unknown_team', 'unknown_competition') AND payload->>'sourceId' = 'mr-x'`,
        ),
      ).toBe(0);
    },
    TEST_TIMEOUT,
  );

  it(
    'a failed list read is a failed run, so the board confirms nothing until a read succeeds',
    async () => {
      await createdEvent();
      await switchOn();
      const { api, read } = reader([ARSENAL]);
      api.failWith('/player/sport/events/prematch/', 500);
      await expect(read()).rejects.toThrow();
      expect(await mrxRuns()).toMatchObject([
        { status: 'failed', error: 'mr-x answered HTTP 500' },
      ]);

      api.failWith('/player/sport/events/prematch/', null);
      h.advance(5 * MINUTE);
      expect((await read()).fixtures).toBe(1);
      expect((await mrxFacts())?.healthy).toBe(true);

      // A list young enough is still used for the prices, but the failed read is a failed run.
      api.failWith('/player/sport/events/prematch/', 500);
      h.advance(5 * MINUTE);
      expect((await read()).fixtures).toBeNull();
      expect((await mrxRuns()).map((r) => r.status)).toEqual(['failed', 'ok', 'failed']);
      expect((await mrxFacts())?.healthy).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    'an earlier kickoff on the board closes betting at once (K1)',
    async () => {
      const eventId = await createdEvent();
      await h.ctx.db.transaction((tx) => setEventBettingOpen(tx, eventId, true, STAFF));
      await switchOn();
      await reader([{ ...ARSENAL, kickoff: new Date(KICKOFF.getTime() - 60 * MINUTE) }]).read();

      expect((await closeBettingOnEarlierKickoff(h.ctx)).closed).toBe(1);
      const [event] = await rows<{ betting_open: boolean }>(
        `SELECT betting_open FROM events WHERE id = $1`,
        [eventId],
      );
      expect(event!.betting_open).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    'counts as a fresh kickoff source once it has seen a match end, like an events list',
    async () => {
      await createdEvent();
      await switchOn();
      const { api, read } = reader([ARSENAL]);
      await read();
      expect(await mrxFacts()).toMatchObject({ healthy: true, known: false, fresh: false });

      // The match is played and leaves the list; a read two days after its end: the source moved on.
      h.at(new Date(KICKOFF.getTime() + MIN_MATCH_DURATION_MS + SOURCE_STALE_AFTER_MS + MINUTE));
      api.setMatches([]);
      expect((await read()).fixtures).toBe(0);
      expect(await mrxFacts()).toMatchObject({
        healthy: true,
        known: true,
        stale: false,
        fresh: true,
      });
    },
    TEST_TIMEOUT,
  );

  it(
    'never creates a match by itself',
    async () => {
      h = await createHarness();
      await switchOn();
      // A board row for a match we do not have (say, one retired since): promotion ignores it.
      const run = await startRun(h.ctx.db, { sourceId: 'mr-x', startedAt: h.now() });
      await h.ctx.db.transaction((tx) =>
        upsertObservation(tx, {
          sourceId: 'mr-x',
          kind: 'fixture',
          sourceKey: 'e2281709',
          sport: 'football',
          competitionRaw: 'England - Premier League',
          homeRaw: 'Arsenal',
          awayRaw: 'Chelsea',
          kickoff: KICKOFF,
          status: 'scheduled',
          observedAt: h.now(),
          runId: run.id,
          competitionId: h.premier,
          homeTeamId: h.team('Arsenal'),
          awayTeamId: h.team('Chelsea'),
        }),
      );
      await finishRun(h.ctx.db, run.id, { status: 'ok', finishedAt: h.now() });
      const summary = await promoteFixtures(h.ctx);
      expect(summary).toMatchObject({ created: 0, held: 0 });
      expect(await h.count(`SELECT count(*) AS n FROM events`)).toBe(0);
      expect(await h.count(`SELECT count(*) AS n FROM scrape_review_items`)).toBe(0);
    },
    TEST_TIMEOUT,
  );
});

describe('withoutBoardOnlyFixtures', () => {
  const obs = (sourceId: string, kickoff: Date, home = 'h', away = 'a') =>
    ({
      upstream: sourceId,
      names: { competitionId: 'c', competitionSlug: 'c', homeTeamId: home, awayTeamId: away },
      obs: { kind: 'fixture', sourceId, kickoff },
      firstSeenAt: kickoff,
      changedAt: kickoff,
      lastSeenAt: kickoff,
    }) as unknown as ResolvedObservation<FixtureObservation>;
  const event = { competitionId: 'c', homeTeamId: 'h', awayTeamId: 'a', startTime: KICKOFF };

  it('keeps a board row only where one of our events is (F3: pairing and window)', () => {
    const ordinary = obs('src-a', KICKOFF);
    const ours = obs('mr-x', new Date(KICKOFF.getTime() + 3_600_000));
    const otherPairing = obs('mr-x', KICKOFF, 'a', 'h');
    const tooFar = obs('mr-x', new Date(KICKOFF.getTime() + 46 * DAY));
    const lone = obs('src-a', KICKOFF, 'x', 'y');
    expect(
      withoutBoardOnlyFixtures(
        [ordinary, ours, otherPairing, tooFar, lone],
        [event],
        new Set(['mr-x']),
      ),
    ).toEqual([ordinary, ours, lone]);
    expect(withoutBoardOnlyFixtures([ours, tooFar], [event], new Set())).toEqual([ours, tooFar]);
  });
});
