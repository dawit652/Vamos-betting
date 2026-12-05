import type { Metadata } from 'next';
import { StaticPage } from '@/components/account/StaticPage';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('common.nav.bingo') };
}

/** Placeholder until bingo exists: a title and "Coming soon", no client JavaScript. */
export default async function BingoPage() {
  const t = await getT();
  const name = t('common.nav.bingo');
  return (
    <StaticPage title={name} intro={t('common.nav.comingSoon')}>
      <p className="card font-semibold" data-testid="coming-soon">
        {t('common.nav.comingSoonBody', { name })}
      </p>
    </StaticPage>
  );
}
