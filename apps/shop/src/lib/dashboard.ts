import {
  businessDateOf,
  businessDaysBetween,
  businessWeekStartOf,
  isBusinessDate,
} from '@vamos/core';

/**
 * The periods of the sales dashboard (owner, 30 Nov 2026, from the sample he sent), by the Addis
 * Ababa calendar like every report: today; this week (Monday to today); this month (the 1st to
 * today); or two dates chosen (at most 366 days, both included, as the API takes them).
 */
export const DASHBOARD_PERIODS = ['daily', 'weekly', 'monthly', 'custom'] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];
export const DASHBOARD_MAX_DAYS = 366;

export interface DateRange {
  from: string;
  to: string;
}

export function periodRange(period: Exclude<DashboardPeriod, 'custom'>, now: Date): DateRange {
  const today = businessDateOf(now);
  switch (period) {
    case 'daily':
      return { from: today, to: today };
    case 'weekly':
      return { from: businessWeekStartOf(now), to: today };
    case 'monthly':
      return { from: `${today.slice(0, 8)}01`, to: today };
  }
}

export type RangeProblem = 'missing' | 'order' | 'too_long';

/** Why the API would refuse a chosen range, or null. */
export function rangeProblem(range: DateRange): RangeProblem | null {
  if (!isBusinessDate(range.from) || !isBusinessDate(range.to)) return 'missing';
  if (range.from > range.to) return 'order';
  return businessDaysBetween(range.from, range.to) + 1 > DASHBOARD_MAX_DAYS ? 'too_long' : null;
}

/** The API path: a cashier's own shop, or an owner's agent (every shop, or one). */
export function dashboardPath(owner: boolean, range: DateRange, shopId: string | null): string {
  const query = new URLSearchParams({ from: range.from, to: range.to });
  if (owner && shopId !== null) query.set('shopId', shopId);
  return `/shop/${owner ? 'owner' : 'desk'}/dashboard?${query.toString()}`;
}

/** a - b of two santim strings (the net cash of the period). */
export function santimMinus(a: string, b: string): string {
  return (BigInt(a) - BigInt(b)).toString();
}
