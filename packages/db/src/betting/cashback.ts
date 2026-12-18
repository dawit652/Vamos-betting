import { cashbackFor, toWire, type Cashback, type LegState } from '@vamos/core';
import { eq } from 'drizzle-orm';
import { postTransaction } from '../ledger/post';
import type { AccountRef, DbExecutor, DbTransaction, PostingEntry } from '../ledger/types';
import { enqueueOutbox } from '../platform/outbox';
import { betCashbacks, type BetCashbackStatus } from '../schema/betting';
import { retailTickets } from '../schema/retail-tickets';
import { BET_CASHBACK } from './events';
import { loadPostingEntries, negateEntries } from './postings';
import type { BetRow } from './queries';

/**
 * Cashback on a lost multi (owner, 18 Dec 2026; core `cashbackFor`; docs/compliance.md "Cashback"),
 * paid by settlement (settlePlacedBet) in the transaction that settles the bet, once every leg is
 * decided: a multi is lost at its first lost leg, so its cashback waits for the other legs. One
 * `bet_cashbacks` row per bet; each cashback paid has a revision and a ledger transaction of type
 * `cashback` under `cashback:<betId>:<revision>` (house_promotions −amount; player_cash +amount
 * online, house_retail_payable +amount for a shop ticket, paid at the counter like a winning
 * ticket). A correction that changes it posts the exact reversal of the one held
 * (`cashback-reverse:<betId>:<revision>`, type `cashback`) and the new one: new postings, never an
 * edit. No tax: it gives back stake, it is not winnings; it is cash the player may withdraw (it is
 * not a deposit, so no wagering holds it).
 */

/** Ledger idempotency key of cashback number `revision` of a bet. */
export const cashbackLedgerKey = (betId: string, revision: number) =>
  `cashback:${betId}:${revision}`;
/** Ledger idempotency key of the reversal of cashback number `revision`. */
export const cashbackReversalLedgerKey = (betId: string, revision: number) =>
  `cashback-reverse:${betId}:${revision}`;

export type BetCashbackRow = typeof betCashbacks.$inferSelect;

/** Paid out of Nahubet's books already: a shop ticket paid at the counter, or expired unpaid. */
const GONE: ReadonlySet<BetCashbackStatus> = new Set(['paid', 'expired']);

/** The status a newly paid cashback starts in: credited online, owed on a shop ticket. */
export const cashbackStartStatus = (channel: BetRow['channel']): BetCashbackStatus =>
  channel === 'shop' ? 'owed' : 'credited';

/** The cashback posting (pure): house_promotions −amount, the holder +amount. */
export function cashbackEntries(
  bet: Pick<BetRow, 'channel' | 'userId'>,
  amount: bigint,
): PostingEntry[] {
  const holder: AccountRef =
    bet.channel === 'shop'
      ? { kind: 'house_retail_payable' }
      : { kind: 'player_cash', userId: bet.userId };
  return [
    { account: { kind: 'house_promotions' }, amount: -amount },
    { account: holder, amount },
  ];
}

export interface CashbackPlan {
  /** What the bet's legs give now (null: nothing). */
  due: Cashback | null;
  /** The bet's row as it stands (null: it never had a cashback). */
  held: BetCashbackRow | null;
  /** The cashback the bet holds now: `held` unless a correction took it back (null then). */
  holding: BetCashbackRow | null;
  /** The cashback to pay now (the next revision) and its posting. */
  credit: { revision: number; entries: PostingEntry[] } | null;
  /** The held cashback to take back now: the exact reversal of its posting. */
  reversal: { revision: number; entries: PostingEntry[] } | null;
  /**
   * A change is due but the held cashback already left Nahubet's books (a shop ticket paid at the
   * counter or expired): nothing is posted and the correction is reported for staff.
   */
  blocked: boolean;
  /** Same amount, other terms (a corrected leg kept it in the same band): only the row changes. */
  refresh: boolean;
}

/** Every account the plan posts to (to lock them up front, in the ledger's order). */
export function cashbackAccounts(plan: CashbackPlan): AccountRef[] {
  return [...(plan.credit?.entries ?? []), ...(plan.reversal?.entries ?? [])].map((e) => e.account);
}

/** True when the plan posts anything. */
export const cashbackChanges = (plan: CashbackPlan): boolean =>
  plan.credit !== null || plan.reversal !== null;

/**
 * What settlement must do about the bet's cashback, given its legs as they are decided now and the
 * settlement it is getting (`settledStatus`, null when it reopens). Locks the bet's row (call it
 * with the bet's row locked, as settlePlacedBet does).
 */
export async function planCashback(
  tx: DbTransaction,
  input: {
    bet: BetRow;
    legs: readonly { oddsMilli: number; state: LegState }[];
    settledStatus: 'won' | 'lost' | 'void' | null;
  },
): Promise<CashbackPlan> {
  const { bet } = input;
  let due =
    input.settledStatus === 'lost' ? cashbackFor({ stake: bet.stake, legs: input.legs }) : null;
  const [row] = await tx
    .select()
    .from(betCashbacks)
    .where(eq(betCashbacks.betId, bet.id))
    .for('update');
  const held = row ?? null;
  const holding = held !== null && held.status !== 'reversed' ? held : null;
  if (due !== null && holding === null && bet.channel === 'shop') {
    // A shop ticket that expired unpaid (or was cancelled) is closed: no counter pays it any more,
    // so it gets no new cashback (one it holds is kept, and never taken back: see GONE).
    const [ticket] = await tx
      .select({ status: retailTickets.status })
      .from(retailTickets)
      .where(eq(retailTickets.betId, bet.id));
    if (ticket !== undefined && (ticket.status === 'expired' || ticket.status === 'cancelled')) {
      due = null;
    }
  }
  const none: CashbackPlan = {
    due,
    held,
    holding,
    credit: null,
    reversal: null,
    blocked: false,
    refresh: false,
  };
  if ((holding?.amount ?? null) === (due?.amount ?? null)) {
    const refresh =
      holding !== null &&
      due !== null &&
      (holding.multiplier !== due.multiplier ||
        holding.winOddsMilli !== due.winOddsMilli ||
        holding.lostLegs !== due.lostLegs ||
        holding.countedLegs !== due.countedLegs);
    return { ...none, refresh };
  }
  if (holding !== null && GONE.has(holding.status)) return { ...none, blocked: true };
  let reversal: CashbackPlan['reversal'] = null;
  if (holding !== null) {
    const key = cashbackLedgerKey(bet.id, holding.revision);
    const posted = await loadPostingEntries(tx, key);
    if (posted === null) throw new Error(`bet ${bet.id} holds cashback ${key} without its posting`);
    reversal = { revision: holding.revision, entries: negateEntries(posted.entries) };
  }
  return {
    ...none,
    credit:
      due === null
        ? null
        : { revision: (held?.revision ?? 0) + 1, entries: cashbackEntries(bet, due.amount) },
    reversal,
  };
}

/** Posts the plan's new cashback (settlement posts it before the reversals, as its own). */
export async function postCashbackCredit(
  tx: DbTransaction,
  bet: BetRow,
  plan: CashbackPlan,
): Promise<void> {
  if (plan.credit === null || plan.due === null) return;
  await postTransaction(tx, {
    type: 'cashback',
    idempotencyKey: cashbackLedgerKey(bet.id, plan.credit.revision),
    refType: 'bet',
    refId: bet.id,
    description: `Cashback ${plan.due.multiplier} × the stake (lost by ${plan.due.lostLegs})`,
    entries: plan.credit.entries,
  });
}

/** Posts the exact reversal of the held cashback. */
export async function postCashbackReversal(
  tx: DbTransaction,
  bet: BetRow,
  plan: CashbackPlan,
): Promise<void> {
  if (plan.reversal === null) return;
  await postTransaction(tx, {
    type: 'cashback',
    idempotencyKey: cashbackReversalLedgerKey(bet.id, plan.reversal.revision),
    refType: 'bet',
    refId: bet.id,
    description: `Reversal of cashback ${plan.reversal.revision} (result corrected)`,
    entries: plan.reversal.entries,
  });
}

/**
 * Brings the bet's `bet_cashbacks` row in line with what was posted and writes `bet.cashback`
 * (the player's balance changed). Call it after the plan's postings, in the same transaction.
 */
export async function saveCashback(
  tx: DbTransaction,
  bet: BetRow,
  plan: CashbackPlan,
  now: Date,
): Promise<void> {
  const { due, credit, reversal } = plan;
  if (credit !== null && due !== null) {
    const status = cashbackStartStatus(bet.channel);
    const values = {
      amount: due.amount,
      multiplier: due.multiplier,
      winOddsMilli: due.winOddsMilli,
      lostLegs: due.lostLegs,
      countedLegs: due.countedLegs,
      revision: credit.revision,
      status,
      paidAt: status === 'credited' ? now : null,
      paidBy: null,
      updatedAt: now,
    };
    await tx
      .insert(betCashbacks)
      .values({ betId: bet.id, ...values, createdAt: now })
      .onConflictDoUpdate({ target: betCashbacks.betId, set: values });
  } else if (reversal !== null) {
    await tx
      .update(betCashbacks)
      .set({ status: 'reversed', updatedAt: now })
      .where(eq(betCashbacks.betId, bet.id));
  } else if (plan.refresh && due !== null) {
    await tx
      .update(betCashbacks)
      .set({
        multiplier: due.multiplier,
        winOddsMilli: due.winOddsMilli,
        lostLegs: due.lostLegs,
        countedLegs: due.countedLegs,
        updatedAt: now,
      })
      .where(eq(betCashbacks.betId, bet.id));
    return;
  } else {
    return;
  }
  await enqueueOutbox(tx, {
    type: BET_CASHBACK,
    aggregateType: 'bet',
    aggregateId: bet.id,
    payload: {
      betId: bet.id,
      // A shop ticket's cashback is the holder's, paid at the counter: no player to tell.
      ...(bet.channel === 'shop' ? {} : { userId: bet.userId }),
      shortId: bet.shortId,
      channel: bet.channel,
      amount: toWire(credit !== null && due !== null ? due.amount : 0n),
      previous: toWire(reversal === null ? 0n : (plan.holding?.amount ?? 0n)),
      revision: credit?.revision ?? reversal?.revision ?? 0,
    },
  });
}

/** The cashback a bet holds now (credited, owed, paid or expired), or null (none, or reversed). */
export async function heldCashback(
  exec: DbExecutor,
  betId: string,
): Promise<BetCashbackRow | null> {
  const [row] = await exec.select().from(betCashbacks).where(eq(betCashbacks.betId, betId));
  return row !== undefined && row.status !== 'reversed' ? row : null;
}
