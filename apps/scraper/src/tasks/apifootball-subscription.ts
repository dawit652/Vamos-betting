import { renewalReminder, type RenewalReminder } from '@vamos/core';
import { apiFootballSwitchedOn, enqueueOwnerAlert } from '@vamos/db';
import {
  API_FOOTBALL_HOST,
  API_FOOTBALL_KEY_HEADER,
  API_FOOTBALL_SECRET,
  API_FOOTBALL_STATUS_URL,
  HOUR_MS,
  parseApiFootballSubscription,
} from '@vamos/scraper';
import type { ScraperContext } from '../context';
import { intervalTask, type IntervalTask } from '../lib/interval';

/**
 * The API-Football payment reminder (owner, 1 Dec 2026: "the Telegram bot should warn the admin 5
 * days before the API-Football subscription payment, but not mention the amount"). Every
 * SUBSCRIPTION_CHECK_INTERVAL_MS: API-Football's /status (outside the daily quota) gives the
 * subscription's end; from 5 days before it until 3 days after, the owner gets one Telegram line a
 * day (alarm `apifootball_renewal_due`: the date and the days left, never the plan or its price).
 * Only the subscription is read from the answer: the account's name and email in it are never
 * read, logged or stored. Runs only with the API-Football key (SCRAPER_SECRET_API_FOOTBALL).
 */
export const SUBSCRIPTION_CHECK_INTERVAL_MS = 6 * HOUR_MS;

export interface SubscriptionCheckSummary {
  /** The subscription was read. */
  read: boolean;
  reminder: RenewalReminder | null;
  alerted: boolean;
}

export async function runSubscriptionCheck(ctx: ScraperContext): Promise<SubscriptionCheckSummary> {
  const now = ctx.clock();
  const result = await ctx.fetcher.fetch(
    {
      url: API_FOOTBALL_STATUS_URL,
      purpose: 'fixtures',
      auth: { header: API_FOOTBALL_KEY_HEADER, secret: API_FOOTBALL_SECRET },
      revalidate: false,
    },
    { allowedHosts: [API_FOOTBALL_HOST], sourceKey: 'api-football-status' },
  );
  if (result.kind !== 'ok') {
    ctx.logger.warn({ result: result.kind }, 'api-football subscription status not read');
    return { read: false, reminder: null, alerted: false };
  }
  const subscription = parseApiFootballSubscription(new TextDecoder().decode(result.body));
  if (subscription === null) {
    ctx.logger.warn('api-football subscription status had no subscription end');
    return { read: false, reminder: null, alerted: false };
  }
  const reminder = renewalReminder(subscription, now);
  if (reminder === null) {
    ctx.logger.debug({ end: subscription.end.toISOString() }, 'api-football subscription runs');
    return { read: true, reminder: null, alerted: false };
  }
  const alerted = await enqueueOwnerAlert(
    ctx.db,
    ctx.config.ownerAlerts,
    { alarm: 'apifootball_renewal_due', ...reminder },
    now,
  );
  ctx.logger.info({ ...reminder, alerted }, 'api-football subscription payment near');
  return { read: true, reminder, alerted };
}

export function subscriptionCheckTask(ctx: ScraperContext): IntervalTask | null {
  if ((process.env[API_FOOTBALL_SECRET] ?? '').trim() === '') return null;
  return intervalTask({
    name: 'apifootball-subscription',
    intervalMs: SUBSCRIPTION_CHECK_INTERVAL_MS,
    // Only while the owner's API-Football switch is on (docs/plans/apifootball-modes.md): once
    // unsubscribed and switched off, no payment reminder reaches Telegram.
    run: async () => ((await apiFootballSwitchedOn(ctx.db)) ? runSubscriptionCheck(ctx) : null),
    logger: ctx.logger,
  });
}
