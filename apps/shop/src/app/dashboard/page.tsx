'use client';

import type { ShopDashboardResponse, ShopOwnerResponse } from '@vamos/contracts';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { useFetch } from '@/components/hooks';
import { useSession } from '@/components/session';
import {
  DASHBOARD_PERIODS,
  dashboardPath,
  netVerdict,
  periodRange,
  rangeProblem,
  santimMinus,
  totalBreakdown,
  type DashboardPeriod,
  type DateRange,
  type TotalPart,
} from '@/lib/dashboard';
import { formatEtb } from '@/lib/format';
import { TEXT, dashBreakdownLine, dashCountLine } from '@/lib/text';

/**
 * The sales dashboard (owner, 30 Nov 2026, from the sample he sent): what was sold, paid and taken
 * in cash over a day, a week, a month or chosen dates. A cashier sees their shop; an agent owner
 * every shop of the agent, or one.
 */
export default function DashboardPage() {
  const { session } = useSession();
  if (session === null) return null;
  return <Dashboard owner={session.staff.role === 'agent_owner'} />;
}

interface Row {
  id: string;
  label: string;
  value: string;
  negative?: boolean;
  /** A small muted line under the figure: its count, its parts, its verdict. */
  sub?: string;
}

function Dashboard({ owner }: { owner: boolean }) {
  const router = useRouter();
  const [period, setPeriod] = useState<DashboardPeriod>('daily');
  const [chosen, setChosen] = useState<DateRange>(() => periodRange('daily', new Date()));
  const [draft, setDraft] = useState<DateRange>(chosen);
  const [problem, setProblem] = useState<string | null>(null);
  const [shopId, setShopId] = useState<string | null>(null);
  const today = periodRange('daily', new Date()).to;
  const range = period === 'custom' ? chosen : periodRange(period, new Date());
  const board = useFetch<ShopDashboardResponse>(dashboardPath(owner, range, shopId));
  const needsPassword = board.error === TEXT.passwordChangeRequired;
  useEffect(() => {
    if (needsPassword) router.replace('/password');
  }, [needsPassword, router]);

  const choose = (next: DashboardPeriod) => {
    if (next === 'custom' && period !== 'custom') {
      setChosen(range);
      setDraft(range);
    }
    setProblem(null);
    setPeriod(next);
  };
  const apply = (event: FormEvent) => {
    event.preventDefault();
    const why = rangeProblem(draft);
    setProblem(why === null ? null : TEXT.dashRangeProblems[why]);
    if (why === null) setChosen(draft);
  };

  const d = board.data;
  const parts = d === null ? null : totalBreakdown(d);
  const breakdown = (list: readonly TotalPart[] | undefined) =>
    list === undefined
      ? undefined
      : dashBreakdownLine(list.map((p) => ({ ...p, amount: formatEtb(p.amount) })));
  return (
    <>
      <h1>{TEXT.dashTitle}</h1>
      <div className="card dash-controls">
        <div className="period-tabs" role="group" aria-label={TEXT.dashPeriod}>
          {DASHBOARD_PERIODS.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={period === p}
              onClick={() => choose(p)}
              data-testid={`dashboard-period-${p}`}
            >
              {TEXT.dashPeriods[p]}
            </button>
          ))}
        </div>
        {period === 'custom' ? (
          <form className="dash-custom" onSubmit={apply}>
            <label>
              {TEXT.dashFrom}
              <input
                type="date"
                value={draft.from}
                max={today}
                onChange={(e) => setDraft({ ...draft, from: e.target.value })}
                data-testid="dashboard-from"
              />
            </label>
            <label>
              {TEXT.dashTo}
              <input
                type="date"
                value={draft.to}
                max={today}
                onChange={(e) => setDraft({ ...draft, to: e.target.value })}
                data-testid="dashboard-to"
              />
            </label>
            <button type="submit" className="primary" data-testid="dashboard-apply">
              {TEXT.dashShow}
            </button>
          </form>
        ) : null}
        {problem === null ? null : (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
        <div className="dash-bar">
          {owner ? <OwnerShopSelect value={shopId} onChange={setShopId} /> : null}
          <p className="muted" data-testid="dashboard-range">
            {d === null ? '' : d.from === d.to ? d.from : `${d.from} – ${d.to}`}
          </p>
          <button
            type="button"
            onClick={board.reload}
            aria-busy={board.loading}
            data-testid="dashboard-refresh"
          >
            {TEXT.dashRefresh}
          </button>
        </div>
      </div>

      {d === null ? (
        <div className="card">
          {board.error === null ? (
            <p className="muted" role="status">
              {TEXT.loading}
            </p>
          ) : (
            <p className="error" role="alert">
              {board.error}
            </p>
          )}
        </div>
      ) : (
        <div className="dash-grid" data-testid="dashboard">
          {d.agentBalance === null ? null : (
            <Section
              id="balance"
              title={TEXT.dashBalance}
              note={TEXT.dashBalanceNote}
              rows={[
                { id: 'balance', label: TEXT.dashBalanceNow, value: formatEtb(d.agentBalance) },
              ]}
            />
          )}
          <Section
            id="confirmed"
            title={TEXT.dashConfirmed}
            rows={[
              {
                id: 'stake',
                label: TEXT.dashTotalStake,
                value: formatEtb(d.confirmed.stake),
                sub: dashCountLine.confirmed(d.confirmed.count),
              },
              { id: 'bets', label: TEXT.dashBetCount, value: String(d.confirmed.count) },
              {
                id: 'potential',
                label: TEXT.dashPotentialWin,
                value: formatEtb(d.confirmed.potentialWin),
              },
            ]}
          />
          <Section
            id="results"
            title={TEXT.dashResults}
            rows={[
              { id: 'won', label: TEXT.dashWon, value: String(d.results.won) },
              { id: 'lost', label: TEXT.dashLost, value: String(d.results.lost) },
              { id: 'pending', label: TEXT.dashPending, value: String(d.results.pending) },
              { id: 'void', label: TEXT.dashVoid, value: String(d.results.voided) },
              {
                id: 'win-amount',
                label: TEXT.dashWinAmount,
                value: formatEtb(d.results.wonAmount),
              },
            ]}
          />
          <Section
            id="payouts"
            title={TEXT.dashPayouts}
            rows={[
              {
                id: 'paid',
                label: TEXT.dashTotalPayout,
                value: formatEtb(d.payouts.amount),
                sub: dashCountLine.paid(d.payouts.count),
              },
              { id: 'paid-count', label: TEXT.dashTicketsPaid, value: String(d.payouts.count) },
            ]}
          />
          <Section
            id="payable"
            title={TEXT.dashPayable}
            note={TEXT.dashPayableNote}
            rows={[
              {
                id: 'payable',
                label: TEXT.dashPayableAmount,
                value: formatEtb(d.payable.amount),
                sub: dashCountLine.payable(d.payable.count),
              },
              { id: 'payable-count', label: TEXT.dashTickets, value: String(d.payable.count) },
            ]}
          />
          <Section
            id="cancellations"
            title={TEXT.dashCancellations}
            rows={[
              {
                id: 'refund',
                label: TEXT.dashRefund,
                value: formatEtb(d.cancellations.amount),
                sub: dashCountLine.cancelled(d.cancellations.count),
              },
              { id: 'cancelled', label: TEXT.dashTickets, value: String(d.cancellations.count) },
            ]}
          />
          <Section
            id="cash"
            title={TEXT.dashCash}
            rows={[
              {
                id: 'deposits',
                label: TEXT.dashDeposits,
                value: formatEtb(d.cash.depositAmount),
                sub: dashCountLine.deposits(d.cash.deposits),
              },
              {
                id: 'withdrawals',
                label: TEXT.dashWithdrawals,
                value: formatEtb(d.cash.withdrawalAmount),
                sub: dashCountLine.withdrawals(d.cash.withdrawals),
              },
              netRow(
                'net-cash',
                TEXT.dashNetCash,
                santimMinus(d.cash.depositAmount, d.cash.withdrawalAmount),
              ),
            ]}
          />
          <Section
            id="net"
            title={TEXT.dashNet}
            note={TEXT.dashNetNote}
            rows={[
              {
                id: 'in',
                label: TEXT.dashTotalIn,
                value: formatEtb(d.totals.in),
                sub: breakdown(parts?.in),
              },
              {
                id: 'out',
                label: TEXT.dashTotalOut,
                value: formatEtb(d.totals.out),
                sub: breakdown(parts?.out),
              },
              {
                ...netRow('net', TEXT.dashNetAmount, d.totals.net),
                sub: verdictText(d.totals.net),
              },
            ]}
          />
        </div>
      )}
    </>
  );
}

const verdictText = (net: string): string | undefined => {
  const verdict = netVerdict(net);
  return verdict === 'profit' ? TEXT.dashProfit : verdict === 'loss' ? TEXT.dashLoss : undefined;
};

const netRow = (id: string, label: string, santim: string): Row => ({
  id,
  label,
  value: formatEtb(santim),
  negative: santim.startsWith('-'),
});

function Section({
  id,
  title,
  rows,
  note,
}: {
  id: string;
  title: string;
  rows: readonly Row[];
  note?: string;
}) {
  return (
    <section className="card" data-testid={`dash-${id}`}>
      <h2>{title}</h2>
      <dl className="dash-rows">
        {rows.map((row) => (
          <div key={row.id}>
            <dt>{row.label}</dt>
            <dd
              className={row.negative === true ? 'dash-negative' : undefined}
              data-testid={`dash-value-${row.id}`}
            >
              {row.value}
            </dd>
            {row.sub === undefined ? null : (
              <dd className="dash-sub muted small" data-testid={`dash-sub-${row.id}`}>
                {row.sub}
              </dd>
            )}
          </div>
        ))}
      </dl>
      {note === undefined ? null : <p className="muted small">{note}</p>}
    </section>
  );
}

/** An owner's choice: every shop of the agent, or one. */
function OwnerShopSelect({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (shopId: string | null) => void;
}) {
  const owner = useFetch<ShopOwnerResponse>('/shop/owner');
  return (
    <label className="dash-shop">
      {TEXT.dashShop}
      <select
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
        data-testid="dashboard-shop"
      >
        <option value="">{TEXT.dashAllShops}</option>
        {(owner.data?.shops ?? []).map((shop) => (
          <option key={shop.id} value={shop.id}>
            {`${shop.label} · ${shop.name}`}
          </option>
        ))}
      </select>
    </label>
  );
}
