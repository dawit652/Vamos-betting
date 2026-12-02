import type { ShopDashboardResponse } from '@vamos/contracts';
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

export type TotalPartKey = 'stakes' | 'cancelled' | 'deposits' | 'payouts' | 'withdrawals';
export interface TotalPart {
  key: TotalPartKey;
  /** Santim, a decimal string. */
  amount: string;
}

const sumSantim = (parts: readonly TotalPart[]): string =>
  parts.reduce((sum, part) => sum + BigInt(part.amount), 0n).toString();

/**
 * What "Total in" and "Total out" are made of (packages/db/src/retail/dashboard.ts: in = stakes +
 * cancelled stakes + deposits; out = payouts + cancelled stakes refunded + withdrawals). The parts
 * are given back only when they add up exactly to the totals the API sent, so a line shown never
 * disagrees with the figure above it; null otherwise.
 */
export function totalBreakdown(
  d: Pick<ShopDashboardResponse, 'confirmed' | 'cancellations' | 'cash' | 'payouts' | 'totals'>,
): { in: TotalPart[]; out: TotalPart[] } | null {
  const inParts: TotalPart[] = [
    { key: 'stakes', amount: d.confirmed.stake },
    { key: 'cancelled', amount: d.cancellations.amount },
    { key: 'deposits', amount: d.cash.depositAmount },
  ];
  const outParts: TotalPart[] = [
    { key: 'payouts', amount: d.payouts.amount },
    { key: 'cancelled', amount: d.cancellations.amount },
    { key: 'withdrawals', amount: d.cash.withdrawalAmount },
  ];
  if (sumSantim(inParts) !== d.totals.in || sumSantim(outParts) !== d.totals.out) return null;
  return { in: inParts, out: outParts };
}

/** Profit above zero, loss below it, nothing at exactly zero. */
export function netVerdict(net: string): 'profit' | 'loss' | null {
  const value = BigInt(net);
  return value > 0n ? 'profit' : value < 0n ? 'loss' : null;
}
