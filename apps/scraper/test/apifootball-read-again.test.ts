import { setSourceEnabled, upsertSource } from '@vamos/db';
import { apiFootballUrl } from '@vamos/scraper';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promoteFixtures } from '../src/pipeline/promote-fixtures';
import {
  ARSENAL_CHELSEA_JSON,
  ARSENAL_CHELSEA_OF,
  createHarness,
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
} from './helpers';

/**
 * Owner, 15 Dec 2026: the days missed while API-Football's subscription had lapsed were never read
 * again (the by-date source reads yesterday to two days ahead), so 50 matches of our leagues stayed
 * without a result. A by-date run now adds the past days that still have a match of ours without a
 * result, each at most once an hour, until the match has one.
 */

const SECRET = 'SCRAPER_SECRET_API_FOOTBALL';
const KEY = 'apifootball-key-for-tests-only';
const actor = { system: 'test' };
const DAY = 24 * HOUR;
const CONFIG = {
  allowedHosts: ['v3.football.api-sports.io'],
  secret: SECRET,
  sport: 'football',
  daysBack: 1,
  daysAhead: 1,
};

let h: Harness;
let eventId: string;
const kickoffDay = KICKOFF.toISOString().slice(0, 10);

const EMPTY_DAY = (day: string) =>
  JSON.stringify({
    get: 'fixtures',
    parameters: { date: day, timezone: 'UTC' },
    errors: [],
    results: 0,
    paging: { current: 1, total: 1 },
    response: [],
  });

/** Serves an empty answer for the run's own days and the match's day. */
function serveDays(): void {
  const today = Math.floor(h.now().getTime() / DAY) * DAY;
  const days = [-1, 0, 1].map((offset) =>
    new Date(today + offset * DAY).toISOString().slice(0, 10),
  );
  for (const day of [...days, kickoffDay]) h.serve(apiFootballUrl(day), EMPTY_DAY(day));
}

/** The API-Football days the next run asks for. */
async function runDays(): Promise<string[]> {
  const before = h.requests.length;
  serveDays();
  expect((await h.run('apifootball-bydate')).status).toBe('ok');
  return h.requests
    .slice(before)
    .map((r) => /date=(\d{4}-\d{2}-\d{2})/.exec(r.url)?.[1])
    .filter((day): day is string => day !== undefined);
}

beforeAll(async () => {
  h = await createHarness({ secrets: { [SECRET]: KEY } });
  h.serve(URL_A, ofDoc([ARSENAL_CHELSEA_OF]));
  h.serve(URL_B, jsonDoc([ARSENAL_CHELSEA_JSON]));
  await h.run('src-a');
  await h.run('src-b');
  expect((await promoteFixtures(h.ctx)).created).toBe(1);
  const { rows } = await h.pool.query<{ id: string }>(`SELECT id FROM events`);
  eventId = rows[0]!.id;
  await h.ctx.db.transaction(async (tx) => {
    await setSourceEnabled(tx, 'src-a', false, actor);
    await setSourceEnabled(tx, 'src-b', false, actor);
    await upsertSource(
      tx,
      {
        id: 'apifootball-bydate',
        name: 'API-Football by date',
        adapter: 'apifootball',
        upstream: 'api-sports',
        config: CONFIG,
      },
      actor,
    );
    await setSourceEnabled(tx, 'apifootball-bydate', true, actor);
  });
}, SETUP_TIMEOUT);

afterAll(async () => {
  await h?.close();
}, SETUP_TIMEOUT);

describe('a by-date source reads past days again for matches without a result (15 Dec 2026)', () => {
  it(
    'reads the day of a match still without a result, at most once an hour, until it has one',
    async () => {
      // Five days after kickoff: the source's own plan (yesterday to tomorrow) misses the day.
      h.at(new Date(KICKOFF.getTime() + 5 * DAY));
      expect(await runDays()).toContain(kickoffDay);

      // Ten minutes later: not again within the hour.
      h.advance(10 * MINUTE);
      expect(await runDays()).not.toContain(kickoffDay);

      // An hour later, still without a result: read again.
      h.advance(HOUR);
      expect(await runDays()).toContain(kickoffDay);

      // Once the match has its result, the day is left alone.
      await h.pool.query(
        `UPDATE events SET status = 'finished', resulted_at = now(), score_home = 1, score_away = 0
          WHERE id = $1`,
        [eventId],
      );
      h.advance(2 * HOUR);
      const days = await runDays();
      expect(days).toHaveLength(3);
      expect(days).not.toContain(kickoffDay);
    },
    TEST_TIMEOUT,
  );
});
