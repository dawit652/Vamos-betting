'use client';

import { useBetslip } from '@/providers/BetslipProvider';

/**
 * S3 (owner, 18 Dec 2026): marks a match row whose match already has a pick on the betslip, in any
 * market (a pick made on the match page too), so the person choosing sees which matches are taken.
 * It renders nothing visible: the row's CSS (`.list-row:has(.row-picked)`) highlights the whole row
 * with the theme's brand colours, in light and dark.
 */
export function PickedMarker({ eventId }: { eventId: string }) {
  const slip = useBetslip();
  return slip.legs.some((leg) => leg.eventId === eventId) ? (
    <span className="row-picked" hidden data-testid="row-picked" />
  ) : null;
}
