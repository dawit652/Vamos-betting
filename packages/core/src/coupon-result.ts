/**
 * Check coupon's result per match (owner, 2 Dec 2026: "when Check is pressed it should mark the
 * results and show the matches not started as pending"), for a shop ticket's legs and a slip's
 * picks alike:
 * - won, lost, void: settled (the ticket's leg, else the selection's result);
 * - live: the match is under way (live, or past its kick-off and not yet finished);
 * - pending: not started yet (or postponed);
 * - awaiting: played (finished, cancelled or abandoned) but not settled yet.
 */
export const COUPON_LEG_RESULTS = ['won', 'lost', 'void', 'live', 'pending', 'awaiting'] as const;
export type CouponLegResult = (typeof COUPON_LEG_RESULTS)[number];

export interface CouponLegInput {
  /** The ticket's bet leg state; null for a slip, which has no bet. */
  legState: 'open' | 'won' | 'lost' | 'void' | null;
  /** The selection's settled result, if any. */
  selectionResult: 'won' | 'lost' | 'void' | null;
  eventStatus: 'scheduled' | 'live' | 'finished' | 'cancelled' | 'postponed' | 'abandoned';
  startTime: Date;
}

export function couponLegResult(leg: CouponLegInput, now: Date): CouponLegResult {
  if (leg.legState === 'won' || leg.legState === 'lost' || leg.legState === 'void') {
    return leg.legState;
  }
  if (leg.selectionResult !== null) return leg.selectionResult;
  switch (leg.eventStatus) {
    case 'live':
      return 'live';
    case 'finished':
    case 'cancelled':
    case 'abandoned':
      return 'awaiting';
    case 'postponed':
      return 'pending';
    case 'scheduled':
      return leg.startTime.getTime() > now.getTime() ? 'pending' : 'live';
  }
}

/** A whole coupon's result: lost if any pick lost, won when every pick won or was voided (one won), void when all voided, else pending. */
export type CouponResult = 'won' | 'lost' | 'void' | 'pending';

export function couponResult(legs: readonly CouponLegResult[]): CouponResult {
  if (legs.length === 0) return 'pending';
  if (legs.includes('lost')) return 'lost';
  if (legs.every((leg) => leg === 'void')) return 'void';
  if (legs.every((leg) => leg === 'won' || leg === 'void')) return 'won';
  return 'pending';
}
