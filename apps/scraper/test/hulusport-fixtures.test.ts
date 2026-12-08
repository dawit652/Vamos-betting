import { getSource } from '@vamos/db';
import { afterEach, describe, expect, it } from 'vitest';
import { runSource } from '../src/pipeline/run-source';
import { promoteFixtures } from '../src/pipeline/promote-fixtures';
import { runDueSources } from '../src/tasks/scheduler';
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
 * mr-hulu as a match source (owner, 8 Dec 2026; docs/scraper.md R15): the Hulusport reader writes
 * the kickoff and teams of each match it links to one of our events as a fixture observation of
 * source `hulusport` (adapter `hulu`), switched off until a person enables it; the scheduler never
 * fetches it, and it never creates a fixture or opens a review item for a name.
 */

let h: Harness;
afterEach(async () => {
  await h?.close();
}, SETUP_TIMEOUT);

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await h.pool.query<T>(sql, params)).rows;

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

const board = (kickoff: Date): FakeMatch[] => [
  {
    id: 2281709,
    home: 'Arsenal',
    away: 'Chelsea',
    kickoff,
    league: { id: 17, name: 'Premier League', country: 'England' },
    markets: [{ type: '1x2', prices: { 1: 2.1, X: 3.3, 2: 3.4 } }],
  },
  // Teams in the other order, and a match nobody else lists: neither is ours, neither is recorded.
  {
    id: 2281711,
    home: 'Chelsea',
    away: 'Arsenal',
    kickoff,
    league: { id: 17, name: 'Premier League', country: 'England' },
    markets: [{ type: '1x2', prices: { 1: 2.1, X: 3.3, 2: 3.4 } }],
  },
  {
    id: 2281710,
    home: 'Nobody United',
    away: 'Nowhere Town',
    kickoff,
    league: { id: 99, name: 'Somewhere League', country: null },
    markets: [{ type: '1x2', prices: { 1: 2, X: 3.2, 2: 3.6 } }],
  },
];

const enable = () =>
  h.pool.query(`UPDATE scrape_sources SET enabled = true WHERE id = 'hulusport'`);
const hulusportObservations = () =>
  rows<{
    kind: string;
    source_key: string;
    status: string;
    kickoff: Date;
    competition_raw: string;
    home_raw: string;
    competition_id: string;
    home_team_id: string;
    away_team_id: string;
  }>(`SELECT * FROM scrape_observations WHERE source_id = 'hulusport' ORDER BY source_key`);

describe('mr-hulu as a match source (R15)', () => {
  it(
    'records the kickoff and teams of the match linked to our event, only once switched on',
    async () => {
      const eventId = await createdEvent();
      const [event] = await rows<{
        competition_id: string;
        home_team_id: string;
        away_team_id: string;
      }>(`SELECT competition_id, home_team_id, away_team_id FROM events WHERE id = $1`, [eventId]);
      // No source row before the reader's first run; that run makes it, switched off.
      expect(await getSource(h.ctx.db, 'hulusport')).toBeNull();
      const api = fakeHuluApi(board(KICKOFF));
      expect(await fakeHuluReader(h.ctx, api).read()).toMatchObject({ linked: 1 });
      expect(await getSource(h.ctx.db, 'hulusport')).toMatchObject({
        adapter: 'hulu',
        upstream: 'hulusport',
        enabled: false,
      });
      expect(await hulusportObservations()).toEqual([]);
      // Still switched off: nothing is observed.
      await fakeHuluReader(h.ctx, api).read();
      expect(await hulusportObservations()).toEqual([]);

      await enable();
      await fakeHuluReader(h.ctx, api).read();
      const observed = await hulusportObservations();
      expect(observed).toHaveLength(1);
      expect(observed[0]).toMatchObject({
        kind: 'fixture',
        source_key: 'e2281709',
        status: 'scheduled',
        home_raw: 'Arsenal',
        competition_id: event!.competition_id,
        home_team_id: event!.home_team_id,
        away_team_id: event!.away_team_id,
      });
      expect(observed[0]!.kickoff.toISOString()).toBe(KICKOFF.toISOString());
      const runs = await rows<{ status: string; fixtures: number }>(
        `SELECT status, fixtures FROM scrape_runs WHERE source_id = 'hulusport'`,
      );
      expect(runs).toEqual([{ status: 'ok', fixtures: 1 }]);

      // The same read again: nothing new in the history; nothing created, no name item.
      h.advance(10 * MINUTE);
      await fakeHuluReader(h.ctx, api).read();
      const history = await rows(
        `SELECT 1 FROM scrape_observation_history WHERE source_id = 'hulusport'`,
      );
      expect(history).toHaveLength(1);
      const before = await rows(`SELECT id FROM scrape_review_items`);
      expect((await promoteFixtures(h.ctx)).created).toBe(0);
      expect(await rows(`SELECT id FROM events WHERE feed_provider = 'scraped'`)).toHaveLength(1);
      const items = await rows<{ kind: string }>(
        `SELECT kind FROM scrape_review_items WHERE id <> ALL($1::uuid[])`,
        [before.map((r) => (r as { id: string }).id)],
      );
      expect(
        items.filter((i) => i.kind === 'unknown_team' || i.kind === 'unknown_competition'),
      ).toEqual([]);
    },
    TEST_TIMEOUT,
  );

  it(
    'is never fetched: the scheduler leaves it out and a manual run does nothing',
    async () => {
      await createdEvent();
      await fakeHuluReader(h.ctx, fakeHuluApi(board(KICKOFF))).read();
      await enable();
      const source = (await getSource(h.ctx.db, 'hulusport'))!;
      expect(await runSource(h.ctx, source, { trigger: 'manual' })).toMatchObject({
        status: 'locked',
        runId: null,
      });
      h.advance(60 * MINUTE);
      await runDueSources(h.ctx);
      expect(await rows(`SELECT 1 FROM scrape_runs WHERE source_id = 'hulusport'`)).toEqual([]);
      expect(
        await rows(
          `SELECT 1 FROM scrape_review_items WHERE kind = 'source_broken' AND subject_key = 'source|hulusport'`,
        ),
      ).toEqual([]);
    },
    TEST_TIMEOUT,
  );
});
