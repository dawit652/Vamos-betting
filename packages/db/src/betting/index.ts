/**
 * Bets: placement, live acceptance, settlement (with corrections), cash-out,
 * booking codes and the My Bets queries. Pure DB + @vamos/core; money is bigint
 * santim, time comes from the caller's `now`. Errors meant for players are
 * DomainError (see each function); anything else is a bug or an outage.
 */
export {
  BET_ACCEPTED,
  BET_CASHBACK,
  BET_CASHED_OUT,
  BET_CORRECTION_BLOCKED,
  BET_PLACED,
  BET_REJECTED,
  BET_REOPENED,
  BET_SETTLED,
} from './events';
export {
  oddsChangedError,
  placeBet,
  liabilityLimitError,
  potentialOf,
  quoteSlip,
  selectionUnavailableError,
  slipInvalidError,
  type GameSettingsForBets,
  type BetFunding,
  type PlaceBetInput,
  type PlaceBetResult,
  type QuotedLeg,
  type QuoteSlipInput,
  type SlipLegInput,
  type SlipQuote,
  type UnavailableSelection,
} from './place';
export {
  acceptPendingBet,
  listDuePendingBets,
  rejectPendingBet,
  type AcceptPendingResult,
  type RejectReason,
} from './accept';
export {
  CORRECTION_RETRY_DELAY_MS,
  legStateOf,
  listBetIdsForEvent,
  listBetIdsForMarket,
  listBetsToSettle,
  settleEventBets,
  settleMarketBets,
  settlePlacedBet,
  type ListBetsToSettleOptions,
  type SettleBetResult,
  type SettleEventSummary,
  type SettleMarketSummary,
  type SettleOutcome,
} from './settle';
export { BET_CASHBACK_STATUSES, type BetCashbackStatus } from '../schema/betting';
export {
  cashbackEntries,
  cashbackLedgerKey,
  cashbackReversalLedgerKey,
  heldCashback,
  type BetCashbackRow,
} from './cashback';
export {
  cashedOutView,
  cashOutBet,
  cashOutOfferChangedError,
  cashOutOfferView,
  cashOutUnavailableError,
  getCashOutOffer,
  getCashOutOffers,
  MAX_CASH_OUT_BATCH,
  prepareCashOut,
  priceCashOut,
  type CashOutArrival,
  type CashOutBetInput,
  type CashOutBetResult,
  type CashOutPricingInput,
  type CashOutQuote,
  type CashOutQuoteLeg,
  type CashOutUnavailable,
  type LiveLegStamp,
  type PrepareCashOutInput,
} from './cashout';
export {
  bookingCodeForTicket,
  bookingCodeStatus,
  BOOKING_CODE_TTL_MS,
  createBookingCode,
  loadBookingCode,
  type BookingCode,
  type BookingCodeState,
  type BookingCodeStatus,
  type BookingLeg,
  type CreateBookingCodeInput,
} from './booking';
export {
  decodeBetCursor,
  encodeBetCursor,
  getBetById,
  getUserBet,
  listUserBets,
  MAX_BET_PAGE_SIZE,
  type ListUserBetsOptions,
  type UserBetPage,
} from './queries';
export {
  cashOutEntries,
  cashOutLedgerKey,
  loadPostingEntries,
  negateEntries,
  refundEntries,
  rejectionLedgerKey,
  reversalLedgerKey,
  settlementLedgerKey,
  settlementPosting,
  stakeEntries,
  stakeLedgerKey,
  type CashOutAmounts,
  type SettlementAmounts,
  type SettlementPosting,
} from './postings';
export { lockEventsForRisk, openLiabilities, type OpenLiabilities } from './risk';
export {
  isUuid,
  loadSelectionSnapshots,
  unavailableReason,
  type SelectionSnapshot,
  type UnavailableReason,
} from './selections';
export {
  CLOSED_BET_STATUSES,
  OPEN_BET_STATUSES,
  parseTerms,
  serializeTerms,
  SETTLED_BET_STATUSES,
  type BetChannel,
  type BetStatus,
  type BetTerms,
  type BetType,
  type CashOutRecord,
  type OddsChangePolicy,
  type UserBet,
  type UserBetLeg,
} from './types';
