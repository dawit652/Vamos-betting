import {
  BOOKING_NUMBER_BYTES,
  DEFAULT_BET_RULES,
  encodeBookingNumber,
  isBookingCode,
  normalizeCode,
  validateSlip,
  type BetRules,
  type SlipError,
} from '@vamos/core';
import { and, asc, eq, gte, isNull, lte } from 'drizzle-orm';
import { domainGone, DomainError } from '../errors';
import type { DbExecutor } from '../ledger/types';
import { bookingCodes } from '../schema/betting';
import { retailTickets } from '../schema/retail-tickets';
import { selectionUnavailableError, slipInvalidError } from './place';
import {
  isUuid,
  loadSelectionSnapshots,
  snapshotOf,
  unavailableReason,
  type SelectionSnapshot,
  type UnavailableReason,
} from './selections';

/** How long a booking code stays loadable (72 hours). */
export const BOOKING_CODE_TTL_MS = 72 * 60 * 60_000;
/** Attempts at drawing an unused booking code before giving up. */
const MAX_CODE_ATTEMPTS = 8;

const STRUCTURAL_ERRORS: ReadonlySet<SlipError['code']> = new Set([
  'no_selections',
  'too_many_legs',
  'duplicate_selection',
  'duplicate_event',
]);

export interface BookingLeg {
  selectionId: string;
  available: boolean;
  reason: UnavailableReason | null;
  currentOddsMilli: number | null;
  isLive: boolean;
  selection: SelectionSnapshot | null;
}

export interface BookingCode {
  code: string;
  createdAt: Date;
  expiresAt: Date;
  legs: BookingLeg[];
  /** The stake the visitor chose (a slip ID to pay at a shop, GS3), or null. */
  stake: bigint | null;
}

function bookingLegs(
  selectionIds: readonly string[],
  snapshots: ReadonlyMap<string, SelectionSnapshot>,
  now: Date,
): BookingLeg[] {
  return selectionIds.map((selectionId) => {
    const snapshot = snapshotOf(snapshots, selectionId);
    const reason = unavailableReason(snapshot, now);
    return {
      selectionId: snapshot?.selectionId ?? selectionId,
      available: reason === null,
      reason,
      currentOddsMilli: snapshot?.oddsMilli ?? null,
      isLive: snapshot?.eventStatus === 'live',
      selection: snapshot ?? null,
    };
  });
}

export interface CreateBookingCodeInput {
  legs: ReadonlyArray<{ selectionId: string }>;
  /** The player sharing the slip, when logged in. */
  userId?: string | null;
  now: Date;
  randomBytes: (size: number) => Uint8Array;
  /** For the leg count; default DEFAULT_BET_RULES. */
  rules?: Pick<BetRules, 'maxLegs'>;
  /** Default BOOKING_CODE_TTL_MS. */
  ttlMs?: number;
  /**
   * The stake of a visitor's slip ID (GS3), within the rules' minimum and maximum (422
   * `slip_invalid`); null or absent for a shared slip.
   */
  stake?: bigint | null;
  /** For the stake's range; default DEFAULT_BET_RULES. */
  stakeRules?: Pick<BetRules, 'minStake' | 'maxStake'>;
}

/**
 * Saves a betslip under a new 6-digit code (owner, 21 Nov 2026: easy to tell a
 * cashier; core `encodeBookingNumber`). Every selection must exist and be
 * bettable now (409 `selection_unavailable`), and the slip must be well formed:
 * 1..maxLegs legs, no selection twice, one per event (422 `slip_invalid`). A
 * code still in use draws a new code; an expired one is taken over (nothing
 * prunes the table, so the 900,000 numbers are reused once their slips expire).
 */
export async function createBookingCode(
  exec: DbExecutor,
  input: CreateBookingCodeInput,
): Promise<BookingCode> {
  const { now } = input;
  const rules = {
    ...DEFAULT_BET_RULES,
    maxLegs: input.rules?.maxLegs ?? DEFAULT_BET_RULES.maxLegs,
    minStake: input.stakeRules?.minStake ?? DEFAULT_BET_RULES.minStake,
    maxStake: input.stakeRules?.maxStake ?? DEFAULT_BET_RULES.maxStake,
  };
  const stake = input.stake ?? null;
  const ids = input.legs.map((leg) => leg.selectionId);
  const snapshots = await loadSelectionSnapshots(exec, ids);
  const legs = bookingLegs(ids, snapshots, now);
  const errors = validateSlip({
    stake: stake ?? rules.minStake,
    legs: legs.map((leg) => ({
      selectionId: leg.selectionId.toLowerCase(),
      eventId: leg.selection?.eventId ?? leg.selectionId,
      oddsMilli: leg.currentOddsMilli ?? rules.minLegOddsMilli,
    })),
    rules,
  }).filter(
    (error) =>
      STRUCTURAL_ERRORS.has(error.code) ||
      (stake !== null &&
        (error.code === 'stake_below_minimum' || error.code === 'stake_above_maximum')),
  );
  if (errors.length > 0) throw slipInvalidError(errors);
  const unavailable = legs.filter((leg) => !leg.available);
  if (unavailable.length > 0) {
    throw selectionUnavailableError(
      unavailable.map((leg) => ({
        selectionId: leg.selectionId,
        reason: leg.reason ?? 'not_found',
      })),
    );
  }

  const ttlMs = input.ttlMs ?? BOOKING_CODE_TTL_MS;
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new RangeError('ttlMs must be positive');
  const expiresAt = new Date(now.getTime() + ttlMs);
  const stored = legs.map((leg) => ({ selectionId: leg.selectionId }));
  const userId = input.userId !== undefined && isUuid(input.userId) ? input.userId : null;
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
    const code = encodeBookingNumber(input.randomBytes(BOOKING_NUMBER_BYTES));
    const [row] = await exec
      .insert(bookingCodes)
      .values({ code, legs: stored, stake, createdByUserId: userId, createdAt: now, expiresAt })
      .onConflictDoUpdate({
        target: bookingCodes.code,
        set: { legs: stored, stake, createdByUserId: userId, createdAt: now, expiresAt },
        setWhere: lte(bookingCodes.expiresAt, now),
      })
      .returning({ code: bookingCodes.code });
    if (row !== undefined) return { code: row.code, createdAt: now, expiresAt, legs, stake };
  }
  throw new Error(`no free booking code after ${MAX_CODE_ATTEMPTS} attempts`);
}

/**
 * Loads a booking code (typed or pasted; normalised first: a 6-digit number or
 * an older letter code) with the current odds and availability of each leg.
 * 404 `booking_code_not_found` for an unknown or malformed code, 410
 * `booking_code_expired` after its expiry.
 */
export async function loadBookingCode(
  exec: DbExecutor,
  input: string,
  now: Date,
): Promise<BookingCode> {
  const notFound = () =>
    new DomainError(404, 'booking_code_not_found', 'This booking code does not exist.');
  const code = typeof input === 'string' ? normalizeCode(input) : '';
  if (!isBookingCode(code)) throw notFound();
  const [row] = await exec.select().from(bookingCodes).where(eq(bookingCodes.code, code)).limit(1);
  if (row === undefined) throw notFound();
  if (row.expiresAt.getTime() <= now.getTime()) {
    throw domainGone('booking_code_expired', 'This booking code has expired.', {
      expiresAt: row.expiresAt.toISOString(),
    });
  }
  const ids = row.legs.map((leg) => leg.selectionId);
  const snapshots = await loadSelectionSnapshots(exec, ids);
  return {
    code: row.code,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    legs: bookingLegs(ids, snapshots, now),
    stake: row.stake,
  };
}

/**
 * The booking code a shop ticket prints (docs/plans/counter-codes-and-deposit-recovery.md, G2): the
 * normalised code, when it exists and holds exactly the ticket's selections (expired or not: the
 * player told it at the counter). Otherwise null: the ticket is sold all the same (a match of the
 * code may have closed, or the cashier changed the slip) and simply shows no booking code, so a
 * ticket never shows a code whose matches it does not have.
 */
export async function bookingCodeForTicket(
  exec: DbExecutor,
  input: string,
  selectionIds: readonly string[],
): Promise<string | null> {
  const code = typeof input === 'string' ? normalizeCode(input) : '';
  if (!isBookingCode(code)) return null;
  const [row] = await exec
    .select({ legs: bookingCodes.legs })
    .from(bookingCodes)
    .where(eq(bookingCodes.code, code))
    .limit(1);
  if (row === undefined) return null;
  const booked = new Set(row.legs.map((leg) => leg.selectionId.toLowerCase()));
  const ticket = new Set(selectionIds.map((id) => id.toLowerCase()));
  if (booked.size !== ticket.size || [...ticket].some((id) => !booked.has(id))) return null;
  return code;
}

export type BookingCodeState = 'awaiting_payment' | 'sold' | 'expired';

export interface BookingCodeStatus {
  code: string;
  state: BookingCodeState;
  /** The visitor's stake (GS3), santim; null for a shared slip without one. */
  stake: bigint | null;
  createdAt: Date;
  expiresAt: Date;
  /** When a shop first sold it as a ticket that is not cancelled; null otherwise. */
  soldAt: Date | null;
  /** Its picks, in slip order (Check coupon shows each one's result, owner 2 Dec 2026). */
  selectionIds: string[];
}

/**
 * Check coupon for a slip ID (docs/plans/guest-slips-and-staff.md, GS4): sold as a shop ticket,
 * awaiting cash payment, or expired. A slip ID is short enough to guess, so this never names the
 * ticket, the shop or the result: the ticket number printed on the ticket checks those. Only
 * tickets sold since this slip was made count, because an expired number is reused for a new slip;
 * a shop may still sell a slip after its expiry (bookingCodeForTicket). null for an unknown or
 * malformed code.
 */
export async function bookingCodeStatus(
  exec: DbExecutor,
  input: string,
  now: Date,
): Promise<BookingCodeStatus | null> {
  const code = typeof input === 'string' ? normalizeCode(input) : '';
  if (!isBookingCode(code)) return null;
  const [row] = await exec
    .select({
      code: bookingCodes.code,
      stake: bookingCodes.stake,
      createdAt: bookingCodes.createdAt,
      expiresAt: bookingCodes.expiresAt,
      legs: bookingCodes.legs,
    })
    .from(bookingCodes)
    .where(eq(bookingCodes.code, code))
    .limit(1);
  if (row === undefined) return null;
  const [sale] = await exec
    .select({ soldAt: retailTickets.soldAt })
    .from(retailTickets)
    .where(
      and(
        eq(retailTickets.bookingCode, code),
        gte(retailTickets.soldAt, row.createdAt),
        isNull(retailTickets.cancelledAt),
      ),
    )
    .orderBy(asc(retailTickets.soldAt))
    .limit(1);
  const soldAt = sale?.soldAt ?? null;
  const state: BookingCodeState =
    soldAt !== null
      ? 'sold'
      : row.expiresAt.getTime() <= now.getTime()
        ? 'expired'
        : 'awaiting_payment';
  const { legs, ...rest } = row;
  return { ...rest, state, soldAt, selectionIds: legs.map((leg) => leg.selectionId) };
}
