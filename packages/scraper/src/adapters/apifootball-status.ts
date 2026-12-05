import { API_FOOTBALL_HOST } from './apifootball-results';

/**
 * API-Football's account status: a call outside the daily request quota. Read only for the
 * subscription's end (owner, 1 Dec 2026: a Telegram reminder 5 days before the payment; core
 * `renewalReminder`).
 */
export const API_FOOTBALL_STATUS_URL = `https://${API_FOOTBALL_HOST}/status`;

export interface ApiFootballSubscription {
  /** When the paid period ends: the next payment. */
  end: Date;
  active: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The subscription part of a /status answer, or null (an error answer, where `response` is an
 * empty list, or anything else). The answer also names the account's holder and email: they are
 * never read, so they cannot reach a log, the database or a message.
 */
export function parseApiFootballSubscription(body: string): ApiFootballSubscription | null {
  let doc: unknown;
  try {
    doc = JSON.parse(body) as unknown;
  } catch {
    return null;
  }
  if (!isObject(doc) || !isObject(doc.response)) return null;
  const subscription = doc.response.subscription;
  if (!isObject(subscription)) return null;
  const { end, active } = subscription;
  if (typeof end !== 'string' || typeof active !== 'boolean') return null;
  const at = new Date(end);
  return Number.isNaN(at.getTime()) ? null : { end: at, active };
}
