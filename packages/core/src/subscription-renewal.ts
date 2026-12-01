import { businessDateOf, businessDaysBetween } from './businessday';

/**
 * The API-Football subscription reminder (owner, 1 Dec 2026: "the Telegram bot should warn the
 * admin 5 days before the API-Football subscription payment, but not mention the amount"). The
 * scraper reads the subscription's end from API-Football's /status (a call outside the daily
 * quota); the owner is told once a day on Telegram from RENEWAL_WARNING_DAYS before the end
 * (Addis Ababa dates) until RENEWAL_ENDED_DAYS after it, and never of the plan or its price.
 */
export const RENEWAL_WARNING_DAYS = 5;
/** Days after the end the reminder still comes; then it stops (no endless messages). */
export const RENEWAL_ENDED_DAYS = 3;

export interface SubscriptionState {
  /** When the paid period ends: the next payment. */
  end: Date;
  /** false: API-Football says the subscription is not active. */
  active: boolean;
}

export interface RenewalReminder {
  /** The end's date in Addis Ababa (YYYY-MM-DD). */
  endDate: string;
  /** Days from today (Addis Ababa) to that date; negative once it has passed. */
  daysLeft: number;
  /** The subscription has ended or is not active. */
  ended: boolean;
}

/** The reminder due now, or null (more than RENEWAL_WARNING_DAYS left, or ended long ago). */
export function renewalReminder(state: SubscriptionState, now: Date): RenewalReminder | null {
  if (Number.isNaN(state.end.getTime()) || Number.isNaN(now.getTime())) return null;
  const endDate = businessDateOf(state.end);
  const daysLeft = businessDaysBetween(businessDateOf(now), endDate);
  const ended = !state.active || state.end.getTime() <= now.getTime();
  if (ended) return daysLeft >= -RENEWAL_ENDED_DAYS ? { endDate, daysLeft, ended } : null;
  return daysLeft <= RENEWAL_WARNING_DAYS ? { endDate, daysLeft, ended } : null;
}
