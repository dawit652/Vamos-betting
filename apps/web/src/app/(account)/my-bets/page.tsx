import type { Metadata } from 'next';
import Link from 'next/link';
import { AuthGate } from '@/components/account/AuthGate';
import { betTab } from '@/components/account/bets';
import { JackpotEntriesList } from '@/components/jackpot/JackpotEntriesList';
import { MyBetsList } from '@/components/account/MyBetsList';
import { accountPaths, firstParam } from '@/components/account/paths';
import { PageTitle } from '@/components/account/ui';
import { getT } from '@/i18n/server';
import { routes } from '@/lib/routes';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('account.myBets.title') };
}

/**
 * My Bets (owner, 30 Nov 2026, like the sample he sent): All, Pending, Won, Lost, Refund and
 * Jackpot (`?tab=`), each card folded until "Show details"; loaded in the browser with "load more".
 * `?tab=settled` (every closed bet) still works for older links.
 */
export default async function MyBetsPage(props: PageProps<'/my-bets'>) {
  const [t, query] = await Promise.all([getT(), props.searchParams]);
  const tab = betTab(firstParam(query.tab));
  const tabs = [
    { id: 'all', href: routes.myBets, label: t('account.myBets.tabs.all') },
    { id: 'open', href: `${routes.myBets}?tab=open`, label: t('account.myBets.tabs.open') },
    { id: 'won', href: `${routes.myBets}?tab=won`, label: t('account.myBets.tabs.won') },
    { id: 'lost', href: `${routes.myBets}?tab=lost`, label: t('account.myBets.tabs.lost') },
    { id: 'refund', href: `${routes.myBets}?tab=refund`, label: t('account.myBets.tabs.refund') },
    { id: 'jackpot', href: accountPaths.jackpotBets, label: t('account.myBets.tabs.jackpot') },
  ] as const;
  return (
    <>
      <PageTitle>{t('account.myBets.title')}</PageTitle>
      <nav
        className="no-scrollbar flex gap-2 overflow-x-auto px-3 pb-2"
        aria-label={t('account.myBets.title')}
      >
        {tabs.map((item) => (
          <Link
            key={item.id}
            href={item.href}
            replace
            scroll={false}
            prefetch={false}
            className="chip"
            aria-current={item.id === tab ? 'page' : undefined}
          >
            {item.label}
          </Link>
        ))}
      </nav>
      <AuthGate>
        {tab === 'jackpot' ? <JackpotEntriesList /> : <MyBetsList key={tab} tab={tab} />}
      </AuthGate>
    </>
  );
}
