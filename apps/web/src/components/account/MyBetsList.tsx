'use client';

import type { CashOutResponse } from '@vamos/contracts';
import type { MessageKey } from '@vamos/i18n/translate';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useT } from '@/i18n/client';
import { betsApi, type BetListStatus } from '@/lib/api/account';
import { cashOutApi } from '@/lib/api/cashout';
import { errorMessageKey } from '@/lib/api/errors';
import { mergeOffers, openBetEventIds, openBetIds } from '@/lib/cashout/offer';
import { useLiveTick } from '@/lib/cashout/useLiveTick';
import { describeUserMessage } from '@/lib/user-stream/messages';
import { useUserStream } from '@/lib/user-stream/useUserStream';
import { routes } from '@/lib/routes';
import { reconcileBet } from './bets';
import { BetCard } from './BetCard';
import { Alert, Skeleton } from './ui';
import { usePagedList } from './usePagedList';

const EMPTY_TEXT: Readonly<Record<BetListStatus, MessageKey>> = {
  all: 'account.myBets.emptyAll',
  open: 'account.myBets.emptyOpen',
  won: 'account.myBets.emptyWon',
  lost: 'account.myBets.emptyLost',
  refund: 'account.myBets.emptyRefund',
  settled: 'account.myBets.emptySettled',
};

export function MyBetsList({ tab }: { tab: BetListStatus }) {
  const t = useT();
  const fetchPage = useCallback(
    (cursor: string | null, signal: AbortSignal) => betsApi.list(tab, cursor, signal),
    [tab],
  );
  const list = usePagedList(fetchPage);
  const { setItems, refresh } = list;

  // A push message about a bet (accepted, settled, cashed out, re-opened): re-fetch that bet.
  // After a resync (reconnect, tab back in view) the loaded pages are re-fetched silently:
  // no skeleton, so an open cash-out sheet, the scroll position and later pages stay.
  useUserStream((message) => {
    const { betId } = describeUserMessage(message);
    if (betId === null) return;
    betsApi.get(betId).then(
      (bet) => setItems((items) => reconcileBet(items, bet, tab)),
      () => undefined,
    );
  }, refresh);

  // Cash-out offers follow the live odds: on a live delta of an open bet's match, re-fetch them.
  const itemsRef = useRef(list.items);
  useEffect(() => {
    itemsRef.current = list.items;
  }, [list.items]);
  // Every tab may hold running bets (All, Pending, a cash-out under Won): their offers follow.
  const liveEvents = useMemo(() => openBetEventIds(list.items), [list.items]);
  useLiveTick(liveEvents, async () => {
    const ids = openBetIds(itemsRef.current);
    if (ids.length === 0) return;
    const { items } = await cashOutApi.offers(ids);
    setItems((current) => mergeOffers(current, items));
  });
  const onCashedOut = useCallback(
    (response: CashOutResponse) => setItems((items) => reconcileBet(items, response.bet, tab)),
    [setItems, tab],
  );

  if (list.loading) return <Skeleton lines={4} />;

  return (
    <div className="space-y-2 px-3">
      {list.error ? (
        <div className="space-y-2">
          <Alert>{t(errorMessageKey(list.error))}</Alert>
          <button
            type="button"
            className="btn btn-outline w-full"
            onClick={list.items.length === 0 ? list.reload : list.loadMore}
          >
            {t('common.actions.retry')}
          </button>
        </div>
      ) : null}
      {!list.error && list.items.length === 0 ? (
        <div className="card space-y-3 text-center">
          <p className="text-muted">{t(EMPTY_TEXT[tab])}</p>
          <Link href={routes.home} className="btn btn-accent">
            {t('account.myBets.browse')}
          </Link>
        </div>
      ) : null}
      {list.items.map((bet) => (
        <BetCard key={bet.id} bet={bet} onCashedOut={onCashedOut} />
      ))}
      {list.hasMore && !list.error ? (
        <button
          type="button"
          className="btn btn-outline w-full"
          disabled={list.loadingMore}
          onClick={list.loadMore}
        >
          {list.loadingMore ? t('common.actions.loading') : t('account.myBets.loadMore')}
        </button>
      ) : null}
    </div>
  );
}
