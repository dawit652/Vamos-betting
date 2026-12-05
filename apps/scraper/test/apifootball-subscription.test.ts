import { API_FOOTBALL_SECRET, API_FOOTBALL_STATUS_URL } from '@vamos/scraper';
import { afterEach, describe, expect, it } from 'vitest';
import { runSubscriptionCheck } from '../src/tasks/apifootball-subscription';
import { createTasks } from '../src/tasks/index';
import { createHarness, SETUP_TIMEOUT, TEST_TIMEOUT, type Harness } from './helpers';

/**
 * The API-Football payment reminder (owner, 1 Dec 2026): from 5 days before the subscription's end
 * the owner gets a Telegram line with the date and the days left, never the price; the account's
 * name and email in the /status answer go nowhere.
 */

let h: Harness;
const savedKey = process.env[API_FOOTBALL_SECRET];
afterEach(async () => {
  await h?.close();
  h = undefined as unknown as Harness;
  if (savedKey === undefined) delete process.env[API_FOOTBALL_SECRET];
  else process.env[API_FOOTBALL_SECRET] = savedKey;
}, SETUP_TIMEOUT);

const OWNER = '+251911000001';
const KEY = 'test-api-football-key';

const status = (end: string, active = true): string =>
  JSON.stringify({
    get: 'status',
    errors: [],
    response: {
      account: { firstname: 'Test', lastname: 'Holder', email: 'holder@example.com' },
      subscription: { plan: 'Pro', end, active },
      requests: { current: 1, limit_day: 7500 },
    },
  });

const alerts = async () =>
  (
    await h.pool.query<{ payload: { key: string; message: string; telegramOnly?: boolean } }>(
      `SELECT payload FROM outbox_events WHERE type = 'owner.alert' ORDER BY id`,
    )
  ).rows.map((row) => row.payload);

describe('the API-Football payment reminder', () => {
  it(
    'tells the owner from 5 days before the end, with the date and no amount',
    async () => {
      h = await createHarness({
        ownerAlertPhones: OWNER,
        secrets: { [API_FOOTBALL_SECRET]: KEY },
      });
      h.serve(API_FOOTBALL_STATUS_URL, status('2026-12-06T10:00:00+00:00'));

      // 30 Nov in Addis Ababa: 6 days left, nothing yet.
      h.at(new Date('2026-11-30T12:00:00Z'));
      expect(await runSubscriptionCheck(h.ctx)).toEqual({
        read: true,
        reminder: null,
        alerted: false,
      });
      expect(await alerts()).toEqual([]);
      expect(h.requests.at(-1)?.headers['x-apisports-key']).toBe(KEY);

      // 1 Dec: 5 days left.
      h.at(new Date('2026-12-01T06:00:00Z'));
      expect(await runSubscriptionCheck(h.ctx)).toEqual({
        read: true,
        reminder: { endDate: '2026-12-06', daysLeft: 5, ended: false },
        alerted: true,
      });
      const [alert, ...more] = await alerts();
      expect(more).toEqual([]);
      expect(alert).toMatchObject({
        key: 'apifootball_renewal_due|2026-12-06',
        telegramOnly: true,
        message:
          'API-Football subscription payment is due on 2026-12-06, in 5 days. Without it the leagues lose their fixtures, results and prices.',
      });
      expect(JSON.stringify(alert)).not.toMatch(/holder|example\.com|Pro|7500/i);
    },
    TEST_TIMEOUT,
  );

  it(
    'says when the subscription is not active, and reads nothing from an error answer',
    async () => {
      h = await createHarness({
        ownerAlertPhones: OWNER,
        secrets: { [API_FOOTBALL_SECRET]: KEY },
      });
      h.at(new Date('2026-12-07T06:00:00Z'));
      h.serve(
        API_FOOTBALL_STATUS_URL,
        JSON.stringify({ errors: { token: 'Error/Missing application key.' }, response: [] }),
      );
      expect(await runSubscriptionCheck(h.ctx)).toEqual({
        read: false,
        reminder: null,
        alerted: false,
      });
      h.serve(API_FOOTBALL_STATUS_URL, status('2026-12-06T10:00:00+00:00', false));
      expect(await runSubscriptionCheck(h.ctx)).toMatchObject({
        reminder: { endDate: '2026-12-06', daysLeft: -1, ended: true },
        alerted: true,
      });
      expect((await alerts()).map((a) => a.message)).toEqual([
        'The API-Football subscription is not active (end date 2026-12-06): the leagues lose their fixtures, results and prices until it is paid.',
      ]);
    },
    TEST_TIMEOUT,
  );

  it(
    'runs only with the API-Football key',
    async () => {
      h = await createHarness();
      delete process.env[API_FOOTBALL_SECRET];
      expect(createTasks(h.ctx).map((t) => t.name)).not.toContain('apifootball-subscription');
      process.env[API_FOOTBALL_SECRET] = KEY;
      expect(createTasks(h.ctx).map((t) => t.name)).toContain('apifootball-subscription');
    },
    TEST_TIMEOUT,
  );
});
