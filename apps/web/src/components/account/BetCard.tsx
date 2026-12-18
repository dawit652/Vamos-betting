'use client';

import type { BetLegView, BetView, CashOutResponse } from '@vamos/contracts';
import Link from 'next/link';
import { useId, useState } from 'react';
import { Chevron } from '@/components/sportsbook/Chevron';
import { useLocale, useT } from '@/i18n/client';
import { formatOddsMilli, formatSantim, formatTotalOdds } from '@/lib/format';
import { localName } from '@/lib/localized';
import {
  BET_STATUS_LABEL,
  LEG_STATE_LABEL,
  betCashback,
  betPayout,
  betStatusTone,
  bonusPercent,
  legStateTone,
} from './bets';
import { formatDateTime } from './dates';
import { CashOutButton } from './CashOut';
import { accountPaths } from './paths';
import { Chip } from './ui';

/**
 * One match of a placed bet (owner, 30 Nov 2026): its league, the match, the market and pick (for
 * example "Double chance: AC Milan or draw"), the odds, and the match day and time.
 */
export function BetLegLine({ leg, detailed = false }: { leg: BetLegView; detailed?: boolean }) {
  const t = useT();
  const locale = useLocale();
  const league = leg.competitionName === undefined ? null : localName(leg.competitionName, locale);
  return (
    <li className="flex items-start justify-between gap-2 py-1.5">
      <div className="min-w-0">
        <p className="truncate text-xxs text-muted" data-testid="bet-leg-about">
          {league === null ? null : <span className="font-semibold">{league} · </span>}
          {leg.live ? t('account.myBets.live') : formatDateTime(leg.startTime, locale)}
        </p>
        <p className="truncate font-semibold" data-testid="bet-leg-match">
          {/* The score once the match has one, e.g. "Arsenal 2-1 Man City" (owner, 5 Dec 2026). */}
          {leg.score === undefined || leg.score === null
            ? t('sportsbook.match.versus', {
                home: localName(leg.homeTeam, locale),
                away: localName(leg.awayTeam, locale),
              })
            : t('sportsbook.match.scoreLine', {
                home: localName(leg.homeTeam, locale),
                away: localName(leg.awayTeam, locale),
                homeScore: leg.score.home,
                awayScore: leg.score.away,
              })}
        </p>
        <p className="text-xs text-muted">
          {localName(leg.marketName, locale)}:{' '}
          <span className="font-semibold text-ink">{localName(leg.selectionName, locale)}</span>
        </p>
        {detailed ? (
          <p className="text-xxs text-muted">{t('account.myBets.gameId', { id: leg.gameId })}</p>
        ) : null}
      </div>
      <div className="flex flex-none flex-col items-end gap-0.5">
        <span className="font-bold tabular-nums">{formatOddsMilli(leg.oddsMilli)}</span>
        {leg.state === 'open' ? null : (
          <Chip tone={legStateTone(leg.state)}>{t(LEG_STATE_LABEL[leg.state])}</Chip>
        )}
      </div>
    </li>
  );
}

/**
 * One bet in the My Bets list (owner, 30 Nov 2026, like the sample he sent): its state, kind,
 * number and date, then stake, total odds and what it pays; the matches stay folded until "Show
 * details". A cash-out offer stays in view.
 */
export function BetCard({
  bet,
  onCashedOut,
}: {
  bet: BetView;
  /** The bet was cashed out from this card. */
  onCashedOut: (response: CashOutResponse) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const payout = betPayout(bet);
  const cashback = betCashback(bet);
  const running = bet.status === 'open' || bet.status === 'pending_acceptance';
  const bonus = running ? bonusPercent(bet.bonusPercentBps) : '';
  return (
    <article className="card space-y-2">
      <header className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Chip tone={betStatusTone(bet.status)}>{t(BET_STATUS_LABEL[bet.status])}</Chip>
          <span className="rounded-full border border-line px-2 py-0.5 text-xxs font-bold uppercase">
            {bet.betType === 'single'
              ? t('account.myBets.single')
              : t('account.myBets.multi', { count: bet.legs.length })}
          </span>
          <span className="rounded-full border border-line px-2 py-0.5 text-xxs font-bold tabular-nums">
            {t('account.myBets.idChip', { id: bet.shortId })}
          </span>
        </div>
        <span className="flex-none text-xxs text-muted">
          {formatDateTime(bet.placedAt, locale)}
        </span>
      </header>
      <dl className="grid grid-cols-3 gap-2 text-xs">
        <div>
          <dt className="text-muted uppercase">{t('account.myBets.stake')}</dt>
          <dd className="font-bold tabular-nums">{formatSantim(bet.stake)}</dd>
        </div>
        <div>
          <dt className="text-muted uppercase">{t('account.myBets.totalOdds')}</dt>
          <dd className="font-bold tabular-nums">{formatTotalOdds(bet.totalOddsMilli)}</dd>
        </div>
        <div className="text-right">
          <dt className="text-muted uppercase">{t(payout.label)}</dt>
          <dd className="font-bold text-brand tabular-nums">{formatSantim(payout.amount)}</dd>
          {bonus === '' ? null : (
            <dd className="text-xxs text-muted">
              {t('account.myBets.bonusIncluded', { percent: bonus })}
            </dd>
          )}
        </div>
      </dl>
      {cashback === null ? null : (
        <p className="text-xs font-semibold text-brand" data-testid="bet-cashback">
          {t('account.myBets.cashback', { amount: formatSantim(cashback, { currency: true }) })}
        </p>
      )}
      {bet.status === 'pending_acceptance' ? (
        <p role="status" className="text-xs font-semibold text-demo-ink">
          {t('account.myBets.waiting')}…
        </p>
      ) : null}
      <CashOutButton bet={bet} onCashedOut={onCashedOut} />
      <button
        type="button"
        className="flex w-full items-center justify-center gap-1 border-t border-line pt-2 text-xs font-semibold"
        aria-expanded={open}
        aria-controls={detailsId}
        data-testid="bet-details-toggle"
        onClick={() => setOpen((now) => !now)}
      >
        {open ? t('account.myBets.hideDetails') : t('account.myBets.showDetails')}
        <span className={open ? 'rotate-180' : ''}>
          <Chevron />
        </span>
      </button>
      {open ? (
        <div id={detailsId} className="space-y-1">
          <ul className="divide-y divide-line border-y border-line">
            {bet.legs.map((leg) => (
              <BetLegLine key={leg.selectionId} leg={leg} />
            ))}
          </ul>
          <Link
            href={accountPaths.betDetail(bet.id)}
            prefetch={false}
            className="block text-right text-xs font-semibold text-brand"
          >
            {t('account.myBets.details')} ›
          </Link>
        </div>
      ) : null}
    </article>
  );
}
