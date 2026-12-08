/**
 * The filters of a player's bet history (owner, 30 Nov 2026, like the sample he sent): All,
 * Pending, Won, Lost and Refund. `settled` (every closed bet) stays for older links. One list of
 * statuses per filter, used by the server's query and by the page's live updates alike.
 */
export const BET_LIST_FILTERS = ['all', 'open', 'won', 'lost', 'refund', 'settled'] as const;
export type BetListFilter = (typeof BET_LIST_FILTERS)[number];

/** Every status a bet can have (contracts BetStatusSchema, db bet_status). */
export const BET_STATUS_NAMES = [
  'pending_acceptance',
  'open',
  'won',
  'lost',
  'void',
  'cashed_out',
  'rejected',
  'cancelled',
] as const;
export type BetStatusName = (typeof BET_STATUS_NAMES)[number];

const STATUSES: Readonly<Record<BetListFilter, readonly BetStatusName[]>> = {
  all: BET_STATUS_NAMES,
  // Pending: still running, or waiting for live acceptance.
  open: ['pending_acceptance', 'open'],
  // Won: money came back from the bet, by settlement or by cash-out.
  won: ['won', 'cashed_out'],
  lost: ['lost'],
  // Refund: the stake went back (a void, a live bet not accepted, a cancelled shop ticket).
  refund: ['void', 'rejected', 'cancelled'],
  settled: ['won', 'lost', 'void', 'cashed_out', 'rejected', 'cancelled'],
};

/** The statuses a filter lists. */
export function betStatusesOf(filter: BetListFilter): readonly BetStatusName[] {
  return STATUSES[filter];
}

/** Whether a bet with this status belongs in this filter (a live update moves it in or out). */
export function betInFilter(status: string, filter: BetListFilter): boolean {
  return (STATUSES[filter] as readonly string[]).includes(status);
}

export function isBetListFilter(value: unknown): value is BetListFilter {
  return typeof value === 'string' && (BET_LIST_FILTERS as readonly string[]).includes(value);
}
