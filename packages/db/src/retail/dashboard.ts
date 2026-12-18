import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../ledger/types';

/**
 * The shop app's sales dashboard (owner, 30 Nov 2026, from the sample he sent): what one shop, or
 * every shop of an agent, sold, paid and took in cash over a period. Operational figures, read
 * from the shop's own rows (each one written in the same transaction as its ledger posting); the
 * owner's reports remain the ledger's (docs/plans/owner-reports.md).
 *
 * - Confirmed bets: tickets sold in the period and not cancelled; their possible win (the most
 *   they can pay).
 * - Bet results: those tickets by their bet's state now (won with what it pays, lost, pending,
 *   void).
 * - Payouts: winning tickets paid in the period at the shop(s).
 * - Payable: winning tickets of the shop(s) not paid yet and not expired, whenever sold.
 * - Cancellations: tickets cancelled in the period (their stake went back to the agent balance).
 * - Cash: players' deposits and withdrawals at the desk in the period.
 * - Totals: in = confirmed stakes + cancelled stakes + cash deposits; out = payouts + cancelled
 *   stakes refunded + cash withdrawals; net = in - out (negative: a loss).
 */
export interface RetailDashboardInput {
  agentId: string;
  /** One shop, or every shop of the agent (null). */
  shopId: string | null;
  /** The period [start, end). */
  start: Date;
  end: Date;
}

export interface RetailDashboard {
  confirmed: { count: number; stake: bigint; potentialWin: bigint };
  results: { won: number; wonAmount: bigint; lost: number; pending: number; voided: number };
  payouts: { count: number; amount: bigint };
  payable: { count: number; amount: bigint };
  cancellations: { count: number; amount: bigint };
  cash: { deposits: number; depositAmount: bigint; withdrawals: number; withdrawalAmount: bigint };
  totals: { in: bigint; out: bigint; net: bigint };
}

/** A count or a sum as the driver returns it (text for bigint and numeric), 0 for none. */
const big = (value: unknown): bigint =>
  typeof value === 'bigint'
    ? value
    : typeof value === 'string' || typeof value === 'number'
      ? BigInt(value)
      : 0n;
const num = (value: unknown): number => Number(big(value));

export async function retailDashboard(
  exec: DbExecutor,
  input: RetailDashboardInput,
): Promise<RetailDashboard> {
  const { agentId, shopId } = input;
  const start = input.start.toISOString();
  const end = input.end.toISOString();
  const ticketShop = shopId === null ? sql`TRUE` : sql`t.shop_id = ${shopId}::uuid`;

  const sold = await exec.execute(sql`
    SELECT
      count(*) FILTER (WHERE t.status <> 'cancelled') AS confirmed,
      coalesce(sum(t.stake) FILTER (WHERE t.status <> 'cancelled'), 0) AS stake,
      coalesce(sum(b.potential_net_payout) FILTER (WHERE t.status <> 'cancelled'), 0) AS potential,
      count(*) FILTER (WHERE t.status <> 'cancelled' AND b.status = 'won') AS won,
      coalesce(sum(b.settled_net_payout) FILTER (WHERE t.status <> 'cancelled' AND b.status = 'won'), 0)
        AS won_amount,
      count(*) FILTER (WHERE t.status <> 'cancelled' AND b.status = 'lost') AS lost,
      count(*) FILTER (WHERE t.status <> 'cancelled' AND b.status IN ('open', 'pending_acceptance'))
        AS pending,
      count(*) FILTER (WHERE t.status <> 'cancelled' AND b.status = 'void') AS voided
    FROM retail_tickets t
    JOIN bets b ON b.id = t.bet_id
    WHERE t.agent_id = ${agentId}::uuid AND ${ticketShop}
      AND t.sold_at >= ${start}::timestamptz AND t.sold_at < ${end}::timestamptz`);

  const cancelled = await exec.execute(sql`
    SELECT count(*) AS n, coalesce(sum(t.stake), 0) AS amount
    FROM retail_tickets t
    WHERE t.agent_id = ${agentId}::uuid AND ${ticketShop} AND t.status = 'cancelled'
      AND t.cancelled_at >= ${start}::timestamptz AND t.cancelled_at < ${end}::timestamptz`);

  // A payout belongs to the shop whose drawer paid it (the paying shift's shop).
  const paidShop = shopId === null ? sql`TRUE` : sql`s.shop_id = ${shopId}::uuid`;
  const paid = await exec.execute(sql`
    SELECT count(*) AS n, coalesce(sum(t.paid_amount), 0) AS amount
    FROM retail_tickets t
    JOIN cashier_shifts s ON s.id = t.paid_shift_id
    WHERE t.agent_id = ${agentId}::uuid AND ${paidShop}
      AND t.paid_at >= ${start}::timestamptz AND t.paid_at < ${end}::timestamptz`);

  // What sold tickets still owe: won and void tickets' net payouts, lost ones' owed cashback.
  const payable = await exec.execute(sql`
    SELECT count(*) AS n,
      coalesce(sum(CASE WHEN b.status = 'lost' THEN c.amount ELSE b.settled_net_payout END), 0)
        AS amount
    FROM retail_tickets t
    JOIN bets b ON b.id = t.bet_id
    LEFT JOIN bet_cashbacks c ON c.bet_id = b.id AND c.status = 'owed'
    WHERE t.agent_id = ${agentId}::uuid AND ${ticketShop} AND t.status = 'sold'
      AND t.paid_at IS NULL AND t.expired_at IS NULL
      AND ((b.status IN ('won', 'void') AND coalesce(b.settled_net_payout, 0) > 0)
        OR (b.status = 'lost' AND c.bet_id IS NOT NULL))`);

  const cashShop = shopId === null ? sql`TRUE` : sql`o.shop_id = ${shopId}::uuid`;
  const cash = await exec.execute(sql`
    SELECT
      count(*) FILTER (WHERE o.kind = 'deposit') AS deposits,
      coalesce(sum(o.amount) FILTER (WHERE o.kind = 'deposit'), 0) AS deposit_amount,
      count(*) FILTER (WHERE o.kind = 'withdrawal') AS withdrawals,
      coalesce(sum(o.amount) FILTER (WHERE o.kind = 'withdrawal'), 0) AS withdrawal_amount
    FROM cash_operations o
    JOIN cashier_shops sh ON sh.id = o.shop_id
    WHERE sh.agent_id = ${agentId}::uuid AND ${cashShop}
      AND o.created_at >= ${start}::timestamptz AND o.created_at < ${end}::timestamptz`);

  const s = sold.rows[0] ?? {};
  const c = cancelled.rows[0] ?? {};
  const p = paid.rows[0] ?? {};
  const q = payable.rows[0] ?? {};
  const m = cash.rows[0] ?? {};
  const confirmed = {
    count: num(s.confirmed),
    stake: big(s.stake),
    potentialWin: big(s.potential),
  };
  const cancellations = { count: num(c.n), amount: big(c.amount) };
  const payouts = { count: num(p.n), amount: big(p.amount) };
  const cashFlow = {
    deposits: num(m.deposits),
    depositAmount: big(m.deposit_amount),
    withdrawals: num(m.withdrawals),
    withdrawalAmount: big(m.withdrawal_amount),
  };
  const totalIn = confirmed.stake + cancellations.amount + cashFlow.depositAmount;
  const totalOut = payouts.amount + cancellations.amount + cashFlow.withdrawalAmount;
  return {
    confirmed,
    results: {
      won: num(s.won),
      wonAmount: big(s.won_amount),
      lost: num(s.lost),
      pending: num(s.pending),
      voided: num(s.voided),
    },
    payouts,
    payable: { count: num(q.n), amount: big(q.amount) },
    cancellations,
    cash: cashFlow,
    totals: { in: totalIn, out: totalOut, net: totalIn - totalOut },
  };
}
