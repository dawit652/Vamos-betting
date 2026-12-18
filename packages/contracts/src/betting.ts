import { z } from 'zod';
import { CashedOutView, CashOutOfferView } from './cashout';
import { LocalizedNameSchema, SportCodeSchema } from './catalog';
import { Id, IsoDateTime, OddsMilli, PageQuery, Santim } from './common';

/**
 * Betslip, bet placement, booking codes and "My bets".
 * Money is santim as a decimal string; odds are integer milli.
 */

/** A positive stake in santim (decimal string). */
export const Stake = Santim.refine((value) => !value.startsWith('-') && /[1-9]/.test(value), {
  message: 'stake must be a positive amount of santim',
});

/**
 * What to do when a price moved between the slip and placement:
 * - none: reject the bet if any price changed
 * - higher: accept price rises (at the new price), reject drops
 * - any: accept the current prices whatever they are
 */
export const OddsChangePolicySchema = z.enum(['none', 'higher', 'any']);
export type OddsChangePolicy = z.infer<typeof OddsChangePolicySchema>;

/** `shop`: a ticket sold at a shop's counter (agent-shops.md phase 3). */
export const BetChannelSchema = z.enum(['web', 'sms', 'ussd', 'shop']);
export type BetChannel = z.infer<typeof BetChannelSchema>;

export const BetStatusSchema = z.enum([
  'pending_acceptance',
  'open',
  'won',
  'lost',
  'void',
  'cashed_out',
  'rejected',
  /** A shop ticket cancelled before its first kick-off (the stake went back). */
  'cancelled',
]);
export type BetStatus = z.infer<typeof BetStatusSchema>;

export const LegStateSchema = z.enum(['open', 'won', 'lost', 'void']);
export type LegState = z.infer<typeof LegStateSchema>;

const MAX_SLIP_LEGS = 40;

export const SlipLegInput = z.object({
  selectionId: Id,
  /** The price the player saw. Required for placement, ignored for a quote. */
  oddsMilli: OddsMilli,
});
export type SlipLegInput = z.infer<typeof SlipLegInput>;

export const QuoteRequest = z.object({
  legs: z
    .array(
      z.object({
        selectionId: Id,
        /** The price the player saw, if any: the leg then reports `oddsChanged`. */
        oddsMilli: OddsMilli.optional(),
      }),
    )
    .min(1)
    .max(MAX_SLIP_LEGS),
  stake: Stake,
});
export type QuoteRequest = z.infer<typeof QuoteRequest>;

export const SlipErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  selectionId: z.string().optional(),
  eventId: z.string().optional(),
});
export type SlipErrorView = z.infer<typeof SlipErrorSchema>;

/**
 * Why a selection cannot be bet on now:
 * - not_found: no such selection
 * - inactive: its sport or competition is switched off
 * - event_started: prematch betting closed at the start time
 * - event_closed: the event is finished, cancelled, postponed or abandoned
 * - suspended: betting on the event, the market or the selection is suspended
 * - market_closed: the market is closed, settled or void
 */
export const UnavailableReasonSchema = z.enum([
  'not_found',
  'inactive',
  'event_started',
  'event_closed',
  'suspended',
  'market_closed',
]);
export type UnavailableReason = z.infer<typeof UnavailableReasonSchema>;

export const QuoteLeg = z.object({
  selectionId: z.string(),
  eventId: z.string().nullable(),
  gameId: z.string().nullable(),
  eventName: z.string().nullable(),
  marketName: LocalizedNameSchema.nullable(),
  selectionName: LocalizedNameSchema.nullable(),
  /** The current price (null when the selection does not exist). */
  oddsMilli: z.number().int().nullable(),
  /** The price the client sent (quotes only; null when none was sent). */
  requestedOddsMilli: z.number().int().nullable(),
  /** A price was sent and it differs from the current one. */
  oddsChanged: z.boolean(),
  /** false when the selection is unknown, suspended or no longer bettable. */
  available: z.boolean(),
  /** Why the selection is not available (null when it is). */
  reason: UnavailableReasonSchema.nullable(),
  /** The event is live: a bet waits for delayed acceptance. */
  live: z.boolean(),
  /** The match's competition (null when the selection does not exist); always sent by the API. */
  competitionName: LocalizedNameSchema.nullable().optional(),
  /** The match's kick-off (null when the selection does not exist); always sent by the API. */
  startTime: IsoDateTime.nullable().optional(),
});
export type QuoteLeg = z.infer<typeof QuoteLeg>;

export const QuoteResponse = z.object({
  betType: z.enum(['single', 'multi']),
  legs: z.array(QuoteLeg),
  stake: Santim,
  /** Product of the leg odds, in milli; a string because it can exceed 2^53. */
  totalOddsMilli: z.string(),
  grossReturn: Santim,
  bonusPercentBps: z.number().int(),
  bonusAmount: Santim,
  grossPayout: Santim,
  cappedByMaxPayout: z.boolean(),
  taxAmount: Santim,
  netPayout: Santim,
  errors: z.array(SlipErrorSchema),
});
export type QuoteResponse = z.infer<typeof QuoteResponse>;

export const PlaceBetRequest = z.object({
  legs: z.array(SlipLegInput).min(1).max(MAX_SLIP_LEGS),
  stake: Stake,
  oddsChangePolicy: OddsChangePolicySchema.default('none'),
});
export type PlaceBetRequest = z.infer<typeof PlaceBetRequest>;

export const BetLegView = z.object({
  selectionId: z.string(),
  eventId: z.string(),
  gameId: z.string(),
  sport: SportCodeSchema,
  /** "Home vs Away" in English (kept for older clients; show `homeTeam` / `awayTeam`). */
  eventName: z.string(),
  /** The teams' names in every language the catalogue has (render with the player's locale). */
  homeTeam: LocalizedNameSchema,
  awayTeam: LocalizedNameSchema,
  startTime: z.string(),
  /** The match's competition (country and league), for the bet's details; always sent by the API. */
  competitionName: LocalizedNameSchema.optional(),
  marketName: LocalizedNameSchema,
  selectionName: LocalizedNameSchema,
  oddsMilli: z.number().int(),
  live: z.boolean(),
  state: LegStateSchema,
  /**
   * The match's score once it has one (in play, then final), e.g. 2-1; null before kick-off
   * (owner, 5 Dec 2026: a settled bet shows each match's result). Optional for older servers.
   */
  score: z.object({ home: z.number().int(), away: z.number().int() }).nullable().optional(),
});
export type BetLegView = z.infer<typeof BetLegView>;

export const BetView = z.object({
  id: z.string(),
  shortId: z.string(),
  betType: z.enum(['single', 'multi']),
  status: BetStatusSchema,
  channel: BetChannelSchema,
  oddsChangePolicy: OddsChangePolicySchema,
  stake: Santim,
  totalOddsMilli: z.string(),
  potentialGross: Santim,
  bonusPercentBps: z.number().int(),
  potentialBonus: Santim,
  potentialTax: Santim,
  potentialNet: Santim,
  /**
   * Set once the bet is settled (won, lost, void or cashed out). For a
   * cashed-out bet: the cash-out's gross, tax and the net paid.
   */
  settledGross: Santim.nullable(),
  settledTax: Santim.nullable(),
  settledNet: Santim.nullable(),
  rejectReason: z.string().nullable(),
  placedAt: z.string(),
  /** While `pending_acceptance`: when the live delay ends. */
  acceptAfter: z.string().nullable(),
  acceptedAt: z.string().nullable(),
  /** When the bet was settled or cashed out. */
  settledAt: z.string().nullable(),
  /**
   * While the bet is `open`: its current cash-out offer (available or not,
   * see `reason`); null for every other status. Refresh it with
   * GET /me/cash-out-offers.
   */
  cashOutOffer: CashOutOfferView.nullable(),
  /** When the bet is `cashed_out`: what the cash-out paid; null otherwise. */
  cashedOut: CashedOutView.nullable(),
  /**
   * A lost multi's cashback (owner, 18 Dec 2026): back in the cash balance online, paid at the
   * counter for a shop ticket; null when it has none. Optional for older servers.
   */
  cashback: Santim.nullable().optional(),
  legs: z.array(BetLegView),
});
export type BetView = z.infer<typeof BetView>;

/** POST /me/bets/:id/cash-out: the cashed-out bet and what was paid. */
export const CashOutResponse = z.object({
  bet: BetView,
  cashOut: CashedOutView,
});
export type CashOutResponse = z.infer<typeof CashOutResponse>;

/**
 * GET /me/bets: `open` (Pending), `won`, `lost`, `refund` and `all`, the filters of the bet
 * history (owner, 30 Nov 2026; core BET_LIST_FILTERS), and `settled` (every closed bet). Without
 * a status, the open bets, as before.
 */
export const MyBetsQuery = PageQuery.extend({
  status: z.enum(['all', 'open', 'won', 'lost', 'refund', 'settled']).default('open'),
});
export type MyBetsQuery = z.infer<typeof MyBetsQuery>;

export const MyBetsResponse = z.object({
  items: z.array(BetView),
  nextCursor: z.string().nullable(),
});
export type MyBetsResponse = z.infer<typeof MyBetsResponse>;

export const CreateBookingCodeRequest = z.object({
  legs: z
    .array(z.object({ selectionId: Id }))
    .min(1)
    .max(MAX_SLIP_LEGS),
  /** A visitor's slip ID to pay at a shop (GS3): the stake chosen, kept with the code. */
  stake: Stake.optional(),
});
export type CreateBookingCodeRequest = z.infer<typeof CreateBookingCodeRequest>;

export const BookingCodeResponse = z.object({
  code: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  legs: z.array(QuoteLeg),
  /** The stake of a visitor's slip ID (GS3), or null for a shared slip. */
  stake: Santim.nullable(),
});
export type BookingCodeResponse = z.infer<typeof BookingCodeResponse>;

/**
 * GET /booking-codes/:code/status (public; docs/plans/guest-slips-and-staff.md, GS4): Check coupon
 * for a slip ID. A slip ID can be guessed, so this never names the ticket, the shop or the result:
 * the ticket number printed on the ticket checks those (GET /tickets/:number).
 */
/**
 * One match of a coupon on Check coupon (owner, 2 Dec 2026): what was picked and how it stands.
 * `result` is core couponLegResult: won, lost or void once settled; live while it is played;
 * pending before kick-off; awaiting once played and not settled yet.
 */
export const CouponLegView = z.object({
  eventId: z.string(),
  gameId: z.string(),
  homeTeam: LocalizedNameSchema,
  awayTeam: LocalizedNameSchema,
  competitionName: LocalizedNameSchema,
  startTime: z.string(),
  marketName: LocalizedNameSchema,
  selectionName: LocalizedNameSchema,
  oddsMilli: z.number().int(),
  score: z.object({ home: z.number().int(), away: z.number().int() }).nullable(),
  result: z.enum(['won', 'lost', 'void', 'live', 'pending', 'awaiting']),
});
export type CouponLegView = z.infer<typeof CouponLegView>;

export const BookingCodeStatusResponse = z.object({
  code: z.string(),
  state: z.enum(['awaiting_payment', 'sold', 'expired']),
  /** The visitor's stake (GS3), or null for a shared slip. */
  stake: Santim.nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
  /** When a shop first sold it as a ticket that is not cancelled. */
  soldAt: z.string().nullable(),
  /** Its picks, each with its match's result (public: anyone can load the slip and see results). */
  legs: z.array(CouponLegView).optional(),
});
export type BookingCodeStatusResponse = z.infer<typeof BookingCodeStatusResponse>;
